#!/usr/bin/env python3
"""Unattended Samsung setup for a factory-reset SM-X210, from the Mac over the plain USB cable.

The Mac pretends to be a USB keyboard + mouse (Android Open Accessory 2 HID, see aoa-hid.py):
it clicks through Samsung's setup wizard, turns on Developer options and USB debugging, accepts
"Allow USB debugging?" for this Mac, then runs setup-bengle-tablet.sh over adb.

    python3 clickthrough.py                 # whole thing, then setup-bengle-tablet.sh
    python3 clickthrough.py --no-setup      # stop once adb works
    python3 clickthrough.py --from settings # resume at a step (see STEPS below)
    python3 clickthrough.py --list          # list the steps
    python3 clickthrough.py --test          # pause before each step until: echo go > /tmp/clickthrough-next

Start it with the tablet on the first setup screen (the "Hi there" / 開始 page), screen on.
Before adb, nothing can see the screen, so each step is a fixed key or click sequence learned by
hand on this model (SM-X210, One UI 8, Android 16). If Samsung changes the wizard, a step goes
wrong: watch the first run of a new firmware, and use --from to resume after fixing a step.

Lessons (Samsung setup wizard and Settings, SM-X210):
  - Clicks, not keys: keyboard focus is invisible and depends on what came before, so a replay of
    keys that worked once went astray on the next fresh tablet. Buttons sit in fixed places.
  - Mouse: Android accelerates fast moves, so the pointer goes to the top-left corner first and then
    moves one axis at a time in small steps at a steady pace, which keeps the gain constant (GAIN).
  - A lone Shift tap switches the hardware keyboard layout (English <-> Chinese): never send one.
    The keep-awake is a lone Ctrl tap every 8 s (a mouse wiggle doesn't count as activity).
  - At "You're all set up" > Home the tablet drops off USB, comes back, and refuses the USB keyboard
    (I/O error) until it is replugged (seen twice; waiting doesn't help). The script asks for a
    replug after 30 s, or power-cycles the port itself with UHUBCTL set (see above).
  - Settings: no search (its icon moves with the header, and the first typing raises a Samsung
    Keyboard permission popup). The left list is scrolled to its top or bottom, then rows clicked.
    Esc raises "Use Esc as Back?": avoid Esc. Lock screen is left to the adb script.
"""
import os, sys, time, threading, subprocess, importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("aoa", os.path.join(HERE, "aoa-hid.py"))
aoa = importlib.util.module_from_spec(spec); spec.loader.exec_module(aoa)

GAIN = 2.0414          # screen pixels per mouse unit at STEP units / PAUSE s (measured: see calibrate)
STEP, PAUSE = 4, 0.012
# After setup ends the tablet refuses the USB keyboard until it is replugged. With a hub whose ports
# can be switched (uhubctl-compatible), set e.g. UHUBCTL="-l 20-1 -p 2" (see `uhubctl` for the
# location and port) and the script replugs it by itself.
UHUBCTL = os.environ.get("UHUBCTL", "")

# ---- screen positions (pixels, landscape 1920x1200), measured on a fresh SM-X210 -----------------
BOTTOM_RIGHT = (1708, 1046)       # the wizard's Next / Agree / Skip / More / Accept button
# welcome
LANGUAGE = (955, 814); LANG_SCROLL = -13; ENGLISH_US = (917, 916); LANG_OK = (1090, 1116)
START = (957, 918)
# terms ("For your review")
EULA = (1050, 283); PRIVACY = (1051, 480)               # diagnostic data (1050,588) stays off
SET_UP_MANUALLY = (1372, 1071)
WIFI_SKIP_DIALOG = (1145, 1043)
PROTECT_SKIP_ANYWAY = (1074, 1044)
GOOGLE_DIAGNOSTICS = (1711, 431)                         # switch, after one "More"
SAMSUNG_TICKS = [(1050, 283), (1050, 600), (1051, 824)]  # Auto Blocker, Customization, Personal data
HOME_BUTTON = (958, 972)                                 # "You're all set up!" Home
# Settings (split view). Positions measured from adb screenshots (they show the pointer); the left
# list is always scrolled to its top or bottom first, so its rows sit in fixed places.
LEFT_PANE = (220, 640); RIGHT_PANE = (1300, 700)
PANE_GAP = (800, 300)             # empty gap between the panes: a click there only closes popups
LAST_LEFT_ROW = (220, 1040)       # left list scrolled to the bottom: About tablet, later Developer options
SOFTWARE_INFO = (1044, 794); BUILD_NUMBER = (989, 675)
DIALOG_OK = (1506, 1049)          # "Allow development settings?" and "Allow USB debugging?" OK
STAY_AWAKE = (1786, 668)
DEV_SCROLL = 14; USB_DEBUG_ROW = (1004, 821)
RSA_ALWAYS = (905, 963); RSA_ALLOW = (1092, 1041)   # the label: the circle itself missed once


