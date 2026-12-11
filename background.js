// Service worker: coordinates start/stop/pause and downloads. The offscreen document is the
// real recorder and the source of truth (the worker can be put to sleep mid-call).
importScripts("shared.js"); // cleanFolder, meetingTitle, fileLabel
const log = (...a) => console.log("[MeetRec/bg]", ...a);

// Downloads we started: id -> { filename, audioNote, durationMs }. Kept in memory because a
// small download can finish before a storage write lands, and mirrored to storage.session in
// case the worker restarts while a Save dialog is open.
const ourDownloads = new Map();

async function hasOffscreen() {
  return await chrome.offscreen.hasDocument();
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Record the active Google Meet tab with MediaRecorder."
  });
}

async function offscreenState() {
  if (!(await hasOffscreen())) return null;
  try {
    return await chrome.runtime.sendMessage({ target: "offscreen", type: "state" });
  } catch (e) { return null; }
}

async function offscreenRecording() {
  const s = await offscreenState();
  return !!(s && s.recording);
}

// Close the recorder document once it is neither recording nor saving.
async function closeOffscreenIfIdle() {
  const s = await offscreenState();
  if (!s || s.recording || s.busy) return;
  try { await chrome.offscreen.closeDocument(); log("offscreen closed"); } catch (e) {}
}

async function startRecording(tabId) {
  if (await offscreenRecording()) return { ok: false, error: "Already recording. Stop the current recording first." };
  if (tabId == null) return { ok: false, error: "No tab to record." };

  const tab = await chrome.tabs.get(tabId);
  if (!/^https:\/\/meet\.google\.com\//.test(tab.url || "")) {
    return { ok: false, error: "Open a Google Meet tab, then start." };
  }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (e) {
    log("getMediaStreamId failed", e);
    return { ok: false, error: "Chrome needs one click on the extension's toolbar icon on this Meet tab first. Click the icon, then start." };
  }

  await ensureOffscreen();
  const o = await chrome.storage.local.get(["includeMic", "askWhereToSave", "subfolder", "recordVideo", "remind"]);
  const resp = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "start",
    streamId,
    includeMic: o.includeMic !== false,
    audioOnly: o.recordVideo === false,
    askWhereToSave: !!o.askWhereToSave,
    subfolder: cleanFolder(o.subfolder),
    name: fileLabel(tab)
  });

  if (resp && resp.ok) {
    await chrome.storage.local.set({
      recordingTabId: tabId,
      recordingMeta: { title: meetingTitle(tab), url: tab.url }
    });
    indicate("rec");
    tell(tabId, "rec", 0, resp.hasMic ? "on" : "none");
    if (o.remind !== false) toastTab(tabId, "Recording started. Tell everyone on the call.", "info");
    log("recording started on tab", tabId);
  } else {
    log("offscreen start failed", resp);
    await closeOffscreenIfIdle();
  }
  return resp || { ok: false, error: "The recorder did not respond." };
}

async function stopRecording() {
  if (!(await hasOffscreen())) { await markStopped(); return { ok: false, error: "Nothing is recording." }; }
  let resp;
  try {
    resp = await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" });
  } catch (e) {
    resp = { ok: false, error: String(e && e.message || e) };
  }
  await markStopped();
  log("stop requested", resp);
  return resp || { ok: true };
}

