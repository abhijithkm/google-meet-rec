// Toolbar popup. Three main states: not on a Meet tab, ready to record, recording/paused.
// cleanFolder and meetingTitle come from shared.js.
const $ = (s) => document.querySelector(s);
const MEET = /^https:\/\/meet\.google\.com\//;
const NOTICE = "Heads up: I'm recording this call.";
const COPY_LABEL = 'Copy a "this call is being recorded" note';

const settings = { includeMic: true, askWhereToSave: false, subfolder: "MeetRecordings", recordVideo: true, remind: true };
const MIC_ICON = '<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />';
const MIC_OFF_ICON = '<rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" />';
let micPerm = "prompt";      // "granted" | "prompt" | "denied"
let activeTab = null;
let state = {};              // last status from the background
let announced = null;        // last state read out to screen readers
let recentKey = "";          // what the recent list last showed, so a poll doesn't rebuild it
let pollTimer = null;
const SLOTS = 60;            // points across the level strip (half a second each)
const SILENCE_MS = 30000;    // warn after this long without call sound; shorter pauses are normal talk

const show = (el, on) => { el.hidden = !on; };
const pad = (n) => String(n).padStart(2, "0");

function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function fmtBytes(n) {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const basename = (p) => String(p || "").split(/[\\/]/).pop();

function render() {
  const st = state;
  const rec = !!st.recording;
  const onMeet = !!(activeTab && MEET.test(activeTab.url || ""));

  show($("#rec"), rec);
  show($("#idle"), !rec && onMeet);
  show($("#offMeet"), !rec && !onMeet);
  show($("#copyNotice"), rec || onMeet);
  show($("#recChip"), rec);
  $("#recChip").classList.toggle("paused", !!st.paused);
  $("#recChipText").textContent = st.paused ? "Paused" : "REC";

  if (rec) renderRec(st);
  else if (onMeet) renderIdle();
  renderRecent(rec ? null : st);
  announce(rec ? (st.paused ? "Recording paused" : "Recording") : "");
}

function renderIdle() {
  $("#mTitle").textContent = meetingTitle(activeTab);

  const micOff = !settings.includeMic;
  const ready = micPerm === "granted";
  show($("#micAllow"), !micOff && !ready);
  $("#readyLine").textContent = [
    micOff ? "Mic off" : ready ? "Mic ready" : "",
    settings.recordVideo ? "" : "Audio only",
    settings.askWhereToSave ? "Asks where to save" : "Saves to " + settings.subfolder
  ].filter(Boolean).join(" · ");
}

function renderRec(st) {
  $("#timer").textContent = fmtClock(st.elapsedMs || 0);
  $("#recSub").textContent = ((st.meta && st.meta.title) || "Google Meet call") + " · " + fmtBytes(st.bytes || 0);

  $("#rec").classList.toggle("paused", !!st.paused);

  const lv = st.levels, h = st.history;
  const hasLevels = !!(lv && lv.call != null && h);
  show($("#levels"), hasLevels);
  show($("#noMeters"), !hasLevels);
  if (hasLevels) {
    const mic = lv.mic != null;
    $("#micKey").classList.toggle("off", !mic || !!st.micMuted);
    $("#micKeyText").textContent = !mic ? "No mic" : st.micMuted ? "Muted" : "You";
    drawStrip(h, mic);
    $("#strip").setAttribute("aria-label",
      `Audio levels. Call ${Math.round(lv.call * 100)} percent` +
      (mic ? `, your microphone ${Math.round(lv.mic * 100)} percent.` : ". Your microphone is not being recorded."));
  }
  // Meet's own mute does not reach this recording, so say so, and offer a mute of its own.
  const hasMic = !!st.hasMic;
  show($("#micRow"), hasMic);
  if (hasMic) {
    $("#micToggle").setAttribute("aria-pressed", String(!!st.micMuted));
    $("#micToggleText").textContent = st.micMuted ? "Unmute my mic" : "Mute my mic";
    $("#micToggleIcon").innerHTML = st.micMuted ? MIC_OFF_ICON : MIC_ICON;
    $("#micNote").textContent = st.micMuted
      ? "Your mic is muted in this recording only. Meet still hears you."
      : "Your mic is recorded even if you mute in Meet.";
  }

  const silent = hasLevels && !st.paused && st.silentMs >= SILENCE_MS;
  show($("#silent"), silent);
  // Whole tens of seconds, so the text (and a screen reader) is not updated on every poll.
  if (silent) {
    const text = `No sound from the call for ${fmtDuration(Math.floor(st.silentMs / 10000) * 10000)}. This is normal if everyone is quiet.`;
    if ($("#silent").textContent !== text) $("#silent").textContent = text;
  }

  const btn = $("#pause");
  const want = st.paused ? "resume" : "pause";
  if (btn.dataset.mode !== want) {
    btn.dataset.mode = want;
    $("#pauseText").textContent = st.paused ? "Resume" : "Pause";
    $("#pauseIcon").innerHTML = st.paused ? '<path d="M8 5l11 7-11 7z" />' : '<path d="M8 5v14M16 5v14" />';
  }
}

// The last 30 seconds of levels as bars, newest at the right edge: the call grows up from
// the middle line, your microphone grows down.
function drawStrip(h, mic) {
  const c = $("#strip"), css = getComputedStyle(c);
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, ht = c.clientHeight;
  if (!w) return;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(ht * dpr); }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, ht);
  const inset = 4, mid = ht / 2, step = (w - 2 * inset) / SLOTS, bar = Math.max(1, step - 1);
  const color = (name) => css.getPropertyValue(name).trim();
  g.fillStyle = color("--line");
  g.fillRect(inset, mid - 0.5, w - 2 * inset, 1);
  const first = SLOTS - h.call.length;
  const bars = (vals, name, up) => {
    g.fillStyle = color(name);
    vals.forEach((v, i) => {
      const len = Math.max(1, (v / 100) * (mid - inset - 1));   // silence still leaves a dot
      g.fillRect(inset + (first + i) * step, up ? mid - 1 - len : mid + 1, bar, len);
    });
  };
  bars(h.call, "--meter", true);
  if (mic) bars(h.mic, "--accent", false);
}

