// USB keyboard + mouse for an Android tablet over WebUSB, before USB debugging is on.
// Android Open Accessory 2 (AOA2) HID: the computer registers HID devices with the tablet through
// vendor control requests on endpoint 0 and sends their reports. No app or permission on the tablet.
// Port of aoa-hid.py / clickthrough.py's Pad (see bengle-tablet-setup-knowledge.md).

export const SAMSUNG = 0x04e8;
const KBD = 1, REL = 4, CONS = 5;
const GET_PROTOCOL = 51, REGISTER_HID = 54, UNREGISTER_HID = 55, SET_HID_REPORT_DESC = 56, SEND_HID_EVENT = 57;

const hex = (s) => new Uint8Array(s.match(/../g).map((b) => parseInt(b, 16)));
const KBD_DESC = hex(
  "05010906a101050719e029e71500250175019508810295017508810395057501050819012905910295017503910395" +
  "067508150025650507190029658100c0");
// relative mouse: buttons, dX, dY, wheel (Android ignores absolute pointers sent this way)
const REL_DESC = hex(
  "05010902a1010901a100050919012903150025019503750181029501750581030501093009310938" +
  "1581257f750895038106c0c0");
// consumer control: one 16-bit usage (AC Home 0x223, AC Back 0x224)
const CONS_DESC = hex("050c0901a101150026ff0319002aff03751095018100c0");

export const CONSUMER = { back: 0x224, home: 0x223, recents: 0x1a2 };
const MOD = { ctrl: 1, shift: 2, alt: 4, meta: 8 };
const KEYS = { enter: 40, esc: 41, backspace: 42, tab: 43, space: 44, right: 79, left: 80, down: 81, up: 82 };

// Mouse gain: screen pixels per unit at STEP units every PAUSE ms (measured on SM-X210, 1920x1200).
const GAIN = 2.0414, STEP = 4, PAUSE = 12;

export const within = (ms, p, msg) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function keyCode(k) {
  if (KEYS[k]) return KEYS[k];
  if (/^[a-z]$/.test(k)) return 4 + k.charCodeAt(0) - 97;
  if (/^[1-9]$/.test(k)) return 30 + Number(k) - 1;
  if (k === "0") return 39;
  throw new Error("unknown key " + k);
}

export class Pad {
  constructor(log) {
    this.log = log;
    this.dev = null;
    this.serial = null;
    this.quietUntil = 0;
    this.chain = Promise.resolve();   // one USB transfer sequence at a time
    this.timer = null;
  }

  // ---- connection ---------------------------------------------------------------------------
  async attach(dev) {
    this.dev = dev; this.serial = dev.serialNumber;
    // WebUSB calls have no time limit: a jammed tablet would hang the page for ever.
    if (!dev.opened) await within(5000, dev.open(), "the tablet didn't answer (opening USB)");
    const v = await within(5000, dev.controlTransferIn({ requestType: "vendor", recipient: "device", request: GET_PROTOCOL, value: 0, index: 0 }, 2),
      "the tablet didn't answer (USB keyboard check)");
    const version = v.data.getUint16(0, true);
    if (version < 2) throw new Error(`tablet speaks AOA ${version}: HID needs version 2`);
    for (const [id, desc] of [[KBD, KBD_DESC], [REL, REL_DESC], [CONS, CONS_DESC]]) {
      await this.ctl(UNREGISTER_HID, id).catch(() => {});
      await this.ctl(REGISTER_HID, id, desc.length);
      await this.ctl(SET_HID_REPORT_DESC, id, 0, desc);
    }
    await sleep(1000);                  // let Android add the input devices
    this.log(`USB keyboard and mouse connected (AOA ${version})`);
  }

  ctl(request, value, index = 0, data = new Uint8Array(0)) {
    return within(5000, this.dev.controlTransferOut({ requestType: "vendor", recipient: "device", request, value, index }, data),
      "the tablet didn't answer (USB keyboard)");
  }

  // The same tablet (same serial number) among the devices this page may use.
  async find() {
    const devs = await navigator.usb.getDevices();
    return devs.find((d) => d.vendorId === SAMSUNG && (!this.serial || d.serialNumber === this.serial));
  }

