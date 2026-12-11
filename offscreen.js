// Runs MediaRecorder (service workers can't). Captures the Meet tab, mixes in your mic and
// keeps the meeting audible to you. The recording streams into a temporary file in the
// extension's private storage (OPFS) so a long call does not pile up in memory. On stop the
// file is handed to the background worker to download: offscreen documents can only use
// chrome.runtime, not chrome.downloads.
const log = (...a) => console.log("[MeetRec/offscreen]", ...a);

// A data URL travels inside one runtime message, which Chrome caps at 64 MiB; base64 adds a third.
const DATA_URL_LIMIT = 40 * 1024 * 1024;
const TEMP_PREFIX = "rec-";

let recorder = null;
let ac = null;
let tabStream = null;
let micStream = null;
let passthru = null;
let audioNote = "";
let tabAnalyser = null;         // live level of the call audio
let micAnalyser = null;         // live level of your microphone
let micMuted = false;           // your mic is muted in the recording only (Meet still hears you)
let history = { call: [], mic: [] };   // level every half second (0..100), newest last, for the popup's strip
let silentMs = 0;               // how long the call audio has been silent while recording
let sampledAt = 0, sampler = null;
let current = null;             // the recording in progress (timing, sink)
let starting = false;           // start() is in progress (keeps this page from being closed)
let warming = false;            // warm() is in progress
let saving = 0;                 // recordings started but not yet handed off for download
const liveTemps = new Set();    // temp files still in use
const pending = new Map();      // filename -> { url, tempName }, kept until the download finishes

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "offscreen") return;
  (async () => {
    try {
      if (msg.type === "start") { await start(msg); sendResponse({ ok: true, hasMic: !!micStream }); }
      else if (msg.type === "stop") { await stop(); sendResponse({ ok: true }); }
      else if (msg.type === "warm") {
        // Best effort: a failed warm-up must not look like a failed recording.
        try { await warm(); sendResponse({ ok: true }); }
        catch (e) { log("warm-up failed", e); sendResponse({ ok: false }); }
      }
      else if (msg.type === "pause") { pause(); sendResponse({ ok: true, ...stateInfo() }); }
      else if (msg.type === "resume") { resume(); sendResponse({ ok: true, ...stateInfo() }); }
      else if (msg.type === "mic-mute" || msg.type === "mic-unmute") { setMicMuted(msg.type === "mic-mute"); sendResponse({ ok: true, ...stateInfo() }); }
      else if (msg.type === "state") { sendResponse(stateInfo()); }
      else if (msg.type === "cleanup") { await cleanup(msg.filename); sendResponse({ ok: true }); }
    } catch (e) {
      log("error", e);
      if (msg.type === "start") await stop().catch(() => {});
      report({ ok: false, error: String(e && e.message || e) });
      sendResponse({ ok: false, error: String(e && e.message || e) });
    }
  })();
  return true;
});

// "recording" stays true while paused: the recorder is still holding the tab.
function stateInfo() {
  const active = !!(recorder && recorder.state !== "inactive");
  return {
    recording: active,
    paused: !!(recorder && recorder.state === "paused"),
    busy: saving > 0 || pending.size > 0 || starting || warming,
    audioNote,
    elapsedMs: active ? elapsedMs(current) : 0,
    bytes: active && current ? current.sink.bytes : 0,
    levels: active ? { call: level(tabAnalyser), mic: level(micAnalyser) } : null,
    history: active ? history : null,
    silentMs: active ? silentMs : 0,
    hasMic: active && !!micStream,
    micMuted: active && micMuted
  };
}

