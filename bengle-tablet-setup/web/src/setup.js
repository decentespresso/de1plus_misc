// The adb part of the setup: a port of setup-bengle-tablet.sh, samsung-update.py,
// chrome-firstrun.py and tidy-home.py (see bengle-tablet-setup-knowledge.md for the why of each).
import { sleep } from "./aoa.js";
import { Tablet } from "./adb.js";
import { dump, all, attr, bounds, centre, label, appName, screen, tap, tapText, tapMenu, longPress } from "./ui.js";

const DEVICE_NAME = "Decent Tablet";
const SCREEN_TIMEOUT_MS = 600000;          // 10 min, on battery
const LAUNCHER = "com.sec.android.app.launcher";
const KEEP = ["Decaid", "Decent Help"];
const POSITIONS = { "Decaid": [330, 302], "Decent Help": [330, 882] };   // left of the machine in the wallpaper
const TILES = ["decentespresso.com", "decentespresso.com/support", "decentespresso.com/help", "decentespresso.com/contact"];

// Removed for the user only (pm uninstall --user 0): reversible, a factory reset brings them back.
// Kept: Play Store, Chrome, Camera, My Files, Settings, Google Play services, keyboard, launcher.
export const BLOAT = [
  // installers that keep adding apps in the first minutes online: first
  "com.samsung.android.app.omcagent", "com.rsupport.rs.activity.rsupport.aas2",
  // no use on a Wi-Fi tablet that only runs Decaid
  "com.samsung.android.dialer", "com.samsung.android.app.contacts", "com.samsung.android.messaging",
  "com.sec.android.gallery3d", "com.sec.android.app.samsungapps",
  // partner apps
  "com.netflix.mediaclient", "com.netflix.partner.activation", "com.spotify.music",
  "com.microsoft.office.outlook", "com.microsoft.office.officehubrow", "com.microsoft.skydrive", "com.microsoft.appmanager",
  "com.facebook.katana", "com.facebook.appmanager", "com.facebook.services", "com.facebook.system", "com.linkedin.android",
  // Google apps
  "com.google.android.apps.messaging", "com.google.android.gm", "com.google.android.youtube",
  "com.google.android.apps.youtube.music", "com.google.android.videos", "com.google.android.apps.photos",
  "com.google.android.apps.docs", "com.google.android.apps.maps", "com.google.android.apps.tachyon",
  "com.google.android.apps.googleassistant", "com.google.android.apps.subscriptions.red",
  "com.google.android.keep", "com.google.android.calendar", "com.google.android.apps.magazines",
  // Samsung extras
  "com.sec.android.app.sbrowser", "com.samsung.android.app.spage", "com.samsung.android.game.gamehome",
  "com.samsung.android.game.gametools", "com.samsung.sree", "com.samsung.android.voc", "com.samsung.android.app.notes",
  "com.sec.android.app.voicenote", "com.sec.android.app.kidshome", "com.samsung.android.kidsinstaller",
  "com.samsung.android.calendar", "com.samsung.android.app.reminder", "com.sec.android.app.shealth",
  "com.samsung.android.tvplus", "com.samsung.android.oneconnect", "com.samsung.android.app.tips",
  "com.samsung.android.arzone", "com.samsung.android.galaxy", "com.sec.android.easyMover",
  "com.samsung.android.smartswitchassistant", "com.samsung.android.app.watchmanagerstub",
  "com.samsung.android.bixby.agent", "com.samsung.android.bixby.wakeup", "com.samsung.android.visionintelligence",
  "com.samsung.android.app.routines", "com.samsung.android.mobileservice",
  "com.samsung.android.homemode",   // Daily Board
  "com.sec.android.app.clockpackage", "com.sec.android.app.popupcalculator", "com.samsung.android.app.parentalcare",
  "com.samsung.android.stickercenter", "com.samsung.android.game.gos", "com.samsung.android.galaxycontinuity",
  "com.google.android.googlequicksearchbox", "com.sec.android.daemonapp",   // Google app, Weather widget
];

// Quote a value for the tablet's shell.
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
// "decent*" -> /^decent.*$/
const globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");

export async function sha256hex(bytes) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The latest Decaid, checksum-verified. base: where decaid-android-latest.apk and
// decaid-latest-SHA256SUMS.txt can be read by this page.
export async function fetchDecaid(base, log) {
  const sums = await (await fetch(base + "decaid-latest-SHA256SUMS.txt", { cache: "no-store" })).text();
  const want = (sums.match(/^([0-9a-f]{64})\s+\*?decaid-android-latest\.apk$/m) || [])[1];
  if (!want) throw new Error("no checksum for decaid-android-latest.apk in the release");
  log("downloading the latest Decaid");
  const apk = new Uint8Array(await (await fetch(base + "decaid-android-latest.apk", { cache: "no-store" })).arrayBuffer());
  if ((await sha256hex(apk)) !== want) throw new Error("Decaid checksum mismatch");
  log(`Decaid ready (${(apk.length / 1048576).toFixed(1)} MB, checksum ok)`);
  return apk;
}

