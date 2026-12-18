// adb in the browser, over WebUSB, with the open-source Tango library (@yume-chan/adb).
// This page has its own adb key (kept in the browser), so the tablet asks "Allow USB debugging?"
// once for this browser, separately from any computer's adb.
import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import { ReadableStream } from "@yume-chan/stream-extra";
import { sleep } from "./aoa.js";

const manager = AdbDaemonWebUsbDeviceManager.BROWSER;
const store = new AdbWebCredentialStore("Decent tablet setup");

// The tablet's adb interface, once USB debugging is on (and this page may use the device).
export async function findAdbDevice(serial) {
  const devs = await manager.getDevices();
  return devs.find((d) => !serial || d.serial === serial);
}

export class Tablet {
  constructor(adb, serial, log) { this.adb = adb; this.serial = serial; this.log = log; }

  // Connect; waits while the tablet shows "Allow USB debugging?" (resolves once it's allowed).
  static async connect(serial, log, { timeoutMs = 180000 } = {}) {
    const t0 = Date.now();
    let lastErr = "";
    while (Date.now() - t0 < timeoutMs) {
      const d = await findAdbDevice(serial);
      if (d) {
        try {
          const connection = await d.connect();
          const transport = await AdbDaemonTransport.authenticate({ serial: d.serial, connection, credentialStore: store });
          const adb = new Adb(transport);
          const t = new Tablet(adb, d.serial, log);
          if ((await t.sh("echo ok")) === "ok") return t;
          lastErr = "adb shell not ready";
          await t.close();
        } catch (e) {
          lastErr = e.message || String(e);
          if (/busy|claim|Unable to claim/i.test(lastErr))
            log("! another program has the tablet's adb (e.g. adb on this computer: run 'adb kill-server')");
        }
      }
      await sleep(2000);
    }
    throw new Error("adb didn't connect: " + (lastErr || "no tablet with USB debugging on"));
  }

  async close() { try { await this.adb.close(); } catch {} }

  // Shell command output as text, without carriage returns or the trailing newline.
  async sh(cmd) {
    const out = await this.adb.subprocess.noneProtocol.spawnWaitText(cmd);
    return out.replace(/\r/g, "").replace(/\n$/, "");
  }
  // Fire and forget (errors only logged).
  async run(cmd) { try { await this.sh(cmd); } catch (e) { this.log(`  (${cmd}: ${e.message})`); } }

  async push(bytes, path) {
    const sync = await this.adb.sync();
    try {
      await sync.write({
        filename: path,
        file: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }),
      });
    } finally { await sync.dispose(); }
  }

  async install(bytes, name, flags = "-r") {
    const path = `/data/local/tmp/${name}`;
    await this.push(bytes, path);
    const out = await this.sh(`pm install ${flags} ${path}; rm -f ${path}`);
    return out.trim().split("\n").pop();
  }

  async reboot() { try { await this.sh("reboot"); } catch {} await this.close(); }
}
