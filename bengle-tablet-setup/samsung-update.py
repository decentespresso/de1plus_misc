#!/usr/bin/env python3
"""Install every pending Samsung OS update on a Galaxy tablet, unattended.

    ./samsung-update.py SERIAL [--max-minutes 90]

Opens Settings > Software update, taps "Download and install", waits for the download, taps
"Install now", waits for the reboot, and repeats until Samsung says the software is up to date.
Buttons are found by their text through uiautomator (One UI 8, English).
Needs Wi-Fi on the tablet. Exit code 0 = up to date, 1 = gave up (see the message).
"""
import re, subprocess, sys, time

SERIAL = sys.argv[1]
MAX_MIN = int(sys.argv[sys.argv.index("--max-minutes") + 1]) if "--max-minutes" in sys.argv else 90
OPEN = "com.android.settings/.Settings$SoftwareUpdateSettingLaunchActivity"

def adb(*a, check=False, timeout=60):
    return subprocess.run(["adb", "-s", SERIAL, *a], capture_output=True, text=True,
                          check=check, timeout=timeout).stdout

def sh(cmd):
    return adb("shell", cmd)

def screen():
    """[(text, (x, y))] of every labelled node on screen, or [] if it can't be read right now."""
    out = sh("uiautomator dump --compressed /sdcard/ui.xml 2>&1")
    if "dumped" not in out:
        return []
    xml = adb("exec-out", "cat", "/sdcard/ui.xml")
    nodes = []
    for m in re.finditer(r'<node [^>]*?text="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml):
        t, x1, y1, x2, y2 = m.group(1), *map(int, m.groups()[1:])
        if t:
            nodes.append((t, ((x1 + x2) // 2, (y1 + y2) // 2)))
    return nodes

def tap(nodes, label):
    for t, (x, y) in nodes:
        if t == label:
            sh(f"input tap {x} {y}")
            return True
    return False

def build():
    return sh("getprop ro.build.display.id").strip()

def wait_boot():
    adb("wait-for-device", timeout=1800)
    while sh("getprop sys.boot_completed").strip() != "1":
        time.sleep(3)
    time.sleep(20)                       # let Settings and the updater settle after boot
    sh("svc power stayon true"); sh("input keyevent WAKEUP"); sh("wm dismiss-keyguard")

def open_update_page():
    sh("input keyevent WAKEUP"); sh("wm dismiss-keyguard")
    sh(f"am start -n '{OPEN}'"); time.sleep(3)
    for _ in range(5):
        if tap(screen(), "Download and install"):
            return True
        time.sleep(2)
    return False

def main():
    start = time.time(); installs = 0
    print(f"   build {build()}")
    if not open_update_page():
        print("   ! couldn't find 'Download and install' in Settings > Software update"); return 1
    last = ""; last_check = time.time()
    while time.time() - start < MAX_MIN * 60:
        time.sleep(5)
        nodes = screen(); texts = " | ".join(t for t, _ in nodes)
        # "software is up to date", not the release notes' "keep your device up to date"
        if re.search(r"software is up to date", texts, re.I):
            print(f"   ✓ software is up to date (build {build()}, {installs} update(s) installed)")
            return 0
        if tap(nodes, "Install now"):
            before = build(); installs += 1
            print(f"   installing update {installs}: the tablet restarts, this takes several minutes")
            time.sleep(60); wait_boot()
            print(f"   rebooted: {before} -> {build()}")
            if not open_update_page():
                print("   ! couldn't reopen Software update after the reboot"); return 1
            continue
        # Back on the main Software update page (e.g. after an "update installed" note): check again.
        if any(t == "Download and install" for t, _ in nodes) and time.time() - last_check > 30:
            tap(nodes, "Download and install"); last_check = time.time(); print("   checking for more updates")
            continue
        for label in ("Download", "Resume", "Retry", "OK"):
            if tap(nodes, label):
                print(f"   tapped {label}"); break
        m = re.search(r"(\d+)%", texts)
        state = f"downloading {m.group(1)}%" if m else ("checking" if "Checking" in texts else "")
        if state and state != last:
            print(f"   {state}"); last = state
    print(f"   ! gave up after {MAX_MIN} min; last screen: {texts[:200]}")
    return 1

if __name__ == "__main__":
    sys.exit(main())