// Add one point to the level history. Nothing is added while paused, so the strip freezes.
const HISTORY = 60, QUIET = 0.1;   // 60 half-second points = 30 seconds; 0.1 is about -54 dB
function sample() {
  const now = Date.now(), gap = sampledAt ? now - sampledAt : 0;
  sampledAt = now;
  if (!recorder || recorder.state !== "recording") return;
  const call = level(tabAnalyser), mic = level(micAnalyser);
  if (call == null) return;
  silentMs = call > QUIET ? 0 : silentMs + gap;
  history.call.push(Math.round(call * 100));
  history.mic.push(mic == null ? 0 : Math.round(mic * 100));
  if (history.call.length > HISTORY) { history.call.shift(); history.mic.shift(); }
}

// Recorded time so far, not counting pauses.
function elapsedMs(s) {
  if (!s) return 0;
  return Math.max(0, (s.endedAt || s.pausedAt || Date.now()) - s.t0 - s.pausedTotal);
}

// Loudness right now as 0..1 (-60 dB..0 dB), or null when there is no meter for that source.
function level(analyser) {
  if (!analyser) return null;
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) sum += v * v;
  const db = 10 * Math.log10(sum / buf.length + 1e-12);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

function pause() {
  if (!recorder || recorder.state !== "recording") return;
  recorder.pause();
  current.pausedAt = Date.now();
}

function resume() {
  if (!recorder || recorder.state !== "paused") return;
  recorder.resume();
  current.pausedTotal += Date.now() - current.pausedAt;
  current.pausedAt = 0;
}

// Meet's own mute only silences what the other people hear. This recording opens the mic
// separately, so it keeps hearing you unless you mute it here. A disabled track feeds silence
// into the mix (and into the level meter), and the file shows a gap rather than a cut.
function setMicMuted(muted) {
  if (!micStream) return;
  micMuted = !!muted;
  micStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
}

// The first video recording in a browser session takes Chrome about 10 seconds to begin
// (it is working out which video encoders exist), and video frames in that gap are lost.
// Recording a tiny synthetic video once, before the user presses Record, gets that wait
// out of the way; it stays warm for the rest of the browser session.
async function warm() {
  if (warming) return;
  warming = true;
  let timer = null, track = null;
  try {
    track = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = track.writable.getWriter();
    const canvas = new OffscreenCanvas(64, 64);
    const g = canvas.getContext("2d");
    let n = 0;
    timer = setInterval(() => {
      g.fillStyle = n++ % 2 ? "#000" : "#fff";
      g.fillRect(0, 0, 64, 64);
      const frame = new VideoFrame(canvas, { timestamp: n * 100000 });
      writer.write(frame).catch(() => {});
      frame.close();
    }, 100);
    await new Promise((resolve) => {
      const rec = new MediaRecorder(new MediaStream([track]), { mimeType: "video/webm;codecs=vp8" });
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try { if (rec.state !== "inactive") rec.stop(); } catch (e) {}
        resolve();
      };
      rec.ondataavailable = (e) => { if (e.data && e.data.size) finish(); };
      rec.onerror = finish;
      rec.start(250);
      setTimeout(finish, 25000);
    });
    log("encoder warmed up");
  } finally {
    clearInterval(timer);
    try { if (track) track.stop(); } catch (e) {}
    warming = false;
  }
}

async function start(msg) {
  starting = true;
  try {
    await begin(msg);
  } finally {
    starting = false;
  }
}

