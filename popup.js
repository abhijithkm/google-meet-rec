// Toolbar popup. Three main states: not on a Meet tab, ready to record, recording/paused.
// cleanFolder and meetingTitle come from shared.js.
const $ = (s) => document.querySelector(s);
const MEET = /^https:\/\/meet\.google\.com\//;
const NOTICE = "Heads up: I'm recording this call.";
const COPY_LABEL = 'Copy a "this call is being recorded" note';

const settings = { includeMic: true, askWhereToSave: false, subfolder: "MeetRecordings" };
let micPerm = "prompt";      // "granted" | "prompt" | "denied"
let activeTab = null;
let state = {};              // last status from the background
let announced = null;        // last state read out to screen readers
let lastDownloadId = null;
let pollTimer = null;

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
  renderLast(rec ? null : st.lastSave);
  announce(rec ? (st.paused ? "Recording paused" : "Recording") : "");
}

function renderIdle() {
  $("#mTitle").textContent = meetingTitle(activeTab);
  $("#mUrl").textContent = (activeTab.url || "").replace(/^https:\/\//, "").replace(/[?#].*$/, "");

  const micOff = !settings.includeMic;
  const ready = micPerm === "granted";
  show($("#micAllow"), !micOff && !ready);
  show($("#micChip"), micOff || ready);
  $("#micChip").className = micOff ? "chip" : "chip ok";
  $("#micChipText").textContent = micOff ? "Mic off" : "Mic ready";
  $("#folderChipText").textContent = settings.askWhereToSave ? "Ask each time" : settings.subfolder;
}

function renderRec(st) {
  $("#timer").textContent = fmtClock(st.elapsedMs || 0);
  $("#recSub").textContent = ((st.meta && st.meta.title) || "Google Meet call") + " · " + fmtBytes(st.bytes || 0);

  const lv = st.levels;
  const hasMeters = !!(lv && lv.call != null);
  show($("#meters"), hasMeters);
  show($("#noMeters"), !hasMeters);
  if (hasMeters) {
    setMeter($("#callMeter"), lv.call);
    const mic = lv.mic != null;
    show($("#micMeter"), mic);
    show($("#micNone"), !mic);
    if (mic) setMeter($("#micMeter"), lv.mic);
  }

  const btn = $("#pause");
  const want = st.paused ? "resume" : "pause";
  if (btn.dataset.mode !== want) {
    btn.dataset.mode = want;
    $("#pauseText").textContent = st.paused ? "Resume" : "Pause";
    $("#pauseIcon").innerHTML = st.paused ? '<path d="M8 5l11 7-11 7z" />' : '<path d="M8 5v14M16 5v14" />';
  }
}

function setMeter(el, v) {
  const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
  el.firstElementChild.style.width = pct + "%";
  el.setAttribute("aria-valuenow", pct);
}

function renderLast(last) {
  show($("#last"), !!last);
  if (!last) return;
  show($("#lastOk"), !!last.ok);
  show($("#lastErr"), !last.ok);
  if (last.ok) {
    const full = last.path || last.filename || "";
    $("#lastName").textContent = basename(full);
    $("#lastName").title = full;
    $("#lastMeta").textContent = [
      last.durationMs ? fmtDuration(last.durationMs) : "",
      last.bytes ? fmtBytes(last.bytes) : "",
      last.audioNote || ""
    ].filter(Boolean).join(" · ");
    lastDownloadId = last.downloadId ?? null;
    show($("#showFile"), lastDownloadId != null);
  } else {
    $("#lastErr").textContent = last.error || "The last recording could not be saved.";
  }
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
$("#openMeet").onclick = () => { chrome.tabs.create({ url: "https://meet.google.com/" }); window.close(); };
$("#showFile").onclick = () => { if (lastDownloadId != null) chrome.downloads.show(lastDownloadId); };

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

function renderSettings() {
  $("#includeMic").checked = settings.includeMic;
  $("#askWhereToSave").checked = settings.askWhereToSave;
  $("#subfolder").value = settings.subfolder;
  const where = "Downloads\\" + settings.subfolder.replace(/\//g, "\\");
  $("#folderHint").textContent = settings.askWhereToSave
    ? `The Save dialog suggests ${where}.`
    : `Saved to ${where}.`;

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
$("#askWhereToSave").onchange = (e) => {
  settings.askWhereToSave = e.target.checked;
  chrome.storage.local.set({ askWhereToSave: settings.askWhereToSave });
  renderSettings();
};
$("#subfolder").onchange = (e) => {
  settings.subfolder = cleanFolder(e.target.value);
  chrome.storage.local.set({ subfolder: settings.subfolder });
  renderSettings();
};

(async () => {
  const v = await chrome.storage.local.get(["includeMic", "askWhereToSave", "subfolder"]);
  settings.includeMic = v.includeMic !== false; // default on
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
