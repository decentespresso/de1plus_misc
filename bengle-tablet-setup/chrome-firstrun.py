#!/usr/bin/env python3
"""Get Chrome past its first-run screens, so Decent Help opens a page straight away.

    ./chrome-firstrun.py SERIAL

Opens Chrome and taps, by their text (Chrome 14x, English, 2026-12-16):
  "Make Chrome your own"          -> Use without an account
  "Chrome notifications ..."      -> No thanks
  (search-engine choice, if shown) -> Google, then Set as default
until Chrome's normal browser screen shows. Works with Wi-Fi off. Re-running is harmless.
"""
import re, subprocess, sys, time

SERIAL = sys.argv[1]
# New-tab tiles, in order. Chrome 139 can't add tiles by hand: they come from the most-visited
# history, labelled with each page's <title>, and addresses typed into the address bar count most.
# Pages that redirect to the same place merge into one tile. Needs Wi-Fi.
TILES = ["decentespresso.com", "decentespresso.com/support", "decentespresso.com/help", "decentespresso.com/contact"]
ANSWERS = ["Use without an account", "No thanks", "No, thanks", "Got it", "Google", "Set as default", "Continue", "More"]   # "More" scrolls a long prompt to its buttons
DONE = ("Customize and control Google Chrome", "Signed out. Opens options to sign in.")

def adb(*a):
    return subprocess.run(["adb", "-s", SERIAL, *a], capture_output=True, text=True).stdout