async function begin(msg) {
  await removeStaleTemps();
  micMuted = false;

  tabStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: msg.streamId } },
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: msg.streamId } }
  });
  const tabAudio = tabStream.getAudioTracks();
  const tabVideo = tabStream.getVideoTracks();
  log("tab tracks -> audio:", tabAudio.length, "video:", tabVideo.length);

  // Try to mix tab audio + mic with Web Audio.
  let mixedAudio = null;
  let micOk = false;
  try {
    ac = new AudioContext();
    if (ac.state === "suspended") { try { await ac.resume(); } catch (e) {} }
    log("AudioContext state:", ac.state);

    if (ac.state === "running" && tabAudio.length) {
      const dest = ac.createMediaStreamDestination();

      const tabSrc = ac.createMediaStreamSource(new MediaStream(tabAudio));
      tabSrc.connect(dest);
      tabSrc.connect(ac.destination); // you keep hearing the meeting
      tabAnalyser = ac.createAnalyser();
      tabSrc.connect(tabAnalyser);

      if (msg.includeMic) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const micSrc = ac.createMediaStreamSource(micStream);
          micSrc.connect(dest);
          micAnalyser = ac.createAnalyser();
          micSrc.connect(micAnalyser);
          micOk = true;
        } catch (e) {
          log("mic blocked:", e && e.name);
        }
      }
      mixedAudio = dest.stream.getAudioTracks();
    }
  } catch (e) {
    log("WebAudio mixing failed:", e);
  }

  // Build the recording stream. Audio only leaves the video out, which makes files far smaller.
  const audioOnly = !!msg.audioOnly;
  if (audioOnly) tabVideo.forEach((t) => t.stop());
  let recordStream;
  if (mixedAudio && mixedAudio.length) {
    recordStream = new MediaStream([...(audioOnly ? [] : tabVideo), ...mixedAudio]);
    audioNote = micOk ? "tab + mic" : "call audio (mic unavailable)";
  } else {
    if (audioOnly && !tabAudio.length) throw new Error("This tab has no audio to record.");
    // Fallback: record the tab directly so the partner's voice is still captured.
    recordStream = audioOnly ? new MediaStream(tabAudio) : tabStream;
    audioNote = tabAudio.length ? "call audio only" : "NO audio track from the tab";
    // Best-effort: keep the meeting audible while the tab is captured.
    try { passthru = new Audio(); passthru.srcObject = tabStream; passthru.play().catch(() => {}); } catch (e) {}
  }
  if (audioOnly) audioNote += ", no video";
  log("recording:", audioNote, "| audio tracks:", recordStream.getAudioTracks().length);

  const mime = audioOnly
    ? (MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm")
    : (MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus") ? "video/webm;codecs=vp9,opus" : "video/webm");

  const sink = await openSink();
  const session = {
    sink,
    note: audioNote,
    folder: msg.subfolder || "MeetRecordings",
    name: msg.name || "",          // the meeting's name, already made safe for a file name
    saveAs: !!msg.askWhereToSave,
    startedAt: new Date(),
    t0: Date.now(),
    pausedTotal: 0,
    pausedAt: 0,
    endedAt: 0
  };

  recorder = new MediaRecorder(recordStream, { mimeType: mime });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) sink.write(e.data); };
  recorder.onstop = () => {
    if (!session.endedAt) session.endedAt = session.pausedAt || Date.now();
    save(session);
  };
  recorder.onerror = (e) => report({ ok: false, error: "Recorder error: " + (e.error && e.error.name) });
  recorder.start(1000);
  current = session;
  saving++;
  history = { call: [], mic: [] };
  silentMs = sampledAt = 0;
  clearInterval(sampler);
  sampler = setInterval(sample, 500);

  const v = audioOnly ? tabAudio[0] : tabVideo[0];
  if (v) v.addEventListener("ended", () => {
    // The tab can no longer be captured (closed, navigated, capture revoked).
    stop();
    chrome.runtime.sendMessage({ type: "rec-ended" }).catch(() => {});
  });
}

async function stop() {
  if (recorder && recorder.state !== "inactive") {
    if (current && !current.endedAt) current.endedAt = current.pausedAt || Date.now();
    recorder.stop(); // fires onstop -> save()
  }
  clearInterval(sampler);
  micMuted = false;
  tabAnalyser = micAnalyser = null;
  for (const s of [tabStream, micStream]) if (s) s.getTracks().forEach((t) => t.stop());
  if (passthru) { try { passthru.pause(); } catch (e) {} passthru = null; }
  if (ac && ac.state !== "closed") { try { await ac.close(); } catch (e) {} }
  tabStream = micStream = ac = null;
}

