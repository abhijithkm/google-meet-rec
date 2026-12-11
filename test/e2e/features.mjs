// Real Chrome, real extension: mic mute, audio-only, toasts, shortcuts, popup controls.
// Only Chrome's tab-capture stream is stubbed (it needs a human click); the recorder code,
// the save pipeline and the pages are the real ones. Fake mic comes from Chrome's fake device.
import fs from "node:fs";
import { boot, check, summary, sleep, evalIn } from "./lib.mjs";

const B = await boot({ profile: "profile-features", headless: true, fakeMedia: true });
const waitFor = async (fn, ms = 9000, step = 250) => { for (let i = 0; i < ms / step; i++) { const v = await fn(); if (v) return v; await sleep(step); } return null; };

// A stand-in for the tab capture: moving video plus a tone, like a call would give.
const STUB = `(()=>{ if (window.__stubbed) return 1; window.__stubbed = true;
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (c && c.video && c.video.mandatory) {
      const cv = document.createElement("canvas"); cv.width = 320; cv.height = 180; const g = cv.getContext("2d");
      setInterval(() => { g.fillStyle = "#" + ((Math.random() * 0xffffff) | 0).toString(16).padStart(6, "0"); g.fillRect(0, 0, 320, 180); }, 100);
      const vs = cv.captureStream(10);
      const ctx = new AudioContext(); const osc = ctx.createOscillator(); const d = ctx.createMediaStreamDestination();
      osc.connect(d); osc.start();
      return new MediaStream([...vs.getVideoTracks(), ...d.stream.getAudioTracks()]);
    }
    return orig(c);
  };
  return 1; })()`;

async function offscreenPage() {
  await B.bg("ensureOffscreen()");
  const s = await B.attach(`${B.id}/offscreen.html`);
  const ev = (e) => evalIn(B.send, s, e);
  await ev(STUB);
  return ev;
}
const lastSaveAfter = async (t0) => waitFor(async () => {
  const { lastSave } = await B.bg(`chrome.storage.local.get("lastSave")`);
  return lastSave && lastSave.at >= t0 ? lastSave : null;
}, 30000);
const offscreenClosed = () => waitFor(async () => !(await B.bg("chrome.offscreen.hasDocument()")), 8000, 200);