  // Wait for the tablet and register the keyboard again (after it re-enumerates).
  async connect({ replugAfter = 30000, onReplug } = {}) {
    const t0 = Date.now(); let told = false;
    for (;;) {
      try {
        const d = await this.find();
        if (!d) throw new Error("not on USB");
        await this.attach(d);
        return;
      } catch (e) {
        this.log(`waiting for the tablet: ${e.message || e}`);
        if (/didn't answer/.test(e.message)) { try { await this.dev?.close(); } catch {} }
        if (Date.now() - t0 > replugAfter && !told) { told = true; onReplug?.(); }
        await sleep(4000);
      }
    }
  }

  async reconnect(opts) {
    try { for (const id of [KBD, REL, CONS]) await this.ctl(UNREGISTER_HID, id); } catch {}
    try { await this.dev.close(); } catch {}
    await this.connect(opts);
  }

  // Run fn() alone on the USB line; on a USB error reconnect once and retry.
  do(fn) {
    const run = async () => {
      try { return await fn(); }
      catch (e) {
        this.log(`USB hiccup: ${e.message} - reconnecting`);
        await sleep(1000); await this.connect(); return await fn();
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  send(id, bytes) { return this.ctl(SEND_HID_EVENT, id, 0, new Uint8Array(bytes)); }

  // ---- keep-awake: a lone Ctrl tap every 8 s (never Shift: it switches the keyboard layout) ----
  startKeepAwake() {
    this.stopKeepAwake();
    this.timer = setInterval(() => {
      if (Date.now() < this.quietUntil || !this.dev) return;
      this.do(() => this.wake()).catch((e) => this.log("keep-awake failed: " + e.message));
    }, 8000);
  }
  stopKeepAwake() { clearInterval(this.timer); this.timer = null; }
  quiet(ms) { this.quietUntil = Date.now() + ms; }

  async wake() { await this.send(KBD, [1, 0, 0, 0, 0, 0, 0, 0]); await sleep(30); await this.send(KBD, [0, 0, 0, 0, 0, 0, 0, 0]); }

  // ---- input --------------------------------------------------------------------------------
  async rel(btn, dx, dy, wheel = 0) { await this.send(REL, [btn, dx & 255, dy & 255, wheel & 255]); }

  // Exact pointer position: slam into the top-left corner, then one axis at a time at a steady
  // speed so Android's pointer acceleration stays at a constant gain.
  goto(x, y) {
    return this.do(async () => {
      for (let i = 0; i < 40; i++) { await this.rel(0, -127, -127); await sleep(5); }
      await sleep(200);
      for (const [axis, total] of [[0, x], [1, y]]) {
        let n = Math.round(total / GAIN);
        while (n > 0) {
          const d = Math.min(STEP, n); n -= d;
          await this.rel(0, axis === 0 ? d : 0, axis === 1 ? d : 0); await sleep(PAUSE);
        }
      }
    }).then(() => sleep(300));
  }

  async click(xy, { times = 1, gap = 500 } = {}) {
    if (xy) await this.goto(...xy);
    for (let i = 0; i < times; i++) {
      await this.do(async () => { await this.rel(1, 0, 0); await sleep(60); await this.rel(0, 0, 0); });
      await sleep(gap);
    }
  }

  async wheel(xy, clicks) {            // negative = scroll down
    await this.goto(...xy);
    for (let i = 0; i < Math.abs(clicks); i++) {
      await this.do(() => this.rel(0, 0, 0, clicks > 0 ? 1 : -1)); await sleep(60);
    }
    await sleep(800);
  }

  async keys(...names) {               // "meta+i", "home", "enter"...
    for (const n of names) {
      await this.do(async () => {
        if (CONSUMER[n]) {
          const u = CONSUMER[n];
          await this.send(CONS, [u & 255, u >> 8]); await sleep(50); await this.send(CONS, [0, 0]); await sleep(50);
          return;
        }
        const parts = n.split("+"), k = parts.pop();
        const m = parts.reduce((a, p) => a | MOD[p], 0);
        await this.send(KBD, [m, 0, keyCode(k), 0, 0, 0, 0, 0]); await sleep(30);
        await this.send(KBD, [0, 0, 0, 0, 0, 0, 0, 0]); await sleep(30);
      });
      await sleep(400);
    }
  }

  async release() {
    this.stopKeepAwake();
    try { for (const id of [KBD, REL, CONS]) await this.ctl(UNREGISTER_HID, id); } catch {}
  }
}
