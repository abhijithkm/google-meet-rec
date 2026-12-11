// Unit tests for the small pure helpers in shared.js, and sanity checks on the manifest.
// Run: npm test   (or: node --test test/unit/)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// shared.js is a plain script (importScripts in the worker, a script tag in the popup), so
// load it into a fresh context and pull the helpers out.
const ctx = {};
vm.runInNewContext(read("shared.js") + ";this.api = { cleanFolder, meetingTitle, fileLabel }", ctx);
const { cleanFolder, meetingTitle, fileLabel } = ctx.api;

test("cleanFolder makes a safe relative path", () => {
  assert.equal(cleanFolder("../x"), "x");
  assert.equal(cleanFolder("Work: Q4?"), "Work Q4");
  assert.equal(cleanFolder("CON"), "_CON");
  assert.equal(cleanFolder(""), "MeetRecordings");
  assert.equal(cleanFolder(undefined), "MeetRecordings");
  assert.equal(cleanFolder("a\\b"), "a/b");
  assert.equal(cleanFolder("..."), "MeetRecordings");
  assert.equal(cleanFolder(" a / b "), "a/b");
});

test("meetingTitle drops the 'Meet' prefix", () => {
  assert.equal(meetingTitle({ title: "Meet - Weekly sync" }), "Weekly sync");
  assert.equal(meetingTitle({ title: "Meet – abc-defg-hij" }), "abc-defg-hij");
  assert.equal(meetingTitle({ title: "Meet" }), "Google Meet call");
  assert.equal(meetingTitle({}), "Google Meet call");
  assert.equal(meetingTitle(null), "Google Meet call");
});

test("fileLabel gives a file-safe meeting name, or nothing", () => {
  const f = (title) => fileLabel({ title });
  assert.equal(f("Meet - Weekly sync: Q4"), "Weekly sync Q4");
  assert.equal(f("Meet - abc-defg-hij"), "");                 // only the meeting code: no name
  assert.equal(f("Meet"), "");
  assert.equal(f(""), "");
  assert.equal(f("Meet – Design/Review <v2>?"), "Design Review v2");
  assert.equal(f("Meet - ...Standup. "), "Standup");
  assert.equal(f("Meet - " + "x".repeat(200)), "x".repeat(80));
  assert.equal(f("Meet - ടീം മീറ്റിംഗ്"), "ടീം മീറ്റിംഗ്");   // non-Latin names survive
});

test("manifest is consistent", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.equal(m.manifest_version, 3);
  // The tabs permission shows an install warning about browsing history and is not needed.
  assert.ok(!m.permissions.includes("tabs"), "tabs permission is not needed");
  assert.deepEqual(m.host_permissions, ["https://meet.google.com/*"]);
  const files = [
    m.background.service_worker,
    m.action.default_popup,
    ...Object.values(m.icons),
    ...Object.values(m.action.default_icon),
    ...m.content_scripts.flatMap((c) => c.js)
  ];
  for (const f of files) assert.ok(fs.existsSync(path.join(root, f)), `manifest points at a missing file: ${f}`);
  for (const name of ["toggle-recording", "toggle-pause"]) {
    assert.ok(m.commands[name] && m.commands[name].description, `command ${name} is missing`);
  }
});
