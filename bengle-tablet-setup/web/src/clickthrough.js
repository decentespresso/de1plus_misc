// Samsung's setup wizard, Developer options and USB debugging, clicked through with the USB mouse
// (port of clickthrough.py). Nothing can see the screen at this point, so every step is a click at
// a position measured on a fresh SM-X210 (One UI 8, landscape 1920x1200), then a generous wait.
import { sleep } from "./aoa.js";
import { Tablet } from "./adb.js";

const BOTTOM_RIGHT = [1708, 1046];   // the wizard's Next / Agree / Skip / More / Accept button
const LANGUAGE = [955, 814], LANG_SCROLL = -13, ENGLISH_US = [917, 916], LANG_OK = [1090, 1116], START = [957, 918];
const EULA = [1050, 283], PRIVACY = [1051, 480];
const SET_UP_MANUALLY = [1372, 1071];
const WIFI_SKIP_DIALOG = [1145, 1043];
const PROTECT_SKIP_ANYWAY = [1074, 1044];
const GOOGLE_DIAGNOSTICS = [1711, 431];
const SAMSUNG_TICKS = [[1050, 283], [1050, 600], [1051, 824]];   // Auto Blocker, Customization, Personal data
const HOME_BUTTON = [958, 972];
const LEFT_PANE = [220, 640], RIGHT_PANE = [1300, 700], PANE_GAP = [800, 300];
const LAST_LEFT_ROW = [220, 1040];
const SOFTWARE_INFO = [1044, 794], BUILD_NUMBER = [989, 675];
const DIALOG_OK = [1506, 1049];
const STAY_AWAKE = [1786, 668], DEV_SCROLL = 14, USB_DEBUG_ROW = [1004, 821];
export const RSA_ALWAYS = [905, 963], RSA_ALLOW = [1092, 1041];   // the label: the circle itself missed once

export function steps(p, ui) {
  const wait = async (s, why) => { if (why) ui.log(`  waiting ${s}s ${why}`); await sleep(s * 1000); };
  return [
    ["welcome", "First page: language English (United States), then Start", async () => {
      await p.click(LANGUAGE); await wait(2);
      await p.wheel(LANGUAGE, LANG_SCROLL); await wait(1);
      await p.click(ENGLISH_US); await wait(1);
      await p.click(LANG_OK); await wait(3);
      await p.click(START); await wait(6, "for the terms page");
    }],
    ["terms", "For your review: licence and privacy ticked, diagnostic data off, Agree", async () => {
      await p.click(EULA); await wait(1); await p.click(PRIVACY); await wait(1);
      await p.click(BOTTOM_RIGHT); await wait(14, "for Easy setup");
    }],
    ["easy_setup", "Easy setup with another device: Set up manually", async () => {
      await p.click(SET_UP_MANUALLY); await wait(12, "for the Wi-Fi list");
    }],
    ["wifi", "Wi-Fi: Skip (joined later over adb)", async () => {
      await p.click(BOTTOM_RIGHT); await wait(4); await p.click(WIFI_SKIP_DIALOG); await wait(9, "for Date & time");
    }],
    ["date_time", "Date & time: Next", async () => { await p.click(BOTTOM_RIGHT); await wait(9, "for Protect your tablet"); }],
    ["protect", "Protect your tablet: Skip, Skip anyway", async () => {
      await p.click(BOTTOM_RIGHT); await wait(4); await p.click(PROTECT_SKIP_ANYWAY); await wait(10, "for Google services");
    }],
    ["google", "Google services: usage and diagnostic data off, Accept", async () => {
      await p.click(BOTTOM_RIGHT); await wait(5);
      await p.click(GOOGLE_DIAGNOSTICS); await wait(3);
      await p.click(BOTTOM_RIGHT); await wait(5);
      await p.click(BOTTOM_RIGHT); await wait(10, "for Samsung services");
    }],
    ["samsung", "Samsung services: Auto Blocker off (it blocks USB commands), extras off, Agree", async () => {
      for (const xy of SAMSUNG_TICKS) { await p.click(xy); await wait(2); }
      await p.click(BOTTOM_RIGHT); await wait(9);
      await p.click(BOTTOM_RIGHT); await wait(10, "for Display mode");
    }],
    ["display", "Display mode: Light, Next", async () => { await p.click(BOTTOM_RIGHT); await wait(22, "for 'You're all set up'"); }],
    ["done", "You're all set up: Home (the tablet drops off USB and comes back)", async () => {
      p.quiet(20000);
      await p.click(HOME_BUTTON); await wait(20, "for the tablet to come back on USB");
      await p.reconnect({ onReplug: ui.replug });
      ui.replugDone();
    }],
    ["settings", "Settings: About tablet > Software information > Build number x8", async () => {
      await p.keys("meta+i"); await wait(5, "for Settings");
      await p.click(PANE_GAP); await wait(2);            // closes the "Show multiple apps together" hint
      await p.wheel(LEFT_PANE, -40); await wait(3);      // left list to the bottom: its last rows sit still
      await p.click(LAST_LEFT_ROW); await wait(3);       // About tablet
      await p.click(SOFTWARE_INFO); await wait(3);
      await p.click(BUILD_NUMBER, { times: 8, gap: 450 }); await wait(2);
      await p.click(DIALOG_OK); await wait(3);           // "Allow development settings?"
    }],
    ["usb_debugging", "Developer options: Stay awake on, USB debugging on", async () => {
      await p.wheel(LEFT_PANE, -40); await wait(3);      // Developer options is now the last row
      await p.click(LAST_LEFT_ROW); await wait(4);
      await p.click(STAY_AWAKE); await wait(2);
      await p.wheel(RIGHT_PANE, -DEV_SCROLL); await wait(4);
      await p.click(USB_DEBUG_ROW); await wait(3);
      await p.click(DIALOG_OK); await wait(3);
    }],
  ];
}

// Connect adb from this page, clicking "Always allow" + "Allow" on the tablet's prompt with the
// USB mouse while it waits. Returns the Tablet.
export async function connectAndAllow(p, serial, ui) {
  let tablet = null, err = null;
  const pending = Tablet.connect(serial, ui.log, { timeoutMs: 120000 }).then((t) => (tablet = t), (e) => (err = e));
  // One attempt only: if the prompt were already gone, a second click could land on a settings row.
  // the prompt follows the USB change and the "charging only" notice
  for (let i = 0; i < 24 && !tablet && !err; i++) await sleep(500);
  if (!tablet && !err) {
    ui.log("  allowing USB debugging for this browser");
    await p.click(RSA_ALWAYS); await sleep(1500);
    await p.click(RSA_ALLOW); await sleep(3000);
    if (!tablet && !err) ui.log("  (if the tablet still asks \"Allow USB debugging?\": tick Always allow and tap Allow)");
  }
  await pending;
  if (err) throw err;
  return tablet;
}
