#!/usr/bin/env python3
"""Click and type on an Android tablet over a plain USB cable, before USB debugging is on.

Uses the Android Open Accessory 2 (AOA2) HID feature: the computer, as USB host, registers a
keyboard and an absolute-position mouse with the tablet and sends their events. No adb, no
developer options, works on the setup screens (the same mechanism as `scrcpy --otg`).

    python3 aoa-hid.py probe                      # is the tablet there, which AOA version?
    python3 aoa-hid.py tap 960 600                # click at pixel x,y (landscape 1920x1200)
    python3 aoa-hid.py tap 960 600 , sleep 1 , key enter , type hello
    python3 aoa-hid.py move 960 600               # move the pointer only (no click)

Keys: enter tab esc back home backspace space up down left right, ctrl+a style combos.
Needs pyusb + libusb (brew install libusb; pip install pyusb).
"""
import sys, time
import glob
import usb.core, usb.util, usb.backend.libusb1

# pyusb doesn't look in Homebrew's folders by itself
_LIB = next(iter(glob.glob("/opt/homebrew/lib/libusb-1.0.0.dylib") + glob.glob("/usr/local/lib/libusb-1.0.0.dylib")), None)
BACKEND = usb.backend.libusb1.get_backend(find_library=lambda _: _LIB) if _LIB else None

SAMSUNG = 0x04E8
W, H = 1920, 1200
KBD, MOUSE, TOUCH, REL, CONS = 1, 2, 3, 4, 5

# AOA control requests
GET_PROTOCOL, REGISTER_HID, UNREGISTER_HID, SET_HID_REPORT_DESC, SEND_HID_EVENT = 51, 54, 55, 56, 57
OUT, IN = 0x40, 0xC0

KBD_DESC = bytes.fromhex(
    "05010906a101050719e029e71500250175019508810295017508810395057501050819012905910295017503910395"
    "067508150025650507190029658100c0")
# buttons (3 bits + pad), X, Y 0..32767, wheel
MOUSE_DESC = bytes.fromhex(
    "05010902a1010901a10005091901290315002501950375018102950175058103050109300931160000"
    "26ff7f75109502810209381581257f750895018106c0c0")

# single-finger touchscreen: tip switch (1 bit + pad), X, Y 0..32767. Android treats it as a finger.
TOUCH_DESC = bytes.fromhex(
    "050d0904a1010922a10009421500250175019501810275079501810305010930093116000026ff7f75109502810 2c0c0".replace(" ", ""))

# ordinary (relative) mouse, like a desk mouse: buttons, dX, dY (-127..127), wheel
REL_DESC = bytes.fromhex(
    "05010902a1010901a100050919012903150025019503750181029501750581030501093009310938"
    "1581257f750895038106c0c0")

# consumer-control keys (one 16-bit usage): AC Back 0x224, AC Home 0x223 -> Android BACK / HOME
CONS_DESC = bytes.fromhex("050c0901a101150026ff0319002aff03751095018100c0")
CONSUMER = {"back": 0x224, "home": 0x223, "recents": 0x1A2, "volup": 0xE9, "voldown": 0xEA}

MOD = {"ctrl": 1, "shift": 2, "alt": 4, "meta": 8}
KEYS = {"enter": 40, "esc": 41, "backspace": 42, "tab": 43, "space": 44, "right": 79, "left": 80,
        "down": 81, "up": 82, "delete": 76, "pageup": 75, "pagedown": 78, "end": 77, "homekey": 74}
SPECIAL = {"back": (0, 41), "home": (8, 40)}          # Esc = Back, Meta+Enter = Home