export class Setup {
  // t: Tablet; ui: {log, ok, warn, say}; opts: {decaid: bytes, helpApk: bytes, wifi: {ssid, pass},
  // skipOs, forgetWifi}
  constructor(t, ui, opts) { this.t = t; this.ui = ui; this.o = opts; }

  get steps() {
    return [
      ["prepare", "Prepare", this.prepare], ["wifi", "0. Wi-Fi", this.wifi],
      ["osupdate", "1. Samsung OS update", this.osUpdate], ["bloat", "2. Removing bloatware", this.removeBloat],
      ["decaid", "3. Decaid", this.installDecaid], ["help", "4. Help icon and wallpaper", this.helpAndWallpaper],
      ["settings", "5. Settings", this.settings], ["settle", "5b. Waiting for background app installs", this.settle],
      ["chrome", "5c. Chrome ready to use", this.chrome], ["home", "6. Home screen: only Decaid and Decent Help", this.home],
      ["finish", "7. Wi-Fi, reboot, final check", this.finish],
    ];
  }

  async run(from = "prepare") {
    const steps = this.steps; let i = steps.findIndex((s) => s[0] === from); if (i < 0) i = 0;
    for (const [, title, fn] of steps.slice(i)) { this.ui.say(title); await fn.call(this); }
  }

  sh(c) { return this.t.sh(c); }
  run_(c) { return this.t.run(c); }
  async put(ns, key, val) { await this.run_(`settings put ${ns} ${key} ${q(val)}`); }
  async get(ns, key) { try { return (await this.sh(`settings get ${ns} ${key}`)).trim(); } catch { return ""; } }
  async check(ns, key, val, what) {
    (await this.get(ns, key)) === String(val) ? this.ui.ok(what) : this.ui.warn(`not set: ${what} (${ns} ${key} should be ${val})`);
  }
  async packages() { return new Set((await this.sh("pm list packages")).split("\n").map((l) => l.replace("package:", "").trim()).filter(Boolean)); }

  // After a reboot: wait for adb (same tablet) and for Android to finish booting.
  async reconnect(waitMs = 30000) {
    await this.t.close(); await sleep(waitMs);
    this.t = await Tablet.connect(this.t.serial, this.ui.log, { timeoutMs: 30 * 60000 });
    while ((await this.sh("getprop sys.boot_completed").catch(() => "")).trim() !== "1") await sleep(3000);
  }