// The newest recordings (up to five), and the reason if the latest one was not saved.
function renderRecent(st) {
  const last = st && st.lastSave;
  const list = !st ? [] : st.recent && st.recent.length ? st.recent : last && last.ok ? [last] : [];
  const failed = !!(last && !last.ok);
  show($("#last"), failed || list.length > 0);
  show($("#lastErr"), failed);
  if (failed) $("#lastErr").textContent = last.error || "The last recording could not be saved.";
  show($("#recentLabel"), list.length > 0);

  const key = JSON.stringify(list.map((r) => [r.downloadId, r.at]));
  if (key === recentKey) return;
  recentKey = key;
  $("#recent").replaceChildren(...list.map((r) => {
    const li = $("#recentRow").content.firstElementChild.cloneNode(true);
    const full = r.path || r.filename || "";
    const name = basename(full).replace(/\.webm$/i, "");
    li.querySelector(".name").textContent = name;
    li.querySelector(".name").title = full;
    li.querySelector(".meta").textContent = [
      r.durationMs ? fmtDuration(r.durationMs) : "",
      r.bytes ? fmtBytes(r.bytes) : "",
      r.audioNote || ""
    ].filter(Boolean).join(" · ");
    const btn = li.querySelector("button");
    btn.setAttribute("aria-label", "Show " + name + " in folder");
    btn.hidden = r.downloadId == null;
    btn.onclick = () => chrome.downloads.show(r.downloadId);
    return li;
  }));
}

// Read state changes out once, not on every poll.
function announce(text) {
  if (announced === null) { announced = text; return; } // first paint: nothing changed yet
  if (text === announced) return;
  $("#sr").textContent = text || "Recording stopped";
  announced = text;
}

function showMsg(text) {
  $("#msg").textContent = text || "";
  show($("#msg"), !!text);
}

async function refresh() {
  clearTimeout(pollTimer);
  try {
    state = (await chrome.runtime.sendMessage({ type: "status" })) || {};
  } catch (e) {
    state = {};
  }
  render();
  pollTimer = setTimeout(refresh, state.recording ? 250 : 1000);
}

async function act(msg, button) {
  showMsg("");
  if (button) button.disabled = true;
  let r;
  try {
    r = await chrome.runtime.sendMessage(msg);
  } catch (e) {
    r = { error: String(e && e.message || e) };
  }
  if (button) button.disabled = false;
  if (r && r.error) showMsg(r.error);
  await refresh();
}

$("#start").onclick = () => act({ type: "start", tabId: activeTab && activeTab.id }, $("#start"));
$("#stop").onclick = () => act({ type: "stop" }, $("#stop"));
$("#pause").onclick = () => act({ type: state.paused ? "resume" : "pause" }, $("#pause"));
$("#micToggle").onclick = () => act({ type: state.micMuted ? "mic-unmute" : "mic-mute" }, $("#micToggle"));
$("#openMeet").onclick = () => { chrome.tabs.create({ url: "https://meet.google.com/" }); window.close(); };

$("#copyNotice").onclick = async () => {
  try {
    await navigator.clipboard.writeText(NOTICE);
    $("#copyText").textContent = "Copied. Paste it into the Meet chat.";
  } catch (e) {
    $("#copyText").textContent = "Couldn't copy. Tell them yourself.";
  }
  setTimeout(() => { $("#copyText").textContent = COPY_LABEL; }, 2500);
};

