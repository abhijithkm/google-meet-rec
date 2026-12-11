#!/usr/bin/env node
// Cut a release in one go: bump the version, commit, push, zip, publish on GitHub.
//
//   node tools/release.mjs 1.5.0 --notes notes.md     (or: npm run release -- 1.5.0 --notes notes.md)
//   node tools/release.mjs 1.5.0 --dry-run            checks everything and builds the zip, changes nothing
//
// Needs git and the GitHub CLI (gh), signed in. Run it from a clean checkout of main. The commit
// is made with the repository's own git identity, which is printed so you can see it. The zip
// leaves out dev files (tools, test, package.json) and is built from the committed files only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// execFileSync returns null when stdout is inherited (push, gh), so treat that as "".
const run = (cmd, args, opts = {}) =>
  (execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }) || "").trim();
const die = (msg) => { console.error("release: " + msg); process.exit(1); };
const step = (msg) => console.log("\n> " + msg);

const argv = process.argv.slice(2);
const dry = argv.includes("--dry-run");
const ni = argv.indexOf("--notes");
const notesFile = ni >= 0 ? path.resolve(argv[ni + 1] || "") : null;
const version = argv.find((a, i) => /^\d+\.\d+\.\d+$/.test(a) && argv[i - 1] !== "--notes");
const EXCLUDE = [":(exclude)tools", ":(exclude)test", ":(exclude)package.json"];

if (!version) die("usage: node tools/release.mjs <x.y.z> --notes <file> [--dry-run]");
const tag = "v" + version;

const manifestPath = path.join(root, "manifest.json");
const manifestText = fs.readFileSync(manifestPath, "utf8");
const current = JSON.parse(manifestText).version;
const num = (v) => v.split(".").map(Number);
const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

// ---- Checks (a dry run reports problems that would stop a real one, and carries on) ----
step(`Checking release ${tag} (manifest is at ${current})`);
const problems = [];
if (!newer(version, current)) problems.push(`${version} is not newer than ${current}`);
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
if (branch !== "main") problems.push(`on branch ${branch}, releases go from main`);
if (run("git", ["status", "--porcelain"])) problems.push("the working tree has uncommitted changes");
if (run("git", ["tag", "-l", tag]) || run("git", ["ls-remote", "--tags", "origin", tag])) problems.push(`tag ${tag} already exists`);
if (!dry) {
  if (!notesFile) problems.push("give the release notes with --notes <file>");
  else if (!fs.existsSync(notesFile)) problems.push(`notes file not found: ${notesFile}`);
}
for (const p of problems) console.log((dry ? "  would stop: " : "  problem: ") + p);
if (problems.length && !dry) die("fix the problems above and run it again");

step("Running the unit tests");
execFileSync(process.execPath, ["--test", "test/unit/*.test.mjs"], { cwd: root, stdio: "inherit" });

const zipPath = path.join(os.tmpdir(), `meet-recorder-${version}.zip`);
const buildZip = () => {
  fs.rmSync(zipPath, { force: true });
  run("git", ["archive", "--format=zip", `--prefix=meet-recorder-${version}/`, "-o", zipPath, "HEAD", "--", ".", ...EXCLUDE]);
};

if (dry) {
  step("Dry run: building the zip from HEAD (the version inside it is still " + current + ")");
  buildZip();
  console.log(`  ${zipPath}  ${fs.statSync(zipPath).size} bytes`);
  // List what went in: the same archive as a tar stream (tar cannot always read a zip).
  try {
    const stream = execFileSync("git", ["archive", "--format=tar", `--prefix=meet-recorder-${version}/`, "HEAD", "--", ".", ...EXCLUDE], { cwd: root, maxBuffer: 1 << 28 });
    const names = execFileSync("tar", ["-tf", "-"], { input: stream, encoding: "utf8" }).split("\n").filter((n) => n && !n.endsWith("/"));
    console.log(names.map((n) => "  " + n).join("\n") + `\n  (${names.length} files)`);
  } catch { /* no tar: skip the listing */ }
  console.log(`\nWould then: set the version to ${version}, commit as ${run("git", ["config", "user.name"])} <${run("git", ["config", "user.email"])}>,`);
  console.log(`push main, and publish ${tag} with the zip. Nothing was changed.`);
  process.exit(0);
}

// ---- The release ----
step(`Setting the version to ${version}`);
const bumped = manifestText.replace(/("version"\s*:\s*")[^"]+(")/, (_, a, b) => a + version + b);
if (bumped === manifestText) die("could not find the version in manifest.json");
fs.writeFileSync(manifestPath, bumped);

step("Committing");
console.log(`  as ${run("git", ["config", "user.name"])} <${run("git", ["config", "user.email"])}>`);
run("git", ["add", "manifest.json"]);
run("git", ["commit", "-q", "-m", `Bump version to ${version}`]);
console.log("  " + run("git", ["log", "-1", "--format=%h %s | author %ae | committer %ce"]));

step("Pushing main");
run("git", ["push", "origin", "main"], { stdio: ["ignore", "inherit", "inherit"] });

step("Building the zip");
buildZip();
const inside = JSON.parse(run("git", ["show", "HEAD:manifest.json"])).version;
if (inside !== version) die(`the committed manifest says ${inside}, not ${version}`);
console.log(`  ${zipPath}  ${fs.statSync(zipPath).size} bytes`);

step("Publishing on GitHub");
try {
  run("gh", ["release", "create", tag, zipPath, "--target", "main", "--title", `Meet Recorder ${version}`, "--notes-file", notesFile],
    { stdio: ["ignore", "inherit", "inherit"] });
} catch (e) {
  console.error("\nrelease: gh could not finish. GitHub sometimes answers 500 and leaves a draft behind. Current state:");
  try { console.error(run("gh", ["release", "view", tag, "--json", "isDraft,assets,url"])); } catch { console.error("  no release found"); }
  console.error(`To finish by hand: gh release upload ${tag} "${zipPath}" && gh release edit ${tag} --draft=false --latest`);
  process.exit(1);
}

const rel = JSON.parse(run("gh", ["release", "view", tag, "--json", "isDraft,assets,url"]));
const asset = rel.assets.find((a) => a.name === path.basename(zipPath));
if (rel.isDraft || !asset || asset.state !== "uploaded") die(`the release is not complete: ${JSON.stringify(rel)}`);
console.log(`\nDone: ${rel.url}  (${asset.name}, ${asset.size} bytes)`);
