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