try {
  // ---- Video recording with the real start(), stop() and save() ----
  let t0 = Date.now();
  let off = await offscreenPage();
  await off(`warm()`);   // what a Meet page does at load: Chrome's first video encode is slow
  await off(`start({ streamId: "x", includeMic: true, audioOnly: false, subfolder: "E2E", name: "Video test", askWhereToSave: false })`);
  await sleep(3000);
  const v = await off(`({ ...stateInfo(), mime: recorder.mimeType, video: recorder.stream.getVideoTracks().length, audio: recorder.stream.getAudioTracks().length })`);
  check("video recording running with a mic", v.recording && v.hasMic && !v.micMuted, v);
  check("video recording has a video track", v.mime.startsWith("video/webm") && v.video === 1 && v.audio === 1, { mime: v.mime, video: v.video });

  // ---- Mic mute: the level meter and the track must both go silent ----
  const heard = await off(`(async()=>{ for (let i=0;i<200;i++){ if (level(micAnalyser) > 0.01) return true; await new Promise(r=>setTimeout(r,20)); } return false; })()`);
  check("mic is heard before muting (fake beep)", heard === true);
  await off(`setMicMuted(true)`);
  await sleep(150);   // the analyser still holds ~40 ms of sound from before the mute
  const m = await off(`(async()=>{ const out=[]; for (let i=0;i<40;i++){ out.push(level(micAnalyser)); await new Promise(r=>setTimeout(r,30)); }
    return { max: Math.max(...out), enabled: micStream.getAudioTracks()[0].enabled, state: stateInfo().micMuted }; })()`);
  check("muted: track disabled and state says muted", m.enabled === false && m.state === true, m);
  check("muted: mic level is silent", m.max === 0, m.max);
  await sleep(1500);
  const hist = await off(`history.mic.slice(-2)`);
  check("muted: level history shows silence", hist.every((x) => x === 0), hist);
  await off(`setMicMuted(false)`);
  const un = await off(`({ enabled: micStream.getAudioTracks()[0].enabled, muted: stateInfo().micMuted })`);
  check("unmuted again", un.enabled === true && un.muted === false, un);
  await off(`setMicMuted(true)`);   // leave it muted when the recording stops, to check it resets

  await off(`stop()`);
  const after = await off(`({ muted: micMuted })`);
  check("mute resets when recording stops", after.muted === false, after);
  const ls1 = await lastSaveAfter(t0);
  check("video file saved under the meeting name", ls1 && ls1.ok && /E2E[\\/]Video test \d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm$/.test(ls1.path), ls1 && ls1.path);
  const size1 = ls1 && ls1.path && fs.existsSync(ls1.path) ? fs.statSync(ls1.path).size : -1;
  check("video file has content", size1 > 1000, size1);
  const recent1 = await B.bg(`chrome.storage.local.get("recent")`);
  check("recent list has the recording", recent1.recent && recent1.recent[0] && recent1.recent[0].downloadId === ls1.downloadId, recent1.recent && recent1.recent.length);
  await offscreenClosed();

  // ---- Audio only ----
  t0 = Date.now();
  off = await offscreenPage();
  await off(`start({ streamId: "x", includeMic: true, audioOnly: true, subfolder: "E2E", name: "Audio test", askWhereToSave: false })`);
  await sleep(2500);
  const a = await off(`({ ...stateInfo(), mime: recorder.mimeType, video: recorder.stream.getVideoTracks().length, audio: recorder.stream.getAudioTracks().length,
    tabVideoEnded: tabStream.getVideoTracks().every(t => t.readyState === "ended"), note: audioNote })`);
  check("audio-only recording runs with a mic", a.recording && a.hasMic, a);
  check("audio-only: no video track in the file's stream", a.video === 0 && a.audio === 1 && a.mime.startsWith("audio/webm"), { mime: a.mime, video: a.video });
  check("audio-only: tab video capture released", a.tabVideoEnded === true);
  check("audio-only: note says no video", /no video/.test(a.note), a.note);
  await off(`stop()`);
  const ls2 = await lastSaveAfter(t0);
  check("audio file saved under the meeting name", ls2 && ls2.ok && /Audio test \d{4}/.test(ls2.path), ls2 && ls2.path);
  const size2 = ls2 && ls2.path && fs.existsSync(ls2.path) ? fs.statSync(ls2.path).size : -1;
  check("audio file has content and is smaller than the video one", size2 > 500 && size2 < size1, { audio: size2, video: size1 });
  check("recent list keeps both (newest first)", (await B.bg(`chrome.storage.local.get("recent")`)).recent.length === 2);
  await offscreenClosed();

  // ---- Shortcuts ----
  const cmds = await B.bg("chrome.commands.getAll()");
  // Chrome started by automation assigns no keys, so only the registration can be checked here.
  const reg = Object.fromEntries(cmds.map((c) => [c.name, c.description]));
  check("both shortcuts registered", /record/i.test(reg["toggle-recording"] || "") && /pause/i.test(reg["toggle-pause"] || ""), reg);
  const mf = await B.bg("chrome.runtime.getManifest().commands");
  check("manifest suggests Alt+Shift+R and Alt+Shift+P", mf["toggle-recording"].suggested_key.default === "Alt+Shift+R" && mf["toggle-pause"].suggested_key.default === "Alt+Shift+P", mf);

  const meet = await B.open("https://meet.google.com/abc-defg-hij");
  await B.open("https://example.com/");
  await sleep(3000);
  const meetId = await B.bg(`chrome.tabs.query({url:"https://meet.google.com/*"}).then(t=>t[0].id)`);
  const exId = await B.bg(`chrome.tabs.query({}).then(ts=>ts.find(t=>t.url===undefined && t.id!==${meetId} && !t.title)?.id ?? null)`);

  const pill = (js) => meet.ev(`(()=>{const h=[...document.documentElement.children].find(e=>e.style.zIndex==="2147483647"); if(!h) return null; const r=h.shadowRoot; ${js}})()`);
  await waitFor(() => pill("return 1"), 9000);
  const toastState = () => pill(`const t=r.getElementById("toast"); return { hidden:t.hidden, text:t.textContent, cls:t.className, role:t.getAttribute("role") }`);

  const r1 = await B.bg(`runCommand("toggle-pause", { id: ${meetId} })`);
  check("pause shortcut with nothing recording is refused", r1 && !r1.ok && /Nothing is recording/.test(r1.error), r1);
  const t1 = await waitFor(async () => { const t = await toastState(); return t && !t.hidden ? t : null; }, 4000, 200);
  check("...and the Meet page shows why", t1 && /Nothing is recording/.test(t1.text) && t1.role === "alert", t1);
  const r2 = await B.bg(`runCommand("toggle-recording", { id: ${exId} })`);
  check("record shortcut on a non-Meet tab is refused", r2 && !r2.ok && /Google Meet/.test(r2.error), r2);

  // ---- Pill: mic button and toasts ----
  const mic = () => pill(`const b=r.getElementById("mic"); return { hidden:b.hidden, muted:b.classList.contains("muted"), label:b.getAttribute("aria-label") }`);
  await B.bg(`tell(${meetId}, "rec", 0, "on")`);
  await sleep(400);
  const m1 = await mic();
  check("pill shows a mic button while recording", !m1.hidden && !m1.muted && /Mute my mic/.test(m1.label), m1);
  await B.bg(`tell(${meetId}, "rec", 0, "muted")`);
  await sleep(300);
  const m2 = await mic();
  check("pill mic button shows muted state", !m2.hidden && m2.muted && /Unmute my mic/.test(m2.label), m2);
  await B.bg(`tell(${meetId}, "rec", 0, "none")`);
  await sleep(300);
  check("no mic in the recording: no mic button", (await mic()).hidden === true);
  await B.bg(`tell(${meetId}, "off", 0)`);
  await sleep(300);
  check("mic button hidden when not recording", (await mic()).hidden === true);

  await B.bg(`toastTab(${meetId}, "Saved: Weekly sync", "ok")`);
  const t2 = await waitFor(async () => { const t = await toastState(); return t && !t.hidden && /Saved/.test(t.text) ? t : null; }, 3000, 150);
  check("saved note appears, styled as ok, announced politely", t2 && /\bok\b/.test(t2.cls) && t2.role === "status", t2);
  await B.bg(`toastTab(${meetId}, "Recording started. Tell everyone on the call.", "info")`);
  await sleep(300);
  const t3 = await toastState();
  check("start reminder appears as info", t3 && !t3.hidden && /Tell everyone/.test(t3.text) && /\binfo\b/.test(t3.cls), t3);

  // ---- Popup: mic row, settings, shortcuts line ----
  const popup = await B.open(`chrome-extension://${B.id}/popup.html`);
  await sleep(1200);
  await popup.ev(`window.__calls = []; window.__muted = false;
    chrome.runtime.sendMessage = async (m) => { window.__calls.push(m.type); if (m.type === "mic-mute") window.__muted = true; if (m.type === "mic-unmute") window.__muted = false;
      return { recording:true, paused:false, elapsedMs:5000, bytes:1000, levels:{call:0.4,mic:0.2}, history:{call:[10,20,30],mic:[5,5,5]}, silentMs:0, hasMic:true, micMuted:window.__muted, meta:{title:"x"}, recent:[], lastSave:null }; }; 1`);
  await sleep(1500);
  const p1 = await popup.ev(`({ row: !document.querySelector("#micRow").hidden, text: document.querySelector("#micToggleText").textContent, note: document.querySelector("#micNote").textContent, key: document.querySelector("#micKeyText").textContent, pressed: document.querySelector("#micToggle").getAttribute("aria-pressed") })`);
  check("popup offers Mute my mic and warns Meet's mute is separate", p1.row && p1.text === "Mute my mic" && /even if you mute in Meet/.test(p1.note) && p1.pressed === "false", p1);
  await popup.ev(`document.querySelector("#micToggle").click()`);
  await sleep(1500);
  const p2 = await popup.ev(`({ calls: window.__calls.filter(c => c.startsWith("mic")), text: document.querySelector("#micToggleText").textContent, note: document.querySelector("#micNote").textContent, key: document.querySelector("#micKeyText").textContent, pressed: document.querySelector("#micToggle").getAttribute("aria-pressed") })`);
  check("clicking it sends mic-mute and the popup shows muted", p2.calls.includes("mic-mute") && p2.text === "Unmute my mic" && /muted in this recording only/.test(p2.note) && p2.key === "Muted" && p2.pressed === "true", p2);

  await popup.ev(`document.querySelector("#gear").click()`);
  await sleep(500);
  const s1 = await popup.ev(`({ video: document.querySelector("#recordVideo").checked, remind: document.querySelector("#remind").checked, keys: document.querySelector("#keysText").textContent })`);
  check("settings default: video on, reminder on", s1.video === true && s1.remind === true, s1);
  check("settings line lists both shortcuts (keys unset in automation)", /start or stop/.test(s1.keys) && /pause or resume/.test(s1.keys), s1.keys);
  await popup.ev(`const c = document.querySelector("#recordVideo"); c.checked = false; c.dispatchEvent(new Event("change", { bubbles: true })); 1`);
  const stored = await B.bg(`chrome.storage.local.get(["recordVideo","remind"])`);
  check("turning video off is stored", stored.recordVideo === false, stored);
} catch (e) {
  console.log("HARNESS ERROR", e.stack || e.message);
  check("harness", false, e.message);
} finally {
  const f = summary();
  B.close();
  process.exit(f ? 1 : 0);
}
