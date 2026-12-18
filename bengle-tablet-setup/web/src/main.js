import { Pad, SAMSUNG, sleep } from "./aoa.js";
import { Tablet, findAdbDevice } from "./adb.js";
import { steps as clickSteps, connectAndAllow } from "./clickthrough.js";
import { Setup, fetchDecaid } from "./setup.js";
import { mtpInfo, judgeBeforeWizard, profileFor } from "./probe.js";

// Where this page reads Decaid's latest release files (GitHub's download server doesn't let web
// pages read them, so the site passes them through) and the Decent Help app.
const DECAID_BASE = "decaid/";
const HELP_APK = "decent-help.apk";

const $ = (id) => document.getElementById(id);
const dev = new URLSearchParams(location.search).has("dev");
const warnings = [];
const ui = {
  log(msg) {
    const t = new Date().toTimeString().slice(0, 8);
    $("log").textContent += `${t} ${msg}\n`; $("log").scrollTop = $("log").scrollHeight; console.log(msg);
  },
  say(title) { ui.log(`== ${title}`); $("status").textContent = title; },
  ok(msg) { ui.log(`   ✓ ${msg}`); },
  warn(msg) { ui.log(`   ! ${msg}`); warnings.push(msg); },
  replug() { banner("Unplug the tablet and plug it back in"); ui.log("!! the tablet refuses the USB keyboard: unplug it and plug it back in"); },
  replugDone() { banner(null); },
};
// Ask the person running the page; resolves with the chosen key.
function choose(question, options) {
  return new Promise((resolve) => {
    const box = $("choice"); box.hidden = false;
    box.innerHTML = `<p>${question}</p>` + options.map(([k, t], i) => `<button data-k="${k}" class="${i ? "secondary" : ""}">${t}</button>`).join("");
    box.querySelectorAll("button").forEach((b) => (b.onclick = () => { box.hidden = true; box.innerHTML = ""; ui.log(`   chose: ${b.textContent}`); resolve(b.dataset.k); }));
  });
}

// After a factory reset: wait for the tablet to leave USB, come back, and reach its first screen.
async function waitForReset(pad, serial) {
  pad.stopKeepAwake();
  const present = async () => (await navigator.usb.getDevices()).some((x) => x.serialNumber === serial);
  for (let i = 0; i < 60 && (await present()); i++) await sleep(2000);
  ui.log("   the tablet is erasing itself (a few minutes)");
  for (let i = 0; i < 300 && !(await present()); i++) await sleep(2000);
  ui.log("   back on USB: waiting for the first setup screen");
  await sleep(70000);
  await pad.connect({ onReplug: ui.replug }); banner(null);
  pad.startKeepAwake();
}

function banner(text) { $("banner").hidden = !text; $("banner").textContent = text || ""; }
window.__log = () => $("log").textContent;

if (!navigator.usb) { $("unsupported").hidden = false; $("start").disabled = true; }

// Wi-Fi details and options live in this browser only.
for (const id of ["ssid", "pass"]) { $(id).value = localStorage.getItem("wifi-" + id) || ""; $(id).onchange = () => localStorage.setItem("wifi-" + id, $(id).value); }
for (const id of ["osupdate", "forget"]) { const v = localStorage.getItem("opt-" + id); if (v !== null) $(id).checked = v === "1"; $(id).onchange = () => localStorage.setItem("opt-" + id, $(id).checked ? "1" : "0"); }

const SETUP_STEPS = new Setup(null, ui, {}).steps.map(([k, t]) => [k, t]);
if (dev) {
  $("fromrow").hidden = false; $("anywayrow").hidden = false;
  const names = [...clickSteps(null, ui).map(([k, t]) => [k, t]), ...SETUP_STEPS];
  $("from").innerHTML = names.map(([k, t]) => `<option value="${k}">${k}: ${t}</option>`).join("");
}

// Test runs on this computer: Decent's Wi-Fi from the test server's wifi.conf when none is typed in.
async function wifiDetails() {
  let ssid = $("ssid").value.trim(), pass = $("pass").value;
  if (!ssid && dev) {
    const r = await fetch("wifi.conf").catch(() => null);
    if (r?.ok) { const t = await r.text(); ssid = (t.match(/^WIFI_SSID=(.*)$/m) || [])[1]?.trim(); pass = (t.match(/^WIFI_PASS=(.*)$/m) || [])[1]; }
  }
  return { ssid, pass };
}