// Pause or resume; the offscreen recorder answers with its new state.
async function setPaused(paused) {
  if (!(await offscreenRecording())) return { ok: false, error: "Nothing is recording." };
  let s;
  try {
    s = await chrome.runtime.sendMessage({ target: "offscreen", type: paused ? "pause" : "resume" });
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  if (!s || !s.ok) return s || { ok: false, error: "The recorder did not respond." };
  const state = s.paused ? "paused" : "rec";
  indicate(state);
  const { recordingTabId } = await chrome.storage.local.get("recordingTabId");
  if (recordingTabId != null) tell(recordingTabId, state, s.elapsedMs, micOf(s));
  return { ok: true, paused: s.paused };
}

// Mute or unmute your mic in the recording only. Meet's own mute is separate.
async function setMicMuted(muted) {
  if (!(await offscreenRecording())) return { ok: false, error: "Nothing is recording." };
  let s;
  try {
    s = await chrome.runtime.sendMessage({ target: "offscreen", type: muted ? "mic-mute" : "mic-unmute" });
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  if (!s || !s.ok) return s || { ok: false, error: "The recorder did not respond." };
  if (!s.hasMic) return { ok: false, error: "Your microphone is not being recorded." };
  const { recordingTabId } = await chrome.storage.local.get("recordingTabId");
  if (recordingTabId != null) tell(recordingTabId, s.paused ? "paused" : "rec", s.elapsedMs, micOf(s));
  return { ok: true, micMuted: s.micMuted };
}

// "on" | "muted" | "none" (no mic in this recording), from the recorder's state.
const micOf = (s) => (!s || !s.hasMic ? "none" : s.micMuted ? "muted" : "on");

// Keyboard shortcuts (see "commands" in the manifest). Returns the result so it can be tested.
async function runCommand(command, tab) {
  const tabId = tab && tab.id;
  let r = null;
  if (command === "toggle-recording") {
    r = (await offscreenRecording()) ? await stopRecording() : await startRecording(tabId);
  } else if (command === "toggle-pause") {
    const s = await offscreenState();
    r = s && s.recording ? await setPaused(!s.paused) : { ok: false, error: "Nothing is recording." };
  }
  if (r && r.error && tabId != null) toastTab(tabId, r.error, "error");
  return r;
}
chrome.commands.onCommand.addListener((command, tab) => { runCommand(command, tab); });

// Chrome's first video recording in a browser session takes about 10 seconds to begin and
// loses the video in that gap. Do a tiny throwaway recording once per session, as soon as a
// Meet page opens, so the real one starts at once. See warm() in offscreen.js.
let warmingNow = false;
async function warmEncoder() {
  if (warmingNow) return;
  const { warmed } = await chrome.storage.session.get("warmed");
  if (warmed) return;
  warmingNow = true;
  try {
    await ensureOffscreen();
    const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "warm" });
    if (r && r.ok) await chrome.storage.session.set({ warmed: true });
  } catch (e) {
    log("warm-up failed", e);
  } finally {
    warmingNow = false;
    await closeOffscreenIfIdle();
  }
}

// Clear every "recording" indicator: icon, badge, page pill, remembered tab.
async function markStopped() {
  const { recordingTabId } = await chrome.storage.local.get("recordingTabId");
  if (recordingTabId != null) {
    tell(recordingTabId, "off", 0);
    // The file is saved a moment later; remember which page to tell about it.
    await chrome.storage.session.set({ lastRecTab: recordingTabId });
  }
  await chrome.storage.local.remove(["recordingTabId", "recordingMeta"]);
  indicate("off");
}

// Toolbar icon and badge for "off" | "rec" | "paused".
function indicate(state) {
  const set = state === "off" ? "idle" : "rec";
  chrome.action.setIcon({ path: { 16: `icons/${set}-16.png`, 32: `icons/${set}-32.png`, 48: `icons/${set}-48.png` } });
  chrome.action.setBadgeText({ text: state === "rec" ? "REC" : state === "paused" ? "II" : "" });
  chrome.action.setBadgeBackgroundColor({ color: state === "paused" ? "#b06000" : "#d00000" });
  chrome.action.setTitle({ title: state === "rec" ? "Meet Recorder: recording" : state === "paused" ? "Meet Recorder: paused" : "Meet Recorder" });
}

// Tell the Meet page's pill what is happening.
function tell(tabId, state, elapsedMs, mic) {
  chrome.tabs.sendMessage(tabId, { type: "rec-state", state, elapsedMs: elapsedMs || 0, mic: mic || "none" }).catch(() => {});
}

// A short message on the Meet page: kind is "error", "ok" or "info".
function toastTab(tabId, text, kind) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: "toast", text, kind }).catch(() => {});
}

// Tell the page we last recorded about how saving went.
async function notifyPage(text, kind) {
  const { lastRecTab } = await chrome.storage.session.get("lastRecTab");
  toastTab(lastRecTab, text, kind);
}

async function rememberDownload(id, info) {
  ourDownloads.set(id, info);
  const key = "dl-" + id;
  await chrome.storage.session.set({ [key]: info });
  // The download may already have finished and been taken while we were writing.
  if (!ourDownloads.has(id)) await chrome.storage.session.remove(key);
}

async function takeDownload(id) {
  const key = "dl-" + id;
  let info = ourDownloads.get(id);
  ourDownloads.delete(id);
  if (!info) info = (await chrome.storage.session.get(key))[key];
  await chrome.storage.session.remove(key);
  return info || null;
}

// After a browser restart nothing can still be recording; drop stale indicators.
chrome.runtime.onStartup.addListener(() => { markStopped(); });

// If the recorded tab closes, stop so the file is still saved.
chrome.tabs.onRemoved.addListener(async (id) => {
  const { recordingTabId } = await chrome.storage.local.get("recordingTabId");
  if (id === recordingTabId) stopRecording();
});

