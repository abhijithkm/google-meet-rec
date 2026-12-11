// Shared setup for the end-to-end checks: starts a throwaway Chrome with this extension loaded.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evalIn, sleep } from "./cdp.mjs";
export { evalIn, sleep };

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// Profiles, downloads and screenshots go here, never into the project.
export const WORK = path.join(os.tmpdir(), "meet-recorder-e2e");
// Chrome derives an unpacked extension's id from its folder path. The default is the id for
// C:\MyApps\meet-recorder; if you keep the project elsewhere, set EXT_ID (see chrome://extensions).
export const EXT_ID = process.env.EXT_ID || "mplekmjhpochaahioemclelimmaooaab";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

export async function boot({ profile, fakeMedia = false, headless = true }) {
  fs.mkdirSync(WORK, { recursive: true });
  const L = await launch({
    chrome: CHROME, profile: path.join(WORK, profile), downloads: path.join(WORK, "downloads"), headless, fakeMedia,
    extraArgs: [`--allowlisted-extension-id=${EXT_ID}`, "--window-size=1280,800"]
  });
  const { id } = await L.send("Extensions.loadUnpacked", { path: ROOT });
  if (id !== EXT_ID) throw new Error(`the extension id is ${id}; run again with EXT_ID=${id}`);
  const send = L.send;
  const attach = async (urlPart, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      const { targetInfos } = await send("Target.getTargets");
      const t = targetInfos.find((x) => x.url.includes(urlPart));
      if (t) return (await send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
      await sleep(250);
    }
    throw new Error("no target " + urlPart);
  };
  const sw = await attach(`chrome-extension://${id}/background.js`);
  const bg = (e) => evalIn(send, sw, e);
  const open = async (url) => {
    const { targetId } = await send("Target.createTarget", { url });
    const s = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    return { targetId, s, ev: (e) => evalIn(send, s, e) };
  };
  const shot = async (s, name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" }, s);
    fs.mkdirSync(path.join(WORK, "shots"), { recursive: true });
    const f = path.join(WORK, "shots", name + ".png");
    fs.writeFileSync(f, Buffer.from(data, "base64"));
    return f;
  };
  return { ...L, id, attach, bg, open, shot };
}
export const results = [];
export const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log((ok ? "PASS " : "FAIL ") + name + (detail !== undefined ? "  " + JSON.stringify(detail) : "")); };
export const summary = () => { const f = results.filter((r) => !r.ok).length; console.log(`\n${results.length - f}/${results.length} passed`); return f; };