// One-time microphone permission: a popup can't hold the prompt (Chrome throws
// NotAllowedError), so open a real extension tab that requests it and remembers it.
function openMicPage() {
  chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") });
  window.close();
}
$("#micAllow").onclick = openMicPage;
$("#micSetup").onclick = openMicPage;

// Settings view
function showSettings(on) {
  show($("#viewMain"), !on);
  show($("#viewSettings"), on);
  show($("#back"), on);
  show($("#gear"), !on);
  $("#title").textContent = on ? "Settings" : "Meet Recorder";
  if (on) renderSettings(); else render();
  (on ? $("#back") : $("#gear")).focus();
}

function renderFolderHint() {
  const where = "Downloads" + (navigator.platform.startsWith("Win") ? "\\" : "/") +
    settings.subfolder.replace(/\//g, navigator.platform.startsWith("Win") ? "\\" : "/");
  $("#folderHint").textContent = settings.askWhereToSave
    ? `The Save dialog suggests ${where}.`
    : `Saved to ${where}.`;
}

// Show the shortcuts as Chrome has them set (empty when another extension took the keys).
async function renderKeys() {
  let cmds = [];
  try { cmds = await chrome.commands.getAll(); } catch (e) {}
  const key = (name) => { const c = cmds.find((x) => x.name === name); return (c && c.shortcut) || "not set"; };
  $("#keysText").textContent = `Shortcuts: ${key("toggle-recording")} start or stop, ${key("toggle-pause")} pause or resume.`;
}

function renderSettings() {
  renderKeys();
  $("#recordVideo").checked = settings.recordVideo;
  $("#remind").checked = settings.remind;
  $("#includeMic").checked = settings.includeMic;
  $("#askWhereToSave").checked = settings.askWhereToSave;
  $("#subfolder").value = settings.subfolder;
  renderFolderHint();

  const needMic = settings.includeMic && micPerm !== "granted";
  show($("#micSetup"), needMic);
  show($("#micState"), settings.includeMic);
  $("#micState").textContent = !needMic
    ? "Microphone access is allowed."
    : micPerm === "denied"
      ? "Chrome is blocking the microphone for this extension, so your voice won't be recorded."
      : "Allow access once so your voice is recorded.";
}

$("#gear").onclick = () => showSettings(true);
$("#back").onclick = () => showSettings(false);
$("#includeMic").onchange = (e) => {
  settings.includeMic = e.target.checked;
  chrome.storage.local.set({ includeMic: settings.includeMic });
  renderSettings();
};
$("#recordVideo").onchange = (e) => {
  settings.recordVideo = e.target.checked;
  chrome.storage.local.set({ recordVideo: settings.recordVideo });
};
$("#remind").onchange = (e) => {
  settings.remind = e.target.checked;
  chrome.storage.local.set({ remind: settings.remind });
};
$("#keysBtn").onclick = () => { chrome.tabs.create({ url: "chrome://extensions/shortcuts" }); window.close(); };
$("#askWhereToSave").onchange = (e) => {
  settings.askWhereToSave = e.target.checked;
  chrome.storage.local.set({ askWhereToSave: settings.askWhereToSave });
  renderSettings();
};
// Save as you type: clicking outside closes the popup, and that can skip the change event.
// The box itself is left alone while typing (cleaning would eat a trailing space); it is
// tidied when you leave it.
function saveFolder() {
  settings.subfolder = cleanFolder($("#subfolder").value);
  chrome.storage.local.set({ subfolder: settings.subfolder });
}
$("#subfolder").oninput = () => { saveFolder(); renderFolderHint(); };
$("#subfolder").onchange = () => { saveFolder(); renderSettings(); };

(async () => {
  const v = await chrome.storage.local.get(["includeMic", "askWhereToSave", "subfolder", "recordVideo", "remind"]);
  settings.includeMic = v.includeMic !== false; // default on
  settings.recordVideo = v.recordVideo !== false; // default on
  settings.remind = v.remind !== false;           // default on
  settings.askWhereToSave = !!v.askWhereToSave;
  settings.subfolder = cleanFolder(v.subfolder);

  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Covers Meet tabs opened before the extension was installed (no page script there yet).
  if (activeTab && MEET.test(activeTab.url || "")) chrome.runtime.sendMessage({ type: "warm" }).catch(() => {});

  try {
    const p = await navigator.permissions.query({ name: "microphone" });
    micPerm = p.state;
    p.onchange = () => { micPerm = p.state; $("#viewSettings").hidden ? render() : renderSettings(); };
  } catch (e) {}

  refresh();
})();
