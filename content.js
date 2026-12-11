// In-page pill on a Meet call: record / pause / stop, a running timer, and inline error
// messages. It can be dragged anywhere and remembers where you left it.
let host = null, ui = null;
let state = "off";            // "off" | "rec" | "paused"
let baseMs = 0, since = 0;    // recorded time at the last state change, and when that was
let tickTimer = null, toastTimer = null;
let sharing = false;          // true while you present your screen: the pill hides (share-watch.js)
let mic = "none";             // "on" | "muted" | "none": your mic in the recording (Meet's own mute is separate)
let toastKind = "";           // kind of the message on screen: "error", "ok" or "info"

const ICON = {
  rec: '<span class="dotbtn"></span>',
  stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>'
};

function inMeeting() {
  return /\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(location.pathname) ||
    !!document.querySelector('[aria-label*="Leave call" i]');
}

function makeUI() {
  if (host) return;
  host = document.createElement("div");
  // Default spot sits just above Meet's bottom control bar.
  host.style.cssText = "position:fixed;z-index:2147483647;right:16px;bottom:96px";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host{all:initial}
      .wrap{position:relative;font:13px system-ui,sans-serif}
      .pill{background:#202124;color:#fff;border-radius:999px;padding:5px 6px 5px 4px;
            box-shadow:0 2px 10px rgba(0,0,0,.45);display:flex;gap:6px;align-items:center;
            cursor:grab;user-select:none;touch-action:none}
      .pill.drag{cursor:grabbing}
      .grip{width:14px;height:20px;opacity:.55;display:flex;align-items:center;justify-content:center}
      .grip svg{width:10px;height:16px;fill:currentColor;stroke:none}
      .dot{width:9px;height:9px;border-radius:50%;background:#ea4335;animation:bl 1s infinite}
      .paused .dot{animation:none;background:#fdd663}
      .time{font-variant-numeric:tabular-nums;font-weight:600;min-width:38px}
      button{all:unset;box-sizing:border-box;cursor:pointer;height:28px;border-radius:999px;padding:0 12px;
             display:inline-flex;align-items:center;gap:6px;font:600 13px system-ui,sans-serif;color:#fff}
      button:focus-visible{outline:2px solid #8ab4f8;outline-offset:2px}
      svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
      #main.rec{background:#d93025}
      #main.rec:hover{background:#b3261e}
      #main.stop{background:#fff;color:#202124}
      #main.stop:hover{background:#e8eaed}
      #main.stop svg{fill:currentColor}
      #pause{width:28px;padding:0;justify-content:center;background:rgba(255,255,255,.14)}
      #pause:hover{background:rgba(255,255,255,.26)}
      #mic{width:28px;padding:0;justify-content:center;background:rgba(255,255,255,.14)}
      #mic:hover{background:rgba(255,255,255,.26)}
      #mic.muted{background:#fdd663;color:#202124}
      #mic.muted:hover{background:#fbc934}
      .dotbtn{width:9px;height:9px;border-radius:50%;background:#fff}
      /* Not recording: shrink to a red dot so it covers less of the call. It opens on hover or keyboard focus. */
      .pill.idle:not(:hover):not(.drag):not(:has(:focus-visible)){padding:4px}
      .pill.idle:not(:hover):not(.drag):not(:has(:focus-visible)) .grip,
      .pill.idle:not(:hover):not(.drag):not(:has(:focus-visible)) .lbl{display:none}
      .pill.idle:not(:hover):not(.drag):not(:has(:focus-visible)) #main{width:28px;padding:0;justify-content:center}
      /* Recording or paused: the tab capture records this pill into the video, so keep only the
         blinking dot until you point at it or tab to it. The buttons stay focusable (zero size,
         not display:none) so the keyboard can still open it. */
      .pill.live:not(:hover):not(.drag):not(:has(:focus-visible)){padding:8px;gap:0}
      .pill.live:not(:hover):not(.drag):not(:has(:focus-visible)) .grip,
      .pill.live:not(:hover):not(.drag):not(:has(:focus-visible)) .time{display:none}
      .pill.live:not(:hover):not(.drag):not(:has(:focus-visible)) button{width:0!important;height:0!important;min-width:0;padding:0!important;opacity:0;overflow:hidden}
      /* Floats beside the pill (not in its layout). placeToast() puts it above or below, left or right,
         wherever it fits on screen. */
      .toast{position:absolute;right:0;bottom:calc(100% + 8px);width:max-content;max-width:280px;background:#fce8e6;color:#8c1d18;border-radius:10px;padding:8px 10px;
             font-size:12px;line-height:1.4;box-shadow:0 2px 10px rgba(0,0,0,.35)}
      .toast.ok{background:#e6f4ea;color:#0d5a26}
      .toast.info{background:#e8f0fe;color:#174ea6}
      [hidden]{display:none!important}
      @keyframes bl{50%{opacity:.25}}
      @media (prefers-reduced-motion:reduce){.dot{animation:none}}
    </style>
    <div class="wrap">
      <div class="toast" id="toast" role="alert" hidden></div>
      <div class="pill" id="pill" role="group" aria-label="Meet Recorder">
        <span class="grip" title="Drag to move" aria-hidden="true">
          <svg viewBox="0 0 10 16"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>
        </span>
        <span class="dot" id="dot" hidden></span>
        <span class="time" id="time" role="timer" aria-label="Recorded time" hidden></span>
        <button id="mic" hidden></button>
        <button id="pause" hidden></button>
        <button id="main"></button>
      </div>
    </div>`;
  ui = {
    pill: root.getElementById("pill"),
    dot: root.getElementById("dot"),
    time: root.getElementById("time"),
    mic: root.getElementById("mic"),
    pause: root.getElementById("pause"),
    main: root.getElementById("main"),
    toast: root.getElementById("toast")
  };
  ui.main.onclick = () => send(state === "off" ? "start" : "stop");
  ui.pause.onclick = () => send(state === "paused" ? "resume" : "pause");
  ui.mic.onclick = () => send(mic === "muted" ? "mic-unmute" : "mic-mute");
  enableDrag();
  host.style.display = sharing ? "none" : "";
  document.documentElement.appendChild(host);
  paint();

  chrome.storage.local.get("pillPos").then(({ pillPos }) => { if (pillPos) place(pillPos.right, pillPos.bottom); }).catch(() => {});
  // Pick up a recording already running on this tab (e.g. after the page reloads).
  chrome.runtime.sendMessage({ type: "status" })
    .then((st) => setState(st && st.recordingHere ? (st.paused ? "paused" : "rec") : "off", (st && st.elapsedMs) || 0, st && st.mic))
    .catch(() => {});
}

async function send(type) {
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type });
  } catch (e) {
    r = { error: "Meet Recorder was reloaded. Refresh this page to use it again." };
  }
  if (r && r.error) toast(r.error, "error");
  else if (toastKind === "error") toast("");   // clear an old error; keep an "ok" or "info" note
}

// kind: "error" (default), "ok" or "info". Errors stay longer and are announced as alerts.
function toast(text, kind) {
  clearTimeout(toastTimer);
  toastKind = text ? kind || "error" : "";
  ui.toast.textContent = text;
  ui.toast.className = "toast" + (toastKind && toastKind !== "error" ? " " + toastKind : "");
  ui.toast.setAttribute("role", toastKind === "error" ? "alert" : "status");
  ui.toast.hidden = !text;
  placeToast();
  if (text) toastTimer = setTimeout(() => { ui.toast.hidden = true; toastKind = ""; }, toastKind === "error" ? 9000 : 6000);
}

function setState(next, elapsedMs, micState) {
  state = next;
  mic = next === "off" ? "none" : micState || "none";
  baseMs = elapsedMs || 0;
  since = Date.now();
  clearInterval(tickTimer);
  if (state === "rec") tickTimer = setInterval(paintTime, 1000);
  paint();
}

function fmt(ms) {
  const s = Math.floor(ms / 1000), p = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return (h ? h + ":" + p(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ":" + p(s % 60);
}

function paintTime() {
  if (!ui) return;
  const ms = state === "rec" ? baseMs + (Date.now() - since) : baseMs;
  ui.time.textContent = (state === "paused" ? "Paused " : "") + fmt(ms);
}

function paint() {
  if (!ui) return;
  const on = state !== "off";
  ui.pill.classList.toggle("paused", state === "paused");
  ui.pill.classList.toggle("idle", !on);
  ui.pill.classList.toggle("live", on);
  ui.dot.hidden = !on;
  ui.time.hidden = !on;
  ui.pause.hidden = !on;
  ui.mic.hidden = !on || mic === "none";
  ui.mic.classList.toggle("muted", mic === "muted");
  ui.mic.innerHTML = mic === "muted" ? ICON.micOff : ICON.mic;
  ui.mic.setAttribute("aria-label", mic === "muted" ? "Unmute my mic in the recording" : "Mute my mic in the recording");
  ui.mic.title = mic === "muted" ? "Unmute my mic in the recording" : "Mute my mic in the recording (Meet's own mute is separate)";
  ui.pause.innerHTML = state === "paused" ? ICON.play : ICON.pause;
  ui.pause.setAttribute("aria-label", state === "paused" ? "Resume recording" : "Pause recording");
  ui.pause.title = state === "paused" ? "Resume" : "Pause";
  ui.main.className = on ? "stop" : "rec";
  ui.main.innerHTML = on ? ICON.stop + "Stop" : ICON.rec + '<span class="lbl">Record</span>';
  ui.main.setAttribute("aria-label", on ? "Stop recording and save" : "Record this call");
  ui.main.title = on ? "" : "Record this call";
  paintTime();
}

// Put the note where it is visible: above the pill, or below it when there is no room above;
// right-aligned with the pill, or left-aligned when it would run off the left edge.
function placeToast() {
  if (!ui || ui.toast.hidden) return;
  const t = ui.toast, p = ui.pill.getBoundingClientRect();
  const th = t.offsetHeight, tw = t.offsetWidth, gap = 8;
  const above = p.top - gap - th >= 4 || window.innerHeight - p.bottom - gap - th < 4;
  t.style.top = above ? "auto" : `calc(100% + ${gap}px)`;
  t.style.bottom = above ? `calc(100% + ${gap}px)` : "auto";
  const fitsLeft = p.right - tw >= 4 || window.innerWidth - p.left - tw < 4;
  t.style.left = fitsLeft ? "auto" : "0";
  t.style.right = fitsLeft ? "0" : "auto";
}

// Keep the pill fully inside the window.
function place(right, bottom) {
  const w = host.offsetWidth || 120, h = host.offsetHeight || 40;
  const r = Math.max(8, Math.min(window.innerWidth - w - 8, right));
  const b = Math.max(8, Math.min(window.innerHeight - h - 8, bottom));
  host.style.right = r + "px";
  host.style.bottom = b + "px";
  placeToast();
  return { right: r, bottom: b };
}

function enableDrag() {
  let start = null;
  ui.pill.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    start = { x: e.clientX, y: e.clientY, right: parseFloat(host.style.right), bottom: parseFloat(host.style.bottom) };
    ui.pill.setPointerCapture(e.pointerId);
    ui.pill.classList.add("drag");
  });
  ui.pill.addEventListener("pointermove", (e) => {
    if (start) place(start.right - (e.clientX - start.x), start.bottom - (e.clientY - start.y));
  });
  const end = () => {
    if (!start) return;
    start = null;
    ui.pill.classList.remove("drag");
    const pos = place(parseFloat(host.style.right), parseFloat(host.style.bottom));
    chrome.storage.local.set({ pillPos: pos }).catch(() => {});
  };
  ui.pill.addEventListener("pointerup", end);
  ui.pill.addEventListener("pointercancel", end);
  window.addEventListener("resize", () => place(parseFloat(host.style.right), parseFloat(host.style.bottom)));
}

chrome.runtime.onMessage.addListener((m) => {
  if (m.type === "rec-state") setState(m.state, m.elapsedMs, m.mic);
  else if (m.type === "toast" && ui) toast(m.text, m.kind);
});

// Hide the pill while you present your screen, so it is not in what the others see.
// The toolbar popup still has Record / Pause / Stop meanwhile.
window.addEventListener("message", (e) => {
  if (e.source !== window || !e.data || typeof e.data.meetRecorderSharing !== "boolean") return;
  sharing = e.data.meetRecorderSharing;
  if (host) host.style.display = sharing ? "none" : "";
});

// Get Chrome's video encoder ready now, so a recording started later has video from the start.
chrome.runtime.sendMessage({ type: "warm" }).catch(() => {});

setInterval(() => { if (inMeeting()) makeUI(); }, 2000);
