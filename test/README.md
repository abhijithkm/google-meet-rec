# Tests

None of this ships in the extension zip.

## Unit tests

```
npm test
```

Checks the helpers in `shared.js` (folder and file-name cleaning) and that `manifest.json` is
consistent (no `tabs` permission, every file it names exists, the shortcuts are there).

## End-to-end checks

```
npm run test:e2e
```

Starts a throwaway headless Chrome with this extension loaded and drives the real code:

- `features.mjs`: the recorder (video and audio-only), mic mute, saving under the meeting name,
  the recent list, shortcuts, the Meet page pill's mic button and notes, and the popup controls.
- `note-placement.mjs`: the pill's notes stay fully on screen, off the pill, at every edge and corner.
- `pill-and-popup.mjs`: the pill collapsing to a dot, the popup's folder and silence behaviour,
  and that the extension still works without the `tabs` permission.

What they do **not** cover: tab capture itself. Chrome only allows it after a person clicks the
toolbar icon, so the checks replace that one stream with a synthetic one and use Chrome's fake
microphone. Keyboard shortcuts cannot be pressed either: the checks call the handler directly
and confirm the commands are registered. A real call is still the last check.

Needs Google Chrome and a network connection (the pill checks open `meet.google.com` and
`example.com` in the throwaway browser). Settings, by environment variable:

- `CHROME_PATH`: the Chrome program, if it is not in `C:\Program Files\Google\Chrome\Application`.
- `EXT_ID`: Chrome works out an unpacked extension's id from its folder. The default is the id
  for `C:\MyApps\meet-recorder`; if the project lives elsewhere, run once and use the id the
  error message prints.

Profiles, downloads and screenshots go to `%TEMP%\meet-recorder-e2e`, not into the project.