def log(*a):
    print(time.strftime("%X"), *a, flush=True)


class Pad:
    """Keyboard + mouse on the tablet, kept awake, reconnecting when the tablet re-enumerates."""

    def __init__(self):
        self.lock = threading.RLock()
        self.t = None
        self.quiet_until = 0
        self.connect()
        threading.Thread(target=self._keepalive, daemon=True).start()

    def connect(self):
        t0 = time.time(); told = False
        while True:
            try:
                t = aoa.Tablet(); t.register(); self.t = t
                log("connected: AOA", t.version); return
            except (Exception, SystemExit) as e:
                log("waiting for tablet:", e or "not plugged in")
                if time.time() - t0 > 30 and not told:
                    told = True
                    if UHUBCTL:     # switchable hub: cut the tablet's port power = a replug
                        log("power-cycling the tablet's hub port:", UHUBCTL)
                        subprocess.run(["uhubctl", *UHUBCTL.split(), "-a", "cycle", "-d", "3"])
                    else:
                        log("!! the tablet refuses the USB keyboard: unplug it and plug it back in")
                time.sleep(4)

    def _do(self, fn):
        with self.lock:
            for attempt in (1, 2):
                try:
                    return fn(self.t)
                except Exception as e:
                    if attempt == 2: raise
                    log("USB hiccup:", e, "- reconnecting"); time.sleep(1); self.connect()

    def quiet(self, seconds):
        """Stop the keep-awake for a while (the tablet is switching USB modes)."""
        self.quiet_until = time.time() + seconds

    def reconnect(self):
        with self.lock:
            try: self.t.unregister()
            except Exception: pass
            self.connect()

    def _keepalive(self):
        while True:
            time.sleep(8)
            if time.time() < self.quiet_until: continue
            try: self._do(lambda t: t.wake())
            except Exception as e: log("keep-awake failed:", e)

    # keys: "tab", "shift+tab", "enter", "space", "down", "back", "meta+i", ...
    def keys(self, *names, gap=0.4):
        for n in names:
            def press(t, n=n):
                if n in aoa.CONSUMER:
                    t.consumer(aoa.CONSUMER[n]); return
                parts = n.split("+"); m = sum(aoa.MOD[p] for p in parts[:-1]); k = parts[-1]
                t.key(m, aoa.KEYS[k] if k in aoa.KEYS else aoa.char(k)[1])
            self._do(press); time.sleep(gap)

    def type(self, text):
        for c in text:
            self._do(lambda t, c=c: t.key(*aoa.char(c)))
            time.sleep(0.05)

    def goto(self, x, y):
        def move(t):
            t.rel_home(); time.sleep(0.2)
            for axis, total in ((0, x), (1, y)):          # one axis at a time, constant speed
                n = int(round(total / GAIN))
                while n > 0:
                    d = min(STEP, n); n -= d
                    t.rel(0, d if axis == 0 else 0, d if axis == 1 else 0); time.sleep(PAUSE)
        self._do(move); time.sleep(0.3)

    def click(self, xy=None, times=1, gap=0.5):
        if xy: self.goto(*xy)
        for i in range(times):
            self._do(lambda t: (t.rel(1, 0, 0), time.sleep(0.06), t.rel(0, 0, 0)))
            time.sleep(gap)

    def wheel(self, xy, clicks):                       # negative = scroll down
        self.goto(*xy)
        for _ in range(abs(clicks)):
            self._do(lambda t: t.send(aoa.REL, [0, 0, 0, (1 if clicks > 0 else -1) & 255]))
            time.sleep(0.06)
        time.sleep(0.8)