// Where recorded chunks go: a temp file in OPFS, or memory if OPFS is unavailable.
async function openSink() {
  try {
    const dir = await navigator.storage.getDirectory();
    const tempName = `${TEMP_PREFIX}${Date.now()}.webm`;
    const handle = await dir.getFileHandle(tempName, { create: true });
    const writable = await handle.createWritable();
    liveTemps.add(tempName);
    let chain = Promise.resolve();
    let failed = null;
    return {
      tempName,
      bytes: 0,
      write(blob) {
        this.bytes += blob.size;
        chain = chain.then(() => writable.write(blob)).catch((e) => { failed = failed || e; });
      },
      async finish() {
        await chain;
        if (failed) {
          try { await writable.abort(); } catch (e) {}
          throw new Error("Could not write the recording to disk: " + (failed.message || failed));
        }
        await writable.close();
        return handle.getFile();
      }
    };
  } catch (e) {
    log("temp file unavailable, keeping the recording in memory:", e);
    const chunks = [];
    return {
      tempName: null,
      bytes: 0,
      write(blob) { this.bytes += blob.size; chunks.push(blob); },
      async finish() { return new Blob(chunks, { type: "video/webm" }); }
    };
  }
}

async function save(session) {
  const { sink, note } = session;
  let filename = null;
  try {
    const file = await sink.finish();
    if (!file.size) {
      await removeTemp(sink.tempName);
      // The video encoder takes a few seconds to start, so a very short recording can be empty.
      report({ ok: false, error: "Nothing was captured. Recordings of only a few seconds can come out empty; record a little longer." });
      return;
    }
    const ts = localStamp(session.startedAt);
    filename = `${session.folder}/${session.name ? session.name + " " : "meet-"}${ts}.webm`;
    log("saving", filename, Math.round(file.size / 1024) + " KB", "|", note);

    const url = URL.createObjectURL(file);
    pending.set(filename, { url, tempName: sink.tempName });
    const meta = { audioNote: note, durationMs: elapsedMs(session) };
    let r = await askDownload(url, filename, session.saveAs, meta);
    if (!r.ok && file.size <= DATA_URL_LIMIT) {
      log("download from file failed (" + r.error + "), retrying as data URL");
      r = await askDownload(await blobToDataURL(file), filename, session.saveAs, meta);
    }
    if (!r.ok) {
      await cleanup(filename);
      report({ ok: false, error: "Could not save the recording: " + r.error, audioNote: note });
    }
    // On success the background reports the result when the download finishes, then asks
    // us to clean up the temp file.
  } catch (e) {
    if (filename) await cleanup(filename); else await removeTemp(sink.tempName);
    report({ ok: false, error: String(e && e.message || e) });
  } finally {
    saving--;
  }
}

async function askDownload(url, filename, saveAs, meta) {
  try {
    const r = await chrome.runtime.sendMessage({ type: "do-download", url, filename, saveAs, ...meta });
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || "the download did not start" };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

async function cleanup(filename) {
  const p = pending.get(filename);
  if (!p) return;
  pending.delete(filename);
  URL.revokeObjectURL(p.url);
  await removeTemp(p.tempName);
}

async function removeTemp(name) {
  if (!name) return;
  liveTemps.delete(name);
  try { await (await navigator.storage.getDirectory()).removeEntry(name); } catch (e) {}
}

// Temp files left by a crash hold nothing usable (OPFS commits a write only on close).
async function removeStaleTemps() {
  try {
    const dir = await navigator.storage.getDirectory();
    const stale = [];
    for await (const name of dir.keys()) {
      if (name.startsWith(TEMP_PREFIX) && !liveTemps.has(name)) stale.push(name);
    }
    for (const name of stale) await dir.removeEntry(name).catch(() => {});
  } catch (e) {}
}

// Local time as YYYY-MM-DDTHH-MM-SS, so the file name matches your clock (not UTC).
function localStamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

function report(x) {
  chrome.runtime.sendMessage({ type: "save-result", ...x }).catch(() => {});
}