def char(c):
    if c.isalpha():
        return (2 if c.isupper() else 0, 4 + ord(c.lower()) - 97)
    if c.isdigit():
        return (0, 39 if c == "0" else 30 + int(c) - 1)
    return {" ": (0, 44), "-": (0, 45), "_": (2, 45), "=": (0, 46), "+": (2, 46), ".": (0, 55),
            ",": (0, 54), "/": (0, 56), "?": (2, 56), ":": (2, 51), ";": (0, 51), "@": (2, 31),
            "!": (2, 30), "'": (0, 52), '"': (2, 52), "#": (2, 32), "&": (2, 36)}[c]


class Tablet:
    def __init__(self):
        self.d = usb.core.find(idVendor=SAMSUNG, backend=BACKEND)
        if self.d is None:
            sys.exit("no Samsung device on USB: plug the tablet into this computer")
        v = self.d.ctrl_transfer(IN, GET_PROTOCOL, 0, 0, 2)
        self.version = v[0] | v[1] << 8
        if self.version < 2:
            sys.exit(f"tablet speaks AOA {self.version}: HID needs version 2")

    def register(self):
        for hid, desc in ((KBD, KBD_DESC), (REL, REL_DESC), (CONS, CONS_DESC)):   # only these two work on Android
            try:
                self.d.ctrl_transfer(OUT, UNREGISTER_HID, hid, 0, None)
            except usb.core.USBError:
                pass
            self.d.ctrl_transfer(OUT, REGISTER_HID, hid, len(desc), None)
            self.d.ctrl_transfer(OUT, SET_HID_REPORT_DESC, hid, 0, desc)
        time.sleep(1.0)                       # let Android add the input devices

    def unregister(self):
        for hid in (KBD, MOUSE, TOUCH, REL, CONS):
            try:
                self.d.ctrl_transfer(OUT, UNREGISTER_HID, hid, 0, None)
            except usb.core.USBError:
                pass

    def send(self, hid, data):
        self.d.ctrl_transfer(OUT, SEND_HID_EVENT, hid, 0, bytes(data))

    def wake(self):                           # lone Ctrl tap: keeps the screen on, types nothing
        # (not Shift: on Samsung a lone Shift tap switches the keyboard layout;
        #  not a mouse wiggle: Android doesn't count it as activity)
        self.send(KBD, [1, 0, 0, 0, 0, 0, 0, 0]); time.sleep(0.03); self.send(KBD, [0] * 8)

    def consumer(self, usage):
        self.send(CONS, [usage & 255, usage >> 8]); time.sleep(0.05); self.send(CONS, [0, 0]); time.sleep(0.05)

    def key(self, mod, code):
        self.send(KBD, [mod, 0, code, 0, 0, 0, 0, 0]); time.sleep(0.03)
        self.send(KBD, [0] * 8); time.sleep(0.03)

    def touch(self, down, x, y):
        ax, ay = int(x * 32767 / (W - 1)), int(y * 32767 / (H - 1))
        self.send(TOUCH, [1 if down else 0, ax & 255, ax >> 8, ay & 255, ay >> 8])

    def rel(self, btn, dx, dy):
        self.send(REL, [btn, dx & 255, dy & 255, 0])

    def rel_home(self):
        for _ in range(40):                    # slam into the top-left corner
            self.rel(0, -127, -127); time.sleep(0.005)

    def rel_to(self, x, y, step=4, pause=0.012):
        # small slow steps so Android's pointer acceleration stays at 1:1
        self.rel_home(); time.sleep(0.2)
        x, y = int(x), int(y)
        while x > 0 or y > 0:
            dx, dy = min(step, x), min(step, y)
            self.rel(0, dx, dy); x -= dx; y -= dy; time.sleep(pause)

    def goto(self, x, y, gain=2.0414, step=4, pause=0.012):
        # exact: corner first, then one axis at a time at a steady speed, so Android's pointer
        # acceleration gain stays constant (2.0414 screen px per unit, measured on SM-X210)
        self.rel_home(); time.sleep(0.2)
        for axis, total in ((0, x), (1, y)):
            n = int(round(total / gain))
            while n > 0:
                d = min(step, n); n -= d
                self.rel(0, d if axis == 0 else 0, d if axis == 1 else 0); time.sleep(pause)

    def mouse(self, btn, x, y):
        ax, ay = int(x * 32767 / (W - 1)), int(y * 32767 / (H - 1))
        self.send(MOUSE, [btn, ax & 255, ax >> 8, ay & 255, ay >> 8, 0])