def wait(s, why=""):
    if why: log(f"  waiting {s:g}s {why}")
    time.sleep(s)


def adb_state():
    out = subprocess.run(["adb", "devices"], capture_output=True, text=True).stdout
    for line in out.splitlines()[1:]:
        if "\t" in line: return line.split("\t")[1].strip()
    return ""


def adb_works():
    """True once adb can run commands. (A fresh Samsung in its setup wizard is listed by
    `adb devices` as "device" but refuses every command with "error: closed".)"""
    r = subprocess.run(["adb", "shell", "echo", "ok"], capture_output=True, text=True, timeout=20)
    return r.stdout.strip() == "ok"


# ---- the steps ---------------------------------------------------------------------------------
# All mouse clicks at fixed positions: the wizard's buttons sit in the same place on every tablet,
# while keyboard focus depends on what came before (a keyboard replay went astray on a fresh tablet).

def welcome(p):
    """First page: language English (United States), then Start."""
    p.click(LANGUAGE); wait(2)
    p.wheel(LANGUAGE, LANG_SCROLL); wait(1)                      # one click = one row
    p.click(ENGLISH_US); wait(1)
    p.click(LANG_OK); wait(3)
    p.click(START); wait(6, "for the terms page")


def terms(p):
    """For your review: licence + privacy ticked, Samsung diagnostic data off, Agree."""
    p.click(EULA); wait(1)
    p.click(PRIVACY); wait(1)
    p.click(BOTTOM_RIGHT); wait(14, "for Easy setup")


def easy_setup(p):
    """Easy setup with another device? -> Set up manually."""
    p.click(SET_UP_MANUALLY); wait(12, "for the Wi-Fi list")


def wifi(p):
    """Wi-Fi: Skip (setup-bengle-tablet.sh joins Wi-Fi over adb later), then Skip in the dialog."""
    p.click(BOTTOM_RIGHT); wait(4)
    p.click(WIFI_SKIP_DIALOG); wait(9, "for Date & time")


def date_time(p):
    """Date & time: Next."""
    p.click(BOTTOM_RIGHT); wait(9, "for Protect your tablet")


def protect(p):
    """Protect your tablet: Skip, then Skip anyway (no screen lock)."""
    p.click(BOTTOM_RIGHT); wait(4)
    p.click(PROTECT_SKIP_ANYWAY); wait(10, "for Google services")


def google(p):
    """Google services: location and scanning stay on (Bluetooth scale/DE1), usage and
    diagnostic data off, Accept."""
    p.click(BOTTOM_RIGHT); wait(5)                               # More
    p.click(GOOGLE_DIAGNOSTICS); wait(3)                         # usage & diagnostics off
    p.click(BOTTOM_RIGHT); wait(5)                               # More: now it says Accept
    p.click(BOTTOM_RIGHT); wait(10, "for Samsung services")      # Accept


def samsung(p):
    """Samsung services: Auto Blocker off (it blocks USB commands), Customization Service off,
    Personal data intelligence off, Agree."""
    for xy in SAMSUNG_TICKS:
        p.click(xy); wait(2)
    p.click(BOTTOM_RIGHT); wait(9)                               # More (slow to scroll)
    p.click(BOTTOM_RIGHT); wait(10, "for Display mode")          # Agree


def display(p):
    """Display mode: Light (already selected), Next."""
    p.click(BOTTOM_RIGHT); wait(22, "for 'You're all set up'")


def done(p):
    """You're all set up: Home. The tablet drops off USB and comes back here."""
    p.quiet(20)                                                  # don't poke USB while it switches
    p.click(HOME_BUTTON); wait(20, "for the tablet to come back on USB")
    p.reconnect()


