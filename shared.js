// Helpers shared by the service worker (importScripts) and the popup (script tag).

// Turn the folder text from Settings into a safe relative path for chrome.downloads.
function cleanFolder(raw) {
  const parts = String(raw || "")
    .split(/[\\/]+/)
    .map((p) => p.replace(/[<>:"|?*\x00-\x1f]/g, "").replace(/^[. ]+|[. ]+$/g, ""))
    .filter(Boolean)
    .map((p) => (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(p) ? "_" + p : p));
  return parts.join("/") || "MeetRecordings";
}

// "Meet - abc-defg-hij" -> "abc-defg-hij"; a bare "Meet" or nothing -> a generic name.
function meetingTitle(tab) {
  return String((tab && tab.title) || "").replace(/^Meet(\s*[-–—]\s*|$)/i, "").trim() || "Google Meet call";
}

// The meeting's name made safe for a file name: "Meet - Weekly sync: Q4" -> "Weekly sync Q4".
// Empty when the call has no name (Meet then shows only its code, like abc-defg-hij).
function fileLabel(tab) {
  const t = meetingTitle(tab);
  if (t === "Google Meet call" || /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(t)) return "";
  return t.replace(/[<>:"\/\\|?*~\x00-\x1f]/g, " ").replace(/\s+/g, " ")
    .replace(/^[. ]+/, "").slice(0, 80).replace(/[. ]+$/, "");
}