// A tablet this browser was allowed to use before only shows in getDevices() while it's plugged
// in, so once one has been picked, wait for it rather than open Chrome's picker again.
async function pickTablet() {
  const find = async () => (await navigator.usb.getDevices()).find((x) => x.vendorId === SAMSUNG);
  let d = await find();
  if (!d && localStorage.getItem("tabletPicked")) {
    banner("Plug the tablet in");
    const wait = new Promise((ok) => navigator.usb.addEventListener("connect", ok, { once: true }));
    const timeout = sleep(4000).then(() => null);
    while (!d) { await Promise.race([wait, timeout.then(() => sleep(2000))]); d = await find(); }
    banner(null);
  }
  if (!d) d = await navigator.usb.requestDevice({ filters: [{ vendorId: SAMSUNG }] });
  localStorage.setItem("tabletPicked", "1");
  ui.log(`tablet ${d.serialNumber} (${d.productName || "Samsung"})`);
  return d;
}

let running = false, openTablet = null;
$("start").onclick = async () => {
  if (running) return; running = true; $("start").disabled = true; warnings.length = 0; banner(null);
  const from = dev ? $("from").value : "welcome";
  let pad = null;
  try {
    const d = await pickTablet();               // first: Chrome only shows its list right after a click
    ui.say("Downloading Decaid and Decent Help");
    const [decaid, helpApk] = await Promise.all([
      fetchDecaid(DECAID_BASE, ui.log),
      fetch(HELP_APK).then((r) => { if (!r.ok) throw new Error("Decent Help app not found"); return r.arrayBuffer(); }).then((b) => new Uint8Array(b)),
    ]);
    pad = new Pad(ui.log);
    await pad.connect({ onReplug: ui.replug }); banner(null);
    pad.startKeepAwake();
    await pad.do(() => pad.wake()); await sleep(1000); await pad.do(() => pad.wake()); await sleep(2000);   // screen on

    let tablet = null, setupFrom = SETUP_STEPS.some(([k]) => k === from) ? from : "prepare";
    if (await findAdbDevice(d.serialNumber)) {
      ui.say("USB debugging is on: checking the tablet");
      tablet = openTablet = await connectAndAllow(pad, d.serialNumber, ui);
      const probe = new Setup(tablet, ui, {}), s = await probe.state();
      ui.log(`   ${s.model}, Android ${s.android}, build ${s.build}`);
      const profile = profileFor(s.model);
      if (!profile) throw new Error(`this is a ${s.model}: no setup is known for it`);
      if (!profile.android.includes(s.android) && !$("anyway").checked)
        throw new Error(`${s.model} on Android ${s.android}: this setup was tested on Android ${profile.android.join(", ")} only`);
      ui.ok(`known tablet: ${profile.name}`);
      if (s.setUp && from === "welcome") {
        const c = await choose("This tablet has already been set up.", [["erase", "Erase it and set it up again"], ["reapply", "Set it up again without erasing"], ["cancel", "Cancel"]]);
        if (c === "cancel") throw new Error("cancelled");
        if (c === "erase") {
          const why = probe.resetBlocker(s);
          if (why) throw new Error("can't erase it from here: " + why);
          ui.say("Factory reset");
          await probe.factoryReset(); await tablet.close(); tablet = null;
          await waitForReset(pad, d.serialNumber);
          setupFrom = "prepare";
        }
      }
    }
    if (!tablet) {
      ui.say("Identifying the tablet");
      const info = await mtpInfo(pad.dev);
      if (info) ui.log(`   ${info.model}, Samsung software ${info.firmware}`);
      const v = judgeBeforeWizard(info);
      if (!v.ok && !$("anyway").checked) throw new Error(v.reason);
      if (v.ok) ui.ok(`known tablet and software: ${v.profile.name}`);
      const clicks = clickSteps(pad, ui);
      let ci = clicks.findIndex(([k]) => k === from); if (ci < 0) ci = 0;
      for (const [, title, fn] of clicks.slice(ci)) { ui.say(title); await fn(); }
      ui.say("Connecting adb");
      tablet = openTablet = await connectAndAllow(pad, d.serialNumber, ui);
    }
    ui.ok("adb works: USB debugging is on and this browser is allowed");
    await pad.release(); pad = null;

    const setup = new Setup(tablet, ui, {
      decaid, helpApk, wifi: await wifiDetails(), skipOs: !$("osupdate").checked, forgetWifi: $("forget").checked,
    });
    try { await setup.run(setupFrom); } finally { openTablet = setup.t; }
    ui.say("Done");
    $("status").className = "done";
    $("status").textContent = warnings.length ? `Done, with ${warnings.length} thing(s) to check (marked ! below)` : "Done: unplug the tablet";
    ui.log("   Still to do by hand: pair the tablet with the Bengle in Decaid, then Decaid > Settings > Reset onboarding.");
    for (const w of warnings) ui.log(`   - ${w}`);
  } catch (e) {
    ui.log("! stopped: " + (e.message || e)); $("status").textContent = "Stopped: " + (e.message || e);
    console.error(e);
  } finally {
    if (pad) await pad.release();
    if (openTablet) { await openTablet.close(); openTablet = null; }
    running = false; $("start").disabled = false;
  }
};
window.__dev = { Tablet, Setup, mtpInfo, log: ui.log };