def settings(p):
    """Settings > About tablet > Software information > Build number x8 (Developer options)."""
    # Only the bottom of the left list is used: scrolled to the end, its last rows sit in fixed
    # places. (Rows reached by scrolling down from the top drift, because the big "Settings"
    # header absorbs part of the scroll.) No lock screen step: the keep-awake taps stop the screen
    # sleeping, Stay awake takes over below, and setup-bengle-tablet.sh turns the lock off.
    p.keys("meta+i"); wait(5, "for Settings")
    p.click(PANE_GAP); wait(2)        # closes the "Show multiple apps together" hint if it's up
    p.wheel(LEFT_PANE, -40); wait(3)                             # left list to the bottom
    p.click(LAST_LEFT_ROW); wait(3)                              # About tablet
    p.click(SOFTWARE_INFO); wait(3)
    p.click(BUILD_NUMBER, times=8, gap=0.45); wait(2)
    p.click(DIALOG_OK); wait(3)                                  # "Allow development settings?"


def usb_debugging(p):
    """Developer options: Stay awake on, USB debugging on, then Always allow + Allow for this Mac."""
    p.wheel(LEFT_PANE, -40); wait(3)                             # Developer options is now last
    p.click(LAST_LEFT_ROW); wait(4)
    p.click(STAY_AWAKE); wait(2)                                 # screen stays on while charging
    p.wheel(RIGHT_PANE, -DEV_SCROLL); wait(4)                    # the list keeps gliding a while
    p.click(USB_DEBUG_ROW); wait(3)
    p.click(DIALOG_OK); wait(3)
    for _ in range(20):                                          # the RSA prompt follows adb
        if adb_state() == "unauthorized": break
        time.sleep(1)
    wait(6, "for the 'charging only' notice to clear")
    p.click(RSA_ALWAYS); wait(1.5)
    p.click(RSA_ALLOW); wait(5)


STEPS = [welcome, terms, easy_setup, wifi, date_time, protect, google, samsung, display, done,
         settings, usb_debugging]


def calibrate():
    """Print where the pointer lands for a few targets (needs adb): tune GAIN until they match."""
    p = Pad()
    for x, y in ((400, 300), (1500, 300), (400, 1000), (1500, 1000)):
        p.goto(x, y); wait(0.5)
        out = subprocess.run(["adb", "shell", "dumpsys", "input"], capture_output=True, text=True).stdout
        pos = [l.strip() for l in out.splitlines() if "Position" in l]
        log(f"target {x},{y} ->", pos[:2])


def main():
    args = sys.argv[1:]
    if "--list" in args:
        for s in STEPS: print(f"{s.__name__:14} {s.__doc__.splitlines()[0]}")
        return
    if "--calibrate" in args:
        return calibrate()
    start = 0
    if "--from" in args:
        name = args[args.index("--from") + 1]
        start = [s.__name__ for s in STEPS].index(name)
    if adb_works():
        log("adb already works on this tablet: nothing to click through")
    else:
        p = Pad()
        p._do(lambda t: t.wake()); wait(1); p._do(lambda t: t.wake()); wait(2)   # screen on
        gate = "/tmp/clickthrough-next" if "--test" in args else None   # test: pause per step
        if gate:
            if os.path.exists(gate): os.remove(gate)
            os.mkfifo(gate)
        for s in STEPS[start:]:
            if gate:
                log(f"   next: {s.__name__} (echo go > {gate})")
                with open(gate) as f: f.read()
            log(f"== {s.__name__}: {s.__doc__.splitlines()[0]}")
            s(p)
        if not adb_works():
            sys.exit("USB debugging didn't come up (adb: %s). Watch the tablet, fix the step, "
                     "resume with --from <step>." % (adb_state() or "no device"))
        log("adb works: USB debugging is on and this Mac is allowed")
        try: p.t.unregister()
        except Exception: pass
    if "--no-setup" not in args:
        os.execvp("bash", ["bash", os.path.join(HERE, "setup-bengle-tablet.sh")])


if __name__ == "__main__":
    main()
