const state = document.getElementById("state");
const help = document.getElementById("help");

async function request() {
  state.className = "wait";
  state.textContent = "Requesting microphone…";
  help.style.display = "none";
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    state.className = "ok";
    state.textContent = "Microphone allowed ✓ — you can close this tab and start recording.";
  } catch (e) {
    state.className = "err";
    state.textContent = "Blocked: " + (e && e.name || e);
    help.style.display = "block";
  }
}

document.getElementById("retry").onclick = request;
request();