def run(t, cmd):
    op, a = cmd[0], cmd[1:]
    if op == "move":
        t.mouse(0, float(a[0]), float(a[1]))
    elif op == "tap":
        x, y = float(a[0]), float(a[1])
        t.touch(True, x, y); time.sleep(0.08); t.touch(False, x, y); time.sleep(0.12)
    elif op == "mclick":                      # click with the mouse instead of the touchscreen
        x, y = float(a[0]), float(a[1])
        t.mouse(0, x, y); time.sleep(0.05); t.mouse(1, x, y); time.sleep(0.08); t.mouse(0, x, y)
    elif op == "rmove":                       # relative mouse: go to x,y from the top-left corner
        t.rel_to(float(a[0]), float(a[1]))
    elif op == "goto":                        # exact pointer position in screen pixels (landscape)
        t.goto(float(a[0]), float(a[1]))
    elif op == "gclick":                      # goto + click
        t.goto(float(a[0]), float(a[1])); time.sleep(0.3)
        t.rel(1, 0, 0); time.sleep(0.06); t.rel(0, 0, 0)
    elif op == "modtap":                      # lone modifier tap, e.g. modtap shift (Samsung: switches keyboard layout)
        t.send(KBD, [MOD[a[0]], 0, 0, 0, 0, 0, 0, 0]); time.sleep(0.05); t.send(KBD, [0] * 8)
    elif op == "wheel":                       # wheel N: scroll (negative = down), N clicks
        n = int(a[0])
        for _ in range(abs(n)):
            t.send(REL, [0, 0, 0, (1 if n > 0 else -1) & 255]); time.sleep(0.05)
    elif op == "rel":                         # raw relative move: rel DX DY (each -127..127)
        t.rel(0, int(a[0]), int(a[1]))
    elif op == "click":                       # click where the pointer already is
        t.rel(1, 0, 0); time.sleep(0.08); t.rel(0, 0, 0)
    elif op == "rclick":
        t.rel_to(float(a[0]), float(a[1])); time.sleep(0.15)
        t.rel(1, 0, 0); time.sleep(0.08); t.rel(0, 0, 0)
    elif op == "long":
        x, y = float(a[0]), float(a[1])
        t.touch(True, x, y); time.sleep(float(a[2]) if len(a) > 2 else 1.0); t.touch(False, x, y)
    elif op == "key":
        for k in a:
            if k in CONSUMER:
                t.consumer(CONSUMER[k]); continue
            parts = k.split("+"); m = sum(MOD[p] for p in parts[:-1]); last = parts[-1]
            t.key(m, KEYS[last] if last in KEYS else char(last)[1])
    elif op == "type":
        for c in " ".join(a):
            t.key(*char(c))
    elif op == "sleep":                       # sleeps also keep the screen awake (Shift every 15 s)
        end = time.time() + float(a[0])
        while time.time() < end:
            time.sleep(min(15, max(0, end - time.time())))
            if time.time() < end: t.wake()
    elif op == "wake":
        t.wake()
    else:
        sys.exit("unknown command: " + op)


def main():
    t = Tablet()
    if sys.argv[1:] == ["probe"]:
        print(f"tablet found: {t.d.idVendor:04x}:{t.d.idProduct:04x}, AOA version {t.version}")
        return
    t.register()
    try:
        cur = []
        for tok in sys.argv[1:] + [","]:
            if tok == ",":
                if cur:
                    run(t, cur); cur = []
            else:
                cur.append(tok)
        time.sleep(0.3)
    finally:
        t.unregister()


if __name__ == "__main__":
    main()