  // ---- what state is the tablet in? ------------------------------------------------------------
  async state() {
    const accounts = [...(await this.sh("dumpsys account").catch(() => "")).matchAll(/Account \{name=[^,]*, type=([^}]+)\}/g)].map((m) => m[1]);
    return {
      model: (await this.sh("getprop ro.product.model")).trim(),
      android: (await this.sh("getprop ro.build.version.release")).trim(),
      build: (await this.sh("getprop ro.build.display.id")).trim(),
      setUp: (await this.get("secure", "user_setup_complete")) === "1",
      noPin: /verified successfully/i.test(await this.sh("locksettings verify 2>&1").catch(() => "")),
      samsungAccount: accounts.includes("com.osp.app.signin"),
      googleAccount: accounts.includes("com.google"),
    };
  }

  // Why a factory reset from here would stop at a password prompt, or "" if nothing is in the way.
  resetBlocker(s) {
    if (s.samsungAccount) return "a Samsung account is signed in: remove it first (Settings > Accounts and backup > Manage accounts)";
    if (!s.noPin) return "a screen lock PIN, password or pattern is set: remove it first (Settings > Lock screen > Screen lock type > None)";
    return "";
  }

  // Samsung's Reset page (Settings$ResetDashboardFragmentActivity: FactoryResetActivity itself needs
  // the MASTER_CLEAR permission). Its right-hand column has a "Factory data reset" shortcut (scroll
  // the column to reach it); that page has a Reset button, then "Delete all". All found by text.
  // The tablet then erases itself and restarts on the first setup screen (adb is gone).
  async factoryReset() {
    await this.run_("input keyevent WAKEUP"); await this.run_("am force-stop com.android.settings");
    await this.run_("am start -n 'com.android.settings/.Settings$ResetDashboardFragmentActivity'"); await sleep(4000);
    let onResetPage = false;
    for (let i = 0; i < 15; i++) {
      const nodes = await screen(this.t);
      if (nodes.some((n) => /password|PIN|pattern/i.test(n.text) && /enter|confirm|verify/i.test(n.text)))
        throw new Error("the tablet asks for a password or PIN before resetting: remove the screen lock or account first");
      if (await tapText(this.t, nodes, "Delete all")) { this.ui.ok("factory reset started: the tablet erases itself and restarts"); return; }
      if (onResetPage) {
        const btn = nodes.find((n) => n.text === "Reset" && n.y > 200);
        if (btn) { await tap(this.t, btn.x, btn.y); await sleep(2500); }
        else await sleep(1500);
        continue;
      }
      const fdr = nodes.find((n) => n.text === "Factory data reset" && n.y > 200);
      if (fdr) { await tap(this.t, fdr.x, fdr.y); onResetPage = true; await sleep(3000); continue; }
      await this.run_("input swipe 1437 1000 1437 300 400"); await sleep(1500);   // scroll the shortcuts column
    }
    throw new Error("couldn't get through Settings > Factory data reset");
  }

  // ---- prepare ---------------------------------------------------------------------------------
  async prepare() {
    const model = await this.sh("getprop ro.product.model");
    this.ui.log(`Tablet ${this.t.serial}: ${model}, Android ${await this.sh("getprop ro.build.version.release")}, build ${await this.sh("getprop ro.build.display.id")}`);
    if (!model.startsWith("SM-X21")) this.ui.warn(`written for the Galaxy Tab A9+ (SM-X210/X216); this is a ${model}`);
    await this.run_("svc power stayon usb");
    // A tablet set up offline has a stale clock; joining Wi-Fi corrects it, which would make this
    // page's adb key look weeks unused and expire at the next reboot. 0 = never expire.
    await this.put("global", "adb_allowed_connection_time", 0);
  }

  async wifiUp() { return /Wifi is connected to/.test(await this.sh("cmd wifi status").catch(() => "")); }

  // ---- 0. Wi-Fi --------------------------------------------------------------------------------
  async wifi() {
    const { ssid, pass } = this.o.wifi || {};
    if (!ssid || !pass) {
      if (!(await this.wifiUp())) this.ui.warn("no Wi-Fi details: the OS update and Chrome's Decent tiles are skipped");
      return;
    }
    this.ui.log(`joining ${ssid}`);   // the password is never shown
    await this.run_("svc wifi enable"); await sleep(3000);
    const re = globRe(ssid);
    let cands = [];
    for (let i = 0; i < 3 && !cands.length; i++) {
      await this.run_("cmd wifi start-scan"); await sleep(4000);
      const best = new Map();
      for (const line of (await this.sh("cmd wifi list-scan-results").catch(() => "")).split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (f.length < 6) continue;
        const rssi = parseInt(f[2]), name = f.slice(4, -1).join(" "), flags = f[f.length - 1];
        if (re.test(name) && (!best.has(name) || rssi > best.get(name).rssi)) best.set(name, { rssi, flags });
      }
      cands = [...best].sort((a, b) => b[1].rssi - a[1].rssi).map(([name, v]) => ({ name, flags: v.flags }));
    }
    if (!cands.length) cands = [{ name: ssid, flags: "[WPA2-PSK]" }];   // hidden, or an exact name
    for (const c of cands) {
      const sec = /PSK/.test(c.flags) ? "wpa2" : /SAE/.test(c.flags) ? "wpa3" : "wpa2";
      this.ui.log(`   trying ${c.name} (${sec})`);
      await this.run_(`cmd wifi connect-network ${q(c.name)} ${sec} ${q(pass)}`);
      for (let i = 0; i < 15 && !(await this.wifiUp()); i++) await sleep(2000);
      if (await this.wifiUp()) { this.ui.ok(`Wi-Fi connected to ${c.name}`); return; }
      await this.forgetWifi();
    }
    this.ui.warn(`Wi-Fi didn't connect to any ${ssid} network (check the password)`);
  }

  async forgetWifi() {
    const ids = new Set((await this.sh("cmd wifi list-networks").catch(() => "")).split("\n").slice(1).map((l) => l.trim().split(/\s+/)[0]).filter((x) => /^\d+$/.test(x)));
    for (const id of ids) await this.run_(`cmd wifi forget-network ${id}`);
  }

  // ---- 1. Samsung OS update (port of samsung-update.py) -----------------------------------------
  async osUpdate() {
    if (this.o.skipOs) { this.ui.log("   skipped"); return; }
    if (!(await this.wifiUp())) { this.ui.warn("no Wi-Fi: OS update skipped"); return; }
    const OPEN = "com.android.settings/.Settings$SoftwareUpdateSettingLaunchActivity";
    const build = async () => (await this.sh("getprop ro.build.display.id")).trim();
    const openPage = async () => {
      await this.run_("input keyevent WAKEUP"); await this.run_("wm dismiss-keyguard");
      await this.run_(`am start -n '${OPEN}'`); await sleep(3000);
      for (let i = 0; i < 5; i++) { if (await tapText(this.t, await screen(this.t), "Download and install")) return true; await sleep(2000); }
      return false;
    };
    const start = Date.now(); let installs = 0, last = "", lastCheck = Date.now();
    this.ui.log(`   build ${await build()}`);
    if (!(await openPage())) { this.ui.warn("couldn't find 'Download and install' in Settings > Software update"); return; }
    let texts = "";
    while (Date.now() - start < 90 * 60000) {
      await sleep(5000);
      const nodes = await screen(this.t); texts = nodes.map((n) => n.text).join(" | ");
      if (/software is up to date/i.test(texts)) { this.ui.ok(`software is up to date (build ${await build()}, ${installs} update(s) installed)`); await this.run_("input keyevent HOME"); return; }
      if (await tapText(this.t, nodes, "Install now")) {
        const before = await build(); installs++;
        this.ui.log(`   installing update ${installs}: the tablet restarts, this takes several minutes`);
        await this.reconnect(60000); await sleep(20000);
        await this.run_("svc power stayon usb");
        this.ui.log(`   rebooted: ${before} -> ${await build()}`);
        if (!(await openPage())) { this.ui.warn("couldn't reopen Software update after the reboot"); return; }
        continue;
      }
      if (nodes.some((n) => n.text === "Download and install") && Date.now() - lastCheck > 30000) {
        await tapText(this.t, nodes, "Download and install"); lastCheck = Date.now(); this.ui.log("   checking for more updates"); continue;
      }
      for (const l of ["Download", "Resume", "Retry", "OK"]) if (await tapText(this.t, nodes, l)) { this.ui.log(`   tapped ${l}`); break; }
      const m = texts.match(/(\d+)%/);
      const state = m ? `downloading ${m[1]}%` : (texts.includes("Checking") ? "checking" : "");
      if (state && state !== last) { this.ui.log(`   ${state}`); last = state; }
    }
    this.ui.warn("OS update didn't finish in 90 min: Settings > Software update > Download and install");
  }

  // ---- 2. bloatware --------------------------------------------------------------------------
  async removeBloat() {
    const have = await this.packages(); let n = 0;
    for (const p of BLOAT) {
      if (!have.has(p)) continue;
      if (/Success/.test(await this.sh(`pm uninstall -k --user 0 ${p}`).catch(() => ""))) { n++; this.ui.log(`   - ${p}`); }
    }
    this.ui.ok(`${n} apps removed`);
  }

  // ---- 3. Decaid -----------------------------------------------------------------------------
  async installDecaid() {
    this.ui.log("   " + await this.t.install(this.o.decaid, "decaid.apk", "-r -g"));
    const pkgs = await this.packages();
    this.decaidPkg = pkgs.has("net.tadel.reaprime") ? "net.tadel.reaprime" : [...pkgs].find((p) => /decaid/i.test(p)) || "net.tadel.reaprime";
    const ver = ((await this.sh(`dumpsys package ${this.decaidPkg}`)).match(/versionName=(\S+)/) || [])[1];
    this.ui.ok(`${this.decaidPkg} ${ver || ""}`);
    // "Display over other apps": needed before an app may open itself at boot (decaid#1411).
    if ((await this.sh(`dumpsys package ${this.decaidPkg}`)).includes("android.permission.SYSTEM_ALERT_WINDOW")) {
      await this.run_(`appops set ${this.decaidPkg} SYSTEM_ALERT_WINDOW allow`);
      /allow/.test(await this.sh(`appops get ${this.decaidPkg} SYSTEM_ALERT_WINDOW`)) ? this.ui.ok("Decaid may open itself at boot") : this.ui.warn("couldn't allow Decaid to display over other apps");
    }
  }

  // ---- 4. Help app + wallpaper ---------------------------------------------------------------
  async helpAndWallpaper() {
    this.ui.log("   " + await this.t.install(this.o.helpApk, "decent-help.apk"));
    await this.run_("logcat -c");
    await this.run_("am start -W -n com.decentespresso.help/.SetWallpaperActivity --ez lock true");
    await sleep(2000);
    /wallpaper set/.test(await this.sh("logcat -d -s DecentHelp:I")) ? this.ui.ok("wallpaper set (home and lock screen)") : this.ui.warn("wallpaper not set");
  }

  // ---- 5. Settings ---------------------------------------------------------------------------
  async settings() {
    await this.run_("cmd role add-role-holder android.app.role.BROWSER com.android.chrome");
    (await this.sh("cmd role get-role-holders android.app.role.BROWSER").catch(() => "")).trim() === "com.android.chrome" ? this.ui.ok("Chrome is the default browser") : this.ui.warn("set Chrome as default browser by hand");
    (await this.packages()).has("com.samsung.android.homemode") ? this.ui.warn("Daily Board still installed") : this.ui.ok("Daily Board off");
    await this.put("system", "screen_off_timeout", SCREEN_TIMEOUT_MS);
    await this.check("system", "screen_off_timeout", SCREEN_TIMEOUT_MS, `screen turns off after ${SCREEN_TIMEOUT_MS / 60000} min idle (on battery)`);
    await this.put("global", "stay_on_while_plugged_in", 3); await this.check("global", "stay_on_while_plugged_in", 3, "screen stays on while charging");
    await this.run_("locksettings set-disabled true");
    (await this.sh("locksettings get-disabled").catch(() => "")).trim() === "true" ? this.ui.ok("no lock screen") : this.ui.warn("lock screen still on");
    // Side button long press: power-off menu instead of Gemini (the values Settings writes).
    await this.put("global", "function_key_config_longpress_type", 1);
    await this.put("global", "function_key_config_longpress_selected_item", "long_press_power_off");
    await this.put("global", "function_key_config_longpress_value", "globalAction/globalAction");
    await this.put("global", "function_key_config_longpress_intent", '{"intentUri":"intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;component=globalAction/globalAction;end","type":0}');
    await this.put("global", "power_button_long_press", 1);
    await this.check("global", "power_button_long_press", 1, "side button long press opens the power-off menu");
    await this.put("system", "screen_brightness_mode", 0); await this.put("system", "screen_brightness", 255);
    await this.check("system", "screen_brightness", 255, "brightness 100%, adaptive brightness off");
    await this.run_("cmd media_session volume --stream 3 --set 0"); await this.run_("cmd media_session volume --stream 1 --set 0"); this.ui.ok("media and system volume 0");
    await this.put("global", "taskbar_recent_apps_enabled", 0); await this.check("global", "taskbar_recent_apps_enabled", 0, "no recent apps in the dock");
    await this.put("global", "device_name", DEVICE_NAME); await this.put("system", "device_name", DEVICE_NAME); await this.put("secure", "bluetooth_name", DEVICE_NAME);
    await this.run_("svc bluetooth disable"); await sleep(2000); await this.run_("svc bluetooth enable"); await sleep(4000);
    const bt = ((await this.sh("dumpsys bluetooth_manager").catch(() => "")).match(/^\s*name:\s*(.*)$/m) || [])[1]?.trim();
    bt === DEVICE_NAME ? this.ui.ok(`named "${DEVICE_NAME}", Bluetooth on`) : this.ui.warn(`Bluetooth name is "${bt}", not "${DEVICE_NAME}"`);
    await this.run_(`am force-stop ${LAUNCHER}`);
  }

  // ---- 5b. wait for Play/Samsung background installs, then remove again ------------------------
  async settle() {
    let last = [...(await this.packages())].sort().join(), still = 0;
    for (let i = 0; i < 90 && still < 180; i++) {
      await sleep(10000);
      const now = [...(await this.packages())].sort().join();
      if (now === last) still += 10; else { still = 0; last = now; this.ui.log("   (new apps arrived, waiting)"); }
    }
    await this.removeBloat();
  }

  // ---- 5c. Chrome first run (port of chrome-firstrun.py) ---------------------------------------
  async chrome() {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await this.chromeFirstRun()) return;
      this.ui.log("   (Chrome's first-run screens are slow: restarting Chrome)");
      await this.run_("am force-stop com.android.chrome"); await sleep(2000);
    }
    this.ui.warn("Chrome's first-run screens didn't finish: open Chrome once, choose 'Use without an account'");
    await this.run_("input keyevent HOME");
  }

  async chromeFirstRun() {
    const ANSWERS = ["Use without an account", "No thanks", "No, thanks", "Got it", "Google", "Set as default", "Continue", "More"];
    const DONE = ["Customize and control Google Chrome", "Signed out. Opens options to sign in."];
    await this.run_("monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1"); await sleep(5000);
    for (let i = 0; i < 30; i++) {
      const nodes = await screen(this.t);
      if (nodes.some((n) => n.text === "Open in Incognito tab")) { await this.run_("input keyevent BACK"); await sleep(1000); continue; }
      if (nodes.some((n) => DONE.includes(n.desc))) {
        this.ui.ok("Chrome set up (no account, notifications off)");
        await this.chromeTiles(); await this.chromeNewTab();
        await this.run_("input keyevent HOME");
        return true;
      }
      for (const a of ANSWERS) if (await tapText(this.t, nodes, a)) { this.ui.log(`   Chrome: ${a}`); break; }
      await sleep(3000);
    }
    return false;
  }

  async tapId(rid) {
    const n = all(await dump(this.t)).find((x) => attr(x, "resource-id") === `com.android.chrome:id/${rid}`);
    if (n) await tap(this.t, ...centre(n));
    return !!n;
  }

  async declinePrompts() {
    for (let i = 0; i < 6; i++) {
      const n = await screen(this.t);
      if (await tapText(this.t, n, "More")) { await sleep(1000); continue; }
      if ((await tapText(this.t, n, "No thanks")) || (await tapText(this.t, n, "Got it"))) { this.ui.log("   Chrome: declined a prompt"); await sleep(1500); continue; }
      break;
    }
  }

  // New-tab tiles come from Chrome's most-visited history: type each address a decreasing number
  // of times so they come out in TILES order.
  async chromeTiles() {
    if (!/1 received/.test(await this.sh("ping -c1 -W3 decentespresso.com").catch(() => ""))) { this.ui.log("   ! no internet: skipped the Decent tiles in Chrome"); return; }
    for (let rank = 0; rank < TILES.length; rank++) {
      for (let k = 0; k < TILES.length - rank; k++) {
        if (!(await this.tapId("url_bar"))) await this.tapId("search_box_text");
        await sleep(1000);
        await this.run_(`input text ${TILES[rank]}`); await this.run_("input keyevent ENTER"); await sleep(5000);
        await this.declinePrompts();
      }
    }
    for (let i = 0; i < 30; i++) { await this.run_("input keycombination 113 51"); await sleep(400); }   // Ctrl+W every tab
    await this.run_("am force-stop com.android.chrome");
    await this.run_("monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1"); await sleep(5000);
    await this.declinePrompts();
  }

  async chromeNewTab() {
    await this.run_("input keycombination 113 48"); await sleep(6000);   // Ctrl+T
    for (let i = 0; i < 4; i++) { if (!(await tapText(this.t, await screen(this.t), "No thanks"))) break; this.ui.log("   Chrome: No thanks"); await sleep(1500); }
    let removed = 0;   // default shortcut tiles ("Name: host"), except decentespresso.com
    for (let i = 0; i < 16; i++) {
      const tile = (await screen(this.t)).find((n) => /^[^:]+: \S+\.\S+$/.test(n.desc) && !n.desc.endsWith(": decentespresso.com"));
      if (!tile) break;
      await this.run_(`input swipe ${tile.x} ${tile.y} ${tile.x + 1} ${tile.y + 1} 1000`); await sleep(1300);
      if (await tapText(this.t, await screen(this.t), "Remove")) { removed++; await sleep(1500); }
      else { await this.run_("input keyevent BACK"); await sleep(1000); break; }
    }
    this.ui.ok(`removed ${removed} default shortcut tiles from Chrome's new-tab page`);
    await this.declinePrompts();
    await tap(this.t, 1866, 1074); await sleep(2000);                    // pencil: customize
    if (await tapText(this.t, await screen(this.t), "Discover feed")) {
      await sleep(1500);
      const sw = all(await dump(this.t)).find((n) => attr(n, "class") === "android.widget.Switch");
      if (sw && attr(sw, "checked") === "true") { await tap(this.t, ...centre(sw)); await sleep(1000); }
      this.ui.ok("Discover feed off");
      await this.run_("input keyevent BACK"); await sleep(800);
    }
    await this.run_("input keyevent BACK"); await sleep(1000);
    const tiles = (await screen(this.t)).filter((n) => n.desc.endsWith(": decentespresso.com")).map((n) => n.desc.split(":")[0].slice(0, 30));
    this.ui.ok(`Chrome tiles: ${tiles.join(", ") || "none"}`);
  }

  // ---- 6. Home screen (port of tidy-home.py) ---------------------------------------------------
  async goHome() { await this.run_("input keyevent HOME"); await sleep(600); await this.run_("input keyevent HOME"); await sleep(1200); }

  homeItems(doc) {
    return all(doc).filter((n) => {
      if (attr(n, "package") !== LAUNCHER || attr(n, "long-clickable") !== "true") return false;
      const rid = attr(n, "resource-id");
      const isIcon = rid.endsWith("/icon") || rid.endsWith("/folder_icon_view");
      const isWidget = [...n.getElementsByTagName("node")].some((c) => attr(c, "class").endsWith("AppWidgetHostView"));
      return isIcon || isWidget;
    });
  }

  pageCount(doc) {
    for (const n of all(doc)) { const m = attr(n, "content-desc").match(/Page \d+ of (\d+)/); if (m) return +m[1]; }
    return 1;
  }

  async clearPage() {
    const stuck = new Set();
    for (let i = 0; i < 40; i++) {
      const todo = this.homeItems(await dump(this.t)).filter((n) => !stuck.has(label(n)));
      if (!todo.length) return stuck;
      const n = todo[0], name = label(n) || "widget";
      let removed = false;
      for (let a = 0; a < 2 && !removed; a++) {
        await longPress(this.t, ...centre(n), 1200 + 600 * a);
        if (await tapMenu(this.t, await dump(this.t), "Remove", "Remove from Home")) removed = true;
        else { await this.run_("input keyevent BACK"); await sleep(800); }
      }
      if (removed) this.ui.log(`   - removed ${name}`); else { this.ui.log(`   ! no Remove option for ${name}`); stuck.add(label(n)); }
    }
    return stuck;
  }

  async clearAllPages() {
    for (let i = 0; i < 8; i++) {
      await this.goHome(); await this.clearPage();
      if (this.pageCount(await dump(this.t)) <= 1) break;
      await this.run_("input swipe 1700 500 200 500 250"); await sleep(1200);
      await this.clearPage();
    }
  }

  async openAppList() {
    for (let i = 0; i < 3; i++) {
      await this.goHome();
      await this.run_("input swipe 960 1000 960 250 300"); await sleep(2000);
      const doc = await dump(this.t);
      if (all(doc).some((n) => appName(n) === "Settings")) return doc;
    }
    return null;
  }

  async motion(kind, x, y) { await this.run_(`input motionevent ${kind} ${Math.round(x)} ${Math.round(y)}`); }

  async dragFromAppList(name, x, y) {
    const doc = await this.openAppList();
    const node = all(doc).find((n) => appName(n) === name && attr(n, "package") === LAUNCHER);
    if (!node) { this.ui.log(`   ! ${name} not found in the app list`); await this.goHome(); return; }
    const [x1, y1] = centre(node);
    await this.motion("DOWN", x1, y1); await sleep(1400);           // hold: the app list gives way to the home screen
    await this.motion("MOVE", x1 + 40, y1 + 40); await sleep(1200);
    for (let i = 1; i <= 10; i++) { await this.motion("MOVE", x1 + 40 + (x - x1 - 40) * i / 10, y1 + 40 + (y - y1 - 40) * i / 10); await sleep(60); }
    await sleep(1000); await this.motion("UP", x, y); await sleep(1800);
    await this.goHome(); await sleep(1500);
    this.ui.log(`   + ${name} dragged to the home screen`);
  }

  byId(doc, rid) { return all(doc).find((n) => attr(n, "resource-id").endsWith("/" + rid)); }

  async editMode() { await this.goHome(); await longPress(this.t, 250, 1000, 1300); return dump(this.t); }

  async tidyPages() {
    let doc = await this.editMode();
    for (let i = 0; i < 4; i++) {          // media page (Google Discover) off
      const sw = this.byId(doc, "minus_one_switch");
      if (!sw || attr(sw, "checked") !== "true") break;
      const [x1, y1, x2, y2] = bounds(sw);
      if (!(x1 < 960 && 960 < x2)) await tap(this.t, ...centre(sw)); else await tap(this.t, x2 - 28, (y1 + y2) >> 1);
      await sleep(1400); doc = await dump(this.t);
    }
    const sw = this.byId(doc, "minus_one_switch");
    sw && attr(sw, "checked") === "true" ? this.ui.log("   ! media page (Google Discover) still on") : this.ui.log("   - media page (Google Discover) off");
    for (let i = 0; i < 6; i++) {          // delete empty pages
      await this.goHome();
      if (this.pageCount(await dump(this.t)) <= 1) break;
      await this.editMode();
      await this.run_("input swipe 1700 500 300 500 300"); await sleep(1500);
      doc = await dump(this.t);
      const trash = all(doc).find((n) => { if (!attr(n, "resource-id").endsWith("/delete_page_layout")) return false; const [a, , b] = bounds(n); return a < 960 && 960 < b; });
      const hasApps = all(doc).some((n) => {
        if (attr(n, "package") !== LAUNCHER || !attr(n, "text").trim()) return false;
        const rid = attr(n, "resource-id"); if (!(rid.endsWith("/icon") || rid.endsWith("/folder_icon_view"))) return false;
        const [a, , b] = bounds(n); return (a < 960 && 960 < b) || (500 < (a + b) / 2 && (a + b) / 2 < 1420);
      });
      if (!trash || hasApps) { this.ui.log("   ! extra page isn't empty; left it"); break; }
      await tap(this.t, ...centre(trash)); await sleep(1200);
      await tapMenu(this.t, await dump(this.t), "Delete", "Remove"); await sleep(1000);
      this.ui.log("   - empty page deleted");
    }
    await this.goHome();
  }

  drawerItems(doc) {
    const items = [];
    for (const n of all(doc)) {
      const t = attr(n, "text");
      if (!t || t === "Search" || attr(n, "package") !== LAUNCHER) continue;
      const [x1, y1, x2, y2] = bounds(n);
      if (x2 - x1 >= 150 && x2 - x1 <= 200 && y1 > 80 && y2 < 1000) items.push({ row: Math.floor(y1 / 100), x1, t, n });
    }
    return items.sort((a, b) => a.row - b.row || a.x1 - b.x1);
  }

  async drag(x, y, tx, ty) {
    await this.motion("DOWN", x, y); await sleep(1000);
    for (let i = 1; i <= 10; i++) { await this.motion("MOVE", x + (tx - x) * i / 10, y + (ty - y) * i / 10); await sleep(60); }
    await sleep(1500); await this.motion("MOVE", tx + 2, ty + 2); await sleep(1000);
    await this.motion("UP", tx, ty); await sleep(1500);
  }

  async tidyDrawer() {
    this.ui.log("   tidying the app list");
    let doc = await this.openAppList();
    if (!doc) { this.ui.log("   ! couldn't open the app list"); return false; }
    const real = new Set();
    for (let i = 0; i < 40; i++) {
      const todo = this.drawerItems(doc).filter((it) => !real.has(it.t));
      if (!todo.length) break;
      const { t, n } = todo[0];
      await longPress(this.t, ...centre(n));
      const menu = new Set(all(await dump(this.t)).map((m) => (attr(m, "content-desc") || attr(m, "text")).split(",")[0]));
      if (t === "Pending…" && menu.has("Uninstall")) {
        await tapMenu(this.t, await dump(this.t), "Uninstall"); await sleep(1500); await tapMenu(this.t, await dump(this.t), "OK"); await sleep(2000);
        this.ui.log("   - cancelled a queued install");
      } else if (menu.has("Delete")) {
        await tapMenu(this.t, await dump(this.t), "Delete"); await sleep(1200); await tapMenu(this.t, await dump(this.t), "Delete"); await sleep(1500);
        this.ui.log(`   - dissolved the ${t} folder`);
      } else if (menu.has("Remove")) {
        await tapMenu(this.t, await dump(this.t), "Remove"); await sleep(1200);
        this.ui.log(`   - removed leftover icon ${t}`);
      } else { real.add(t); await this.run_("input keyevent BACK"); await sleep(800); }
      doc = await dump(this.t);
    }
    for (const [slot, name] of KEEP.entries()) {   // Decaid first, Decent Help second
      const items = this.drawerItems(await dump(this.t)), names = items.map((i) => i.t);
      if (!names.includes(name) || names.indexOf(name) === slot) continue;
      const [x1, y1, , y2] = bounds(items[slot].n);
      await this.drag(...centre(items[names.indexOf(name)].n), x1 + 10, (y1 + y2) >> 1);
    }
    const names = this.drawerItems(await dump(this.t)).map((i) => i.t);
    this.ui.log(`   app list: ${names.join(", ")}`);
    return names[0] === "Decaid" && names[1] === "Decent Help" && !names.includes("Pending…");
  }

  async home() {
    this.ui.log("   clearing the home screen and dock");
    await this.clearAllPages();
    for (const [name, [x, y]] of Object.entries(POSITIONS)) await this.dragFromAppList(name, x, y);
    await this.tidyPages();
    const drawerOk = await this.tidyDrawer();
    await this.goHome(); await sleep(1000);
    const doc = await dump(this.t);
    const items = this.homeItems(doc).map((n) => appName(n)), pages = this.pageCount(doc);
    this.ui.log(`   home screen now: ${items.join(", ") || "nothing"} (${pages} page${pages > 1 ? "s" : ""})`);
    const placed = Object.fromEntries(this.homeItems(doc).map((n) => [appName(n), centre(n)]));
    const off = Object.entries(POSITIONS).filter(([k, [x, y]]) => placed[k] && (Math.abs(placed[k][0] - x) > 60 || Math.abs(placed[k][1] - y) > 60)).map(([k]) => k);
    const good = [...items].sort().join() === [...KEEP].sort().join() && pages === 1 && !off.length && drawerOk;
    good ? this.ui.ok("home screen: only Decaid and Decent Help") : this.ui.warn("home screen needs tidying by hand" + (off.length ? ` (not where planned: ${off.join(", ")})` : ""));
  }

  // ---- 7. finish ---------------------------------------------------------------------------
  async finish() {
    if (this.o.forgetWifi !== false) {
      await this.forgetWifi();
      // Android saves forgotten networks a few seconds later: rebooting at once brought them back.
      await sleep(15000);
      this.ui.ok("our Wi-Fi networks forgotten, Wi-Fi left on for the customer's network");
    }
    await this.put("global", "wifi_scan_always_enabled", 0); await this.run_("svc wifi enable");
    await this.t.reboot();
    await this.reconnect(15000); await sleep(5000);
    if (this.o.forgetWifi !== false) {
      if (/No networks/.test(await this.sh("cmd wifi list-networks"))) this.ui.ok("no saved Wi-Fi networks after the reboot");
      else {
        await this.forgetWifi(); await sleep(15000);
        /No networks/.test(await this.sh("cmd wifi list-networks")) ? this.ui.ok("Wi-Fi networks forgotten (second try)") : this.ui.warn("a Wi-Fi network is still saved: Settings > Connections > Wi-Fi, forget it");
      }
    }
    const pkg = this.decaidPkg || "net.tadel.reaprime";
    /Events injected/.test(await this.sh(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1 2>&1`).catch(() => "")) ? this.ui.ok("Decaid launched: check it opens") : this.ui.warn("Decaid didn't launch");
  }
}
