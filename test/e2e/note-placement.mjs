import { boot, check, summary, sleep } from "./lib.mjs";
const B = await boot({ profile: "profile-toast", headless: true, fakeMedia: false });
const meet = await B.open("https://meet.google.com/abc-defg-hij");
await sleep(3000);
const id = await B.bg(`chrome.tabs.query({url:"https://meet.google.com/*"}).then(t=>t[0].id)`);
const spots = { top: { right: 600, bottom: 99999 }, bottom: { right: 600, bottom: 0 }, left: { right: 99999, bottom: 300 }, right: { right: 0, bottom: 300 }, topleft: { right: 99999, bottom: 99999 }, middle: { right: 600, bottom: 300 } };
for (const [name, pos] of Object.entries(spots)) {
  await B.bg(`chrome.storage.local.set({pillPos:${JSON.stringify(pos)}})`);
  await meet.ev(`location.reload()`); for (let i=0;i<40;i++){ await sleep(300); if (await meet.ev(`!![...document.documentElement.children].find(e=>e.style.zIndex==="2147483647")`).catch(()=>false)) break; }
  for (const state of ["idle", "rec"]) {
    if (state === "rec") await B.bg(`tell(${id},"rec",0,"on")`);
    await B.bg(`toastTab(${id}, "Recording started. Tell everyone on the call.", "info")`);
    await sleep(500);
    const r = await meet.ev(`(()=>{const h=[...document.documentElement.children].find(e=>e.style.zIndex==="2147483647");const r=h.shadowRoot;const t=r.getElementById("toast").getBoundingClientRect(),p=r.getElementById("pill").getBoundingClientRect();return {t:[t.left,t.top,t.right,t.bottom].map(Math.round),p:[p.left,p.top,p.right,p.bottom].map(Math.round),W:innerWidth,H:innerHeight,overlap:!(t.right<=p.left||t.left>=p.right||t.bottom<=p.top||t.top>=p.bottom)}})()`);
    const inside = r.t[0] >= 0 && r.t[1] >= 0 && r.t[2] <= r.W && r.t[3] <= r.H;
    check(`${name}/${state}: note fully on screen, not over pill`, inside && !r.overlap, r);
  }
}
const f = summary(); B.close(); process.exit(f ? 1 : 0);
