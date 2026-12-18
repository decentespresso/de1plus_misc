// Reading and tapping the tablet's screen over adb (uiautomator), by on-screen text, not position.
import { sleep } from "./aoa.js";

// The current screen as an XML document, or null if uiautomator can't read it now (it fails while
// things animate, so it retries).
export async function dump(t, tries = 8) {
  for (let i = 0; i < tries; i++) {
    const out = await t.sh("uiautomator dump --compressed /sdcard/ui.xml 2>&1");
    if (out.includes("dumped")) {
      const xml = await t.sh("cat /sdcard/ui.xml");
      const doc = new DOMParser().parseFromString(xml.slice(xml.indexOf("<")), "text/xml");
      if (!doc.querySelector("parsererror")) return doc;
    }
    await sleep(800);
  }
  return null;
}

export const all = (doc) => (doc ? [...doc.getElementsByTagName("node")] : []);
export const attr = (n, a) => n.getAttribute(a) || "";
export function bounds(n) { return attr(n, "bounds").match(/\d+/g).map(Number); }
export function centre(n) { const [x1, y1, x2, y2] = bounds(n); return [(x1 + x2) >> 1, (y1 + y2) >> 1]; }
export const label = (n) => attr(n, "content-desc") || attr(n, "text");
// "Settings, 1 notification" -> "Settings"
export const appName = (n) => label(n).split(",")[0].trim();

// [{text, desc, x, y}] of every node with text or a description.
export async function screen(t) {
  return all(await dump(t, 1)).map((n) => {
    const [x, y] = centre(n);
    return { text: attr(n, "text"), desc: attr(n, "content-desc"), x, y };
  }).filter((n) => n.text || n.desc);
}

export async function tap(t, x, y) { await t.sh(`input tap ${x} ${y}`); }

export async function tapText(t, nodes, text) {
  const hit = nodes.find((n) => n.text === text);
  if (hit) await tap(t, hit.x, hit.y);
  return !!hit;
}

// Tap a node in a dump whose text, or description before ", Button", is one of names.
export async function tapMenu(t, doc, ...names) {
  for (const n of all(doc)) {
    if (names.includes(attr(n, "text")) || names.includes(attr(n, "content-desc").split(",")[0])) {
      const [x, y] = centre(n); await tap(t, x, y); await sleep(1200);
      return true;
    }
  }
  return false;
}

export async function longPress(t, x, y, ms = 1200) {
  await t.sh(`input swipe ${x} ${y} ${x + 1} ${y + 1} ${ms}`); await sleep(1400);
}
