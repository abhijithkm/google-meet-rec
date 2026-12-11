// Minimal CDP-over-pipe driver for installed Chrome, with a throwaway profile.
import { spawn } from "node:child_process";
import fs from "node:fs";

export async function launch({ chrome, profile, headless = true, downloads, extraArgs = [], fakeMedia = true }) {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile + "/Default", { recursive: true });
  if (downloads) {
    fs.writeFileSync(profile + "/Default/Preferences", JSON.stringify({
      download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
      savefile: { default_directory: downloads }
    }));
  }
  const args = [
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
    ...(fakeMedia ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] : []),
    ...extraArgs,
    ...(headless ? ["--headless=new"] : []),
    "about:blank"
  ];
  const proc = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  const out = proc.stdio[3], inp = proc.stdio[4];
  let id = 0, buf = "";
  const waiting = new Map();
  const listeners = [];
  inp.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && waiting.has(msg.id)) {
        const { res, rej } = waiting.get(msg.id);
        waiting.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else for (const l of listeners) l(msg);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const m = { id: ++id, method, params };
    if (sessionId) m.sessionId = sessionId;
    waiting.set(m.id, { res, rej });
    out.write(JSON.stringify(m) + "\0");
  });
  const onEvent = (fn) => listeners.push(fn);
  const close = () => { try { proc.kill(); } catch (e) {} };
  return { send, onEvent, close, proc };
}

export async function evalIn(send, sessionId, expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
