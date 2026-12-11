# Meet Recorder

A small Chrome/Edge extension that records **your own** Google Meet calls (the Meet tab's video,
everyone's audio and your microphone) and saves a `.webm` file to a folder on your computer.

It shows a red toolbar icon, a **REC** badge and a pill on the Meet page while it runs. Recording
a call where you are a participant is normal, but in many places you must tell the other people
that you are recording. Please do; the popup has a button that copies a short note for the chat.

## Install (load unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder (the one containing `manifest.json`).
4. Pin "Meet Recorder" to the toolbar.

## Use

1. Join a Google Meet call.
2. Click the extension's toolbar icon, then **Start recording**. The popup shows which call it
   will record, whether your microphone is ready, and where the file will go.
3. While it records, the popup shows the elapsed time, the file size so far, and the last 30
   seconds of sound: the call above the middle line, your microphone below it. If the call
   has been silent for 30 seconds, it tells you, in case nothing is being picked up. That is
   normal if everyone is quiet.
   **Pause** stops recording without ending the file (the timer turns amber and the strip
   freezes); **Resume** carries on.
4. Click **Stop and save**, or close the Meet tab. The file is saved automatically. Leaving the
   call without closing the tab does not stop the recording.
5. The popup then lists your five most recent recordings (name, length, size, audio sources),
   each with a **Show in folder** button. When the file is saved, the Meet page also shows a
   short "Saved: name" note.

### Muting your mic in the recording

The extension opens your microphone separately from Meet, so **muting yourself in Meet does not
mute you in the recording**: the others stop hearing you, but the file still has your voice. To
leave your voice out of the file, use **Mute my mic** in the popup, or the mic button on the
pill while recording. That mutes it in the recording only; Meet still hears you. It resets when
the recording ends.

### Keyboard shortcuts

- **Alt+Shift+R**: start or stop recording the Meet tab you are on.
- **Alt+Shift+P**: pause or resume.

Starting from a shortcut counts as the toolbar click Chrome requires. Change the keys at
`chrome://extensions/shortcuts`; the popup's Settings lists the keys currently set.

On the Meet page there is also a small pill. Point at it or tab to it to open it: **Record**
when idle, or a timer with **Pause** and **Stop** while recording. Otherwise it stays a small
dot (red, blinking while recording, amber when paused). The recording captures the Meet tab,
so anything on the page, the pill included, ends up in the video; the dot keeps that small.
Drag the open pill by its handle to move it; it remembers where you put it.
The pill hides while you present your screen in the call, so the others do not see it, and
comes back when you stop presenting. Use the toolbar popup to pause or stop meanwhile.

## Settings

Click the gear icon in the popup.

- **Record my microphone**: on by default. Off records only the call audio you hear. The first
  time, click **Allow microphone access**; it opens a tab that asks Chrome for permission once.
- **Record video**: on by default. Off makes an audio-only recording (a much smaller file,
  `audio/webm` with the same `.webm` name).
- **Remind me to tell everyone**: on by default. Shows a short note on the Meet page when
  recording starts, so you remember to tell the others.
- **Ask where to save each time**: shows a Save dialog after every recording.
- **Folder**: the subfolder of Downloads to save into (default `MeetRecordings`). Characters
  Windows does not allow, `..`, and leading or trailing dots are removed.

## Where files go

Recordings save to your browser's **Downloads** folder, inside the folder from Settings. Files
are named after the meeting, like `Weekly sync 2026-12-10T09-30-00.webm`, using your local time
when the recording started. A call with no name (Meet shows only its code, like `abc-defg-hij`)
is saved as `meet-YYYY-MM-DDTHH-MM-SS.webm`. Characters Windows does not allow are removed.
Play them in Chrome, VLC, or most video players.

## Notes and limits

- Chrome only lets an extension capture a tab after you click the toolbar icon on that tab. So
  the pill's **Record** button works once you have clicked the toolbar icon on that Meet tab;
  if it can't start, it says so on the page.
- The first video recording in a browser session takes Chrome about 10 seconds to get going,
  and video in that gap would be lost. To avoid that, the extension does a tiny throwaway
  recording (a 64×64 blank video, never saved) once per browser session when a Meet page
  opens. If you press Record within about 10 seconds of opening Meet for the first time, the
  first seconds may have audio only.
- A recording of only a few seconds can come out empty for the same reason.
- While recording, the video streams into a temporary file in the extension's private storage
  rather than memory, so long calls are fine. The temporary file is deleted after the download
  finishes.
- It records the **Meet browser tab**. Keep that tab open; you can switch to other tabs and
  apps while it records.
- Video quality follows what the tab shows (the Meet grid, whoever is pinned, or a shared
  screen).
- `.webm` is the native format. If you need `.mp4`, convert afterwards (for example with
  ffmpeg: `ffmpeg -i meet-....webm meet.mp4`).

## Files

- `manifest.json`: extension manifest (MV3).
- `background.js`: starts, pauses and stops; owns the recorder document; runs the download;
  switches the toolbar icon and badge.
- `offscreen.html` / `offscreen.js`: captures the tab, mixes in your mic, measures audio
  levels, writes the recording to a temporary file and hands it to `background.js` to download.
- `popup.html` / `popup.js`: the toolbar popup and its Settings view.
- `content.js`: the pill on the Meet page.
- `share-watch.js`: runs in the page itself and tells `content.js` when you start and stop
  presenting your screen.
- `shared.js`: small helpers used by both `background.js` and the popup.
- `mic.html` / `mic.js`: one-time microphone permission page.
- `icons/`: toolbar icons (idle and recording). Regenerate with `node tools/make-icons.mjs`.

Development only (left out of the release zip):

- `test/`: unit tests (`npm test`) and end-to-end checks in a real Chrome (`npm run test:e2e`).
  See `test/README.md`.
- `tools/release.mjs`: bumps the version, commits, pushes, zips and publishes a GitHub release.
  Try it with `node tools/release.mjs 1.5.0 --dry-run`.
- `package.json`: names those scripts. There is nothing to install.