// When one of our downloads finishes, record the result and free the temp file.
chrome.downloads.onChanged.addListener(async (d) => {
  const state = d.state && d.state.current;
  if (state !== "complete" && state !== "interrupted") return;
  const info = await takeDownload(d.id);
  if (!info) return; // not ours

  if (state === "complete") {
    let item = null;
    try { [item] = await chrome.downloads.search({ id: d.id }); } catch (e) {}
    const saved = {
      ok: true,
      filename: info.filename,
      path: (item && item.filename) || null,
      bytes: (item && item.fileSize) || 0,
      durationMs: info.durationMs || 0,
      audioNote: info.audioNote,
      downloadId: d.id,
      at: Date.now()
    };
    // The popup lists the five newest recordings.
    const { recent } = await chrome.storage.local.get("recent");
    await chrome.storage.local.set({ lastSave: saved, recent: [saved, ...(recent || [])].slice(0, 5) });
    await notifyPage("Saved: " + String(info.filename).split("/").pop().replace(/\.webm$/i, ""), "ok");
  } else {
    const why = (d.error && d.error.current) || "unknown reason";
    const text = why === "USER_CANCELED" ? "You cancelled the Save dialog, so the recording was not saved." : "Download interrupted: " + why;
    await chrome.storage.local.set({ lastSave: { ok: false, error: text, at: Date.now() } });
    await notifyPage(text, "error");
  }
  log("download", d.id, state);

  try { await chrome.runtime.sendMessage({ target: "offscreen", type: "cleanup", filename: info.filename }); } catch (e) {}
  await closeOffscreenIfIdle();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "offscreen") return; // for the offscreen document, not us

  (async () => {
    if (msg.type === "start") {
      let tabId = msg.tabId ?? sender.tab?.id;
      if (tabId == null) {
        const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
        tabId = t?.id;
      }
      sendResponse(await startRecording(tabId));

    } else if (msg.type === "stop") {
      sendResponse(await stopRecording());

    } else if (msg.type === "pause" || msg.type === "resume") {
      sendResponse(await setPaused(msg.type === "pause"));

    } else if (msg.type === "mic-mute" || msg.type === "mic-unmute") {
      sendResponse(await setMicMuted(msg.type === "mic-mute"));

    } else if (msg.type === "status") {
      const s = await offscreenState();
      const rec = !!(s && s.recording);
      const { lastSave, recent, recordingTabId, recordingMeta } =
        await chrome.storage.local.get(["lastSave", "recent", "recordingTabId", "recordingMeta"]);
      sendResponse({
        recording: rec,
        paused: rec && !!s.paused,
        elapsedMs: rec ? s.elapsedMs : 0,
        bytes: rec ? s.bytes : 0,
        levels: rec ? s.levels : null,
        history: rec ? s.history || null : null,
        silentMs: rec ? s.silentMs || 0 : 0,
        hasMic: rec && !!s.hasMic,
        micMuted: rec && !!s.micMuted,
        mic: rec ? micOf(s) : "none",
        recent: recent || [],
        audioNote: rec ? s.audioNote : "",
        meta: rec ? recordingMeta || null : null,
        recordingHere: rec && sender.tab != null && sender.tab.id === recordingTabId,
        lastSave: lastSave || null
      });

    } else if (msg.type === "warm") {
      // Sent when a Meet page or the popup opens; answer at once, warm up in the background.
      sendResponse({ ok: true });
      await warmEncoder();

    } else if (msg.type === "rec-ended") {
      // The offscreen recorder stopped by itself (the tab could no longer be captured).
      await markStopped();
      log("recording ended by the tab");

    } else if (msg.type === "save-result") {
      // Reported by the offscreen recorder when saving failed.
      await chrome.storage.local.set({
        lastSave: { ok: msg.ok, error: msg.error, filename: msg.filename, audioNote: msg.audioNote, at: Date.now() }
      });
      log("save-result", msg);
      if (!msg.ok) await notifyPage(msg.error || "The recording could not be saved.", "error");
      await closeOffscreenIfIdle();

    } else if (msg.type === "do-download") {
      // The offscreen document cannot use chrome.downloads, so it hands us a URL to save.
      try {
        const id = await chrome.downloads.download({ url: msg.url, filename: msg.filename, saveAs: !!msg.saveAs });
        await rememberDownload(id, { filename: msg.filename, audioNote: msg.audioNote, durationMs: msg.durationMs });
        sendResponse({ ok: true, id });
      } catch (e) {
        log("download failed", e);
        sendResponse({ ok: false, error: String(e && e.message || e) });
      }

    } else {
      sendResponse({ ok: true });
    }
  })();
  return true; // async response
});
