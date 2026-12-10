// Runs in the page's own world (content.js cannot see Meet's getDisplayMedia call from its
// isolated world). Tells content.js when a screen share starts and ends, so the pill can
// stay out of what the other people see.
(() => {
  const md = navigator.mediaDevices;
  if (!md || !md.getDisplayMedia) return;

  const tracks = new Set();   // screen-share video tracks, and any clones Meet makes of them
  let sharing = false, timer = null;

  function check() {
    for (const t of tracks) if (t.readyState === "ended") tracks.delete(t);
    const now = tracks.size > 0;
    if (now !== sharing) {
      sharing = now;
      window.postMessage({ meetRecorderSharing: sharing }, location.origin);
    }
    if (!now) { clearInterval(timer); timer = null; }
    else if (!timer) timer = setInterval(check, 1000);   // stop() fires no "ended" event, so poll
  }

  const getDisplayMedia = md.getDisplayMedia.bind(md);
  md.getDisplayMedia = async (...args) => {
    const stream = await getDisplayMedia(...args);
    for (const t of stream.getVideoTracks()) tracks.add(t);
    check();
    return stream;
  };

  const clone = MediaStreamTrack.prototype.clone;
  MediaStreamTrack.prototype.clone = function () {
    const copy = clone.call(this);
    if (tracks.has(this)) tracks.add(copy);
    return copy;
  };
})();
