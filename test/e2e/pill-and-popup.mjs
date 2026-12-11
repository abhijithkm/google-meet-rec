// Real Chrome, real extension: checks the four audit fixes.
import { boot, check, summary, sleep } from "./lib.mjs";

const B = await boot({ profile: "profile-fixes", headless: true });
const pillSize = (m) => m.ev(`(()=>{const h=[...document.documentElement.children].find(e=>e.style.zIndex==="2147483647");if(!h)return null;const r=h.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
const waitFor = async (fn, ms = 9000) => { for (let i = 0; i < ms / 250; i++) { const v = await fn(); if (v) return v; await sleep(250); } return null; };

try {
  // 4. No "tabs" permission, and everything still works without it.
  const perms = await B.bg("chrome.runtime.getManifest().permissions");
  check("manifest has no tabs permission", Array.isArray(perms) && !perms.includes("tabs"), perms);

  const meet = await B.open("https://meet.google.com/abc-defg-hij");
  await B.open("https://example.com/");
  await sleep(3000);
  const tabs = await B.bg("chrome.tabs.query({}).then(ts=>ts.map(t=>({url:t.url,title:t.title})))");
  const meetTab = tabs.find((t) => (t.url || "").startsWith("https://meet.google.com/"));
  // Without "tabs", a tab on another site comes back with no url and no title at all.
  const blind = tabs.filter((t) => t.url === undefined && t.title === undefined);
  check("Meet tab url and title still readable", !!(meetTab && meetTab.title), meetTab);
  check("another site's tab shows no url (popup then shows 'Open a Google Meet call')", blind.length >= 1 && !tabs.some((t) => (t.url || "").includes("example.com")), tabs);

  // 1. The pill keeps to a dot while recording, opens on hover and on keyboard focus.
  const first = await waitFor(() => pillSize(meet));
  check("pill present on a Meet call", !!first, first);
  check("idle pill is a small dot", first && first.w < 50, first);

  await sleep(1500);   // let the pill's own startup status check finish, or it can reset the state we send next
  await B.bg(`(async()=>{const [t]=await chrome.tabs.query({url:"https://meet.google.com/*"});tell(t.id,"rec",0)})()`);
  await sleep(400);
  const rec = await pillSize(meet);
  check("recording pill collapsed to a dot", rec && rec.w < 40 && rec.h < 40, rec);
  await B.shot(meet.s, "pill-recording-collapsed");

  await B.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rec.x, y: rec.y }, meet.s);
  await sleep(300);
  const hov = await pillSize(meet);
  check("hover opens the recording pill", hov && hov.w > 120, hov);
  await B.shot(meet.s, "pill-recording-open");

  await B.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 }, meet.s);
  await sleep(300);
  const away = await pillSize(meet);
  check("moving away collapses it again", away && away.w < 40, away);

  await meet.ev(`(()=>{const h=[...document.documentElement.children].find(e=>e.style.zIndex==="2147483647");h.shadowRoot.getElementById("main").focus()})()`);
  await sleep(300);
  const foc = await pillSize(meet);
  check("keyboard focus opens it (buttons still focusable)", foc && foc.w > 120, foc);
  await meet.ev(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`);

  await B.bg(`(async()=>{const [t]=await chrome.tabs.query({url:"https://meet.google.com/*"});tell(t.id,"paused",5000)})()`);
  await B.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 }, meet.s);
  await sleep(500);
  const pz = await pillSize(meet);
  check("paused pill is a dot too", pz && pz.w < 40, pz);
  await B.shot(meet.s, "pill-paused-collapsed");

  await B.bg(`(async()=>{const [t]=await chrome.tabs.query({url:"https://meet.google.com/*"});tell(t.id,"off",0)})()`);
  await sleep(400);
  const off = await pillSize(meet);
  check("stopped pill is a dot (idle)", off && off.w < 50, off);

  // 3 and 2. Folder saves as you type; silence warning waits 30 s.
  const popup = await B.open(`chrome-extension://${B.id}/popup.html`);
  await sleep(1200);
  await popup.ev(`document.querySelector("#gear").click()`);
  const typed = await popup.ev(`(async()=>{const i=document.querySelector("#subfolder");i.focus();i.value="My Calls ";i.dispatchEvent(new Event("input",{bubbles:true}));
    const s=(await chrome.storage.local.get("subfolder")).subfolder;return {stored:s,field:i.value,hint:document.querySelector("#folderHint").textContent}})()`);
  check("folder saved on input, no blur needed", typed.stored === "My Calls", typed);
  check("field left alone while typing (trailing space kept)", typed.field === "My Calls ", typed.field);
  check("hint follows what you type", /My Calls/.test(typed.hint), typed.hint);
  await popup.ev(`document.querySelector("#subfolder").value="MeetRecordings";document.querySelector("#subfolder").dispatchEvent(new Event("input",{bubbles:true}))`);
  await popup.ev(`document.querySelector("#back").click()`);

  const fake = (ms) => `chrome.runtime.sendMessage = async () => ({recording:true,paused:false,elapsedMs:5000,bytes:1000,levels:{call:0.01,mic:0.2},history:{call:[1,1,1],mic:[1,1,1]},silentMs:${ms},meta:{title:"x"},recent:[],lastSave:null}); 1`;
  await popup.ev(fake(20000));
  await sleep(1500);
  const quiet = await popup.ev(`document.querySelector("#silent").hidden`);
  check("20 s of silence: no warning", quiet === true, quiet);
  await popup.ev(fake(35000));
  await sleep(1500);
  const warn = await popup.ev(`({hidden:document.querySelector("#silent").hidden,text:document.querySelector("#silent").textContent})`);
  check("35 s of silence: calm warning", warn.hidden === false && /30 s/.test(warn.text) && /normal if everyone is quiet/.test(warn.text), warn);
} catch (e) {
  console.log("HARNESS ERROR", e.stack || e.message);
  check("harness", false, e.message);
} finally {
  const f = summary();
  B.close();
  process.exit(f ? 1 : 0);
}