def screen():
    if "dumped" not in adb("shell", "uiautomator dump --compressed /sdcard/ui.xml 2>&1"):
        return []
    xml = adb("exec-out", "cat", "/sdcard/ui.xml")
    out = []
    for m in re.finditer(r'<node [^>]*?text="([^"]*)"[^>]*?content-desc="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml):
        t, d, x1, y1, x2, y2 = m.group(1), m.group(2), *map(int, m.groups()[2:])
        out.append((t, d, ((x1 + x2) // 2, (y1 + y2) // 2)))
    return out

def tap_id(rid):
    adb("shell", "uiautomator dump --compressed /sdcard/ui.xml")
    m = re.search(r'resource-id="com.android.chrome:id/%s"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"' % rid,
                  adb("exec-out", "cat", "/sdcard/ui.xml"))
    if m:
        x1, y1, x2, y2 = map(int, m.groups()); adb("shell", f"input tap {(x1+x2)//2} {(y1+y2)//2}")
    return m is not None

def tap_text(nodes, text):
    hit = next(((x, y) for t, _, (x, y) in nodes if t == text), None)
    if hit:
        adb("shell", f"input tap {hit[0]} {hit[1]}")
    return hit is not None

def clear_tiles(keep="decentespresso.com"):
    """Remove Chrome's default shortcut tiles (Facebook, YouTube, Amazon...) from the new-tab page.
    Each tile is labelled "Name: host"; long-press it and tap Remove."""
    removed = 0
    for _ in range(16):
        tiles = [(d, xy) for _, d, xy in screen()
                 if re.match(r"^[^:]+: \S+\.\S+$", d) and not (keep and d.endswith(": " + keep))]
        if not tiles:
            break
        d, (x, y) = tiles[0]
        adb("shell", f"input swipe {x} {y} {x+1} {y+1} 1000"); time.sleep(1.3)
        if tap_text(screen(), "Remove"):
            removed += 1; time.sleep(1.5)
        else:
            adb("shell", "input keyevent BACK"); time.sleep(1); break
    print(f"   ✓ removed {removed} default shortcut tiles from Chrome's new-tab page")

def tidy_new_tab():
    """New-tab page: decline Chrome's cards ("View tabs in your app list"...), remove the default
    tiles, switch off the Discover news feed."""
    adb("shell", "input keycombination 113 48"); time.sleep(6)   # Ctrl+T: new tab (cards load a few s later)
    for _ in range(4):                                   # one card at a time; each "No thanks" removes one
        if not tap_text(screen(), "No thanks"):
            break
        print("   Chrome: No thanks"); time.sleep(1.5)
    clear_tiles()
    decline_prompts()
    # Discover news feed off: pencil button (bottom right) > Discover feed > switch.
    adb("shell", "input tap 1866 1074"); time.sleep(2)
    if tap_text(screen(), "Discover feed"):
        time.sleep(1.5)
        adb("shell", "uiautomator dump --compressed /sdcard/ui.xml")
        m = re.search(r'class="android.widget.Switch"[^>]*?checked="(true|false)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',
                      adb("exec-out", "cat", "/sdcard/ui.xml"))
        if m and m.group(1) == "true":
            x1, y1, x2, y2 = map(int, m.groups()[1:]); adb("shell", f"input tap {(x1+x2)//2} {(y1+y2)//2}"); time.sleep(1)
        print("   ✓ Discover feed off")
        adb("shell", "input keyevent BACK"); time.sleep(0.8)
    adb("shell", "input keyevent BACK"); time.sleep(1)
    tiles = [d.split(":")[0][:30] for _, d, _ in screen() if d.endswith(": decentespresso.com")]
    print(f"   ✓ Chrome tiles: {', '.join(tiles) or 'none'}")

def decline_prompts():
    """Chrome keeps adding one-off prompts (ad privacy, app-list tabs...): expand and decline them."""
    for _ in range(6):
        n = screen()
        if tap_text(n, "More"):
            time.sleep(1); continue
        if any(tap_text(n, t) for t in ("No thanks", "Got it")):
            print("   Chrome: declined a prompt"); time.sleep(1.5); continue
        break

def live(url):
    """True if the page exists (a 404 would become a "Page not found" tile)."""
    import urllib.request, urllib.error
    try:
        return urllib.request.urlopen("https://" + url, timeout=10).status == 200
    except (urllib.error.URLError, OSError):
        return False

def build_tiles():
    """Type each address a decreasing number of times, so the tiles come out in TILES order."""
    if "1 received" not in adb("shell", "ping -c1 -W3 decentespresso.com"):
        print("   ! no internet: skipped the Decent tiles in Chrome"); return
    tiles = [u for u in TILES if live(u)]
    for u in TILES:
        if u not in tiles:
            print(f"   ! {u} doesn't exist yet: no tile for it")
    for rank, url in enumerate(tiles):
        for _ in range(len(tiles) - rank):
            if not tap_id("url_bar"):                            # Ctrl+L doesn't work in Chrome 139
                tap_id("search_box_text")
            time.sleep(1)
            adb("shell", f"input text {url}"); adb("shell", "input keyevent ENTER"); time.sleep(5)
            decline_prompts()
    for _ in range(30):                                          # close every tab (Ctrl+W)...
        adb("shell", "input keycombination 113 51"); time.sleep(0.4)
    adb("shell", "am force-stop com.android.chrome")             # ...restart so the tiles rebuild
    adb("shell", "monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1"); time.sleep(5)
    decline_prompts()

def main():
    for attempt in range(2):                     # a busy tablet can be slow: one restart of Chrome
        if first_run():
            return 0
        print("   (Chrome's first-run screens are slow: restarting Chrome)")
        adb("shell", "am force-stop com.android.chrome"); time.sleep(2)
    print("   ! Chrome's first-run screens didn't finish")
    adb("shell", "input keyevent HOME")
    return 1

def first_run():
    adb("shell", "monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1")
    time.sleep(5)
    for _ in range(30):
        nodes = screen()
        if any(t == "Open in Incognito tab" for t, _, _ in nodes):   # a tile's menu left open: close it
            adb("shell", "input keyevent BACK"); time.sleep(1); continue
        if any(d in DONE for _, d, _ in nodes):
            print("   ✓ Chrome set up (no account, notifications off)")
            build_tiles()
            tidy_new_tab()
            adb("shell", "input keyevent HOME")
            return True
        for answer in ANSWERS:
            hit = next(((x, y) for t, _, (x, y) in nodes if t == answer), None)
            if hit:
                adb("shell", f"input tap {hit[0]} {hit[1]}"); print(f"   Chrome: {answer}"); break
        time.sleep(3)
    return False

if __name__ == "__main__":
    sys.exit(main())
