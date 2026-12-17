#!/usr/bin/env python3
"""Leave only Decaid and Decent Help on a Samsung One UI home screen (Galaxy Tab A9+, One UI 8).

    ./tidy-home.py SERIAL

One UI has no adb command for home-screen layout, so this drives the launcher like a person:
  1. every icon, folder or widget on every home page and in the dock:
     long-press it, tap "Remove" in the popup (the app stays installed); empty pages disappear;
  2. drag Decaid and Decent Help from the app list to the middle of page 1, side by side;
  3. in the page editor: media page (Google Discover) off, empty pages deleted.
Items are found by name through uiautomator, not by fixed coordinates. Re-running is harmless.
"""
import re, subprocess, sys, time
import xml.etree.ElementTree as ET

SERIAL = sys.argv[1] if len(sys.argv) > 1 else None
KEEP = ("Decaid", "Decent Help")
POSITIONS = {"Decaid": (330, 302), "Decent Help": (330, 882)}   # icon centres on the 1920x1200 screen
LAUNCHER = "com.sec.android.app.launcher"

def adb(*args, check=True):
    cmd = ["adb"] + (["-s", SERIAL] if SERIAL else []) + list(args)
    return subprocess.run(cmd, capture_output=True, text=True, check=check).stdout

def sh(*args):
    return adb("shell", *args)

def dump():
    """The current screen as an XML tree. uiautomator fails while things animate, so retry."""
    for _ in range(8):
        out = sh("uiautomator dump --compressed /sdcard/ui.xml 2>&1")
        if "dumped" in out:
            xml = adb("exec-out", "cat", "/sdcard/ui.xml")
            return ET.fromstring(xml[xml.index("<"):])
        time.sleep(0.8)
    raise RuntimeError("uiautomator could not read the screen")

def bounds(n):
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
    return x1, y1, x2, y2

def centre(n):
    x1, y1, x2, y2 = bounds(n)
    return (x1 + x2) // 2, (y1 + y2) // 2

def label(n):
    return n.get("content-desc") or n.get("text") or ""

def app_name(n):
    """The app's name without a badge: "Settings, 1 notification" -> "Settings"."""
    return label(n).split(",")[0].strip()

def kept(n):
    return label(n).split(",")[0].strip() in KEEP

def home():
    sh("input keyevent HOME"); time.sleep(0.6)
    sh("input keyevent HOME"); time.sleep(1.2)   # second press returns to the default page

def long_press(x, y, ms=1200):
    sh(f"input swipe {x} {y} {x+1} {y+1} {ms}"); time.sleep(1.4)

def home_items(root):
    """Icons, folders and widgets on the current home page and in the dock."""
    items = []
    for n in root.iter("node"):
        if n.get("package") != LAUNCHER or n.get("long-clickable") != "true":
            continue
        rid = n.get("resource-id", "")
        is_icon = rid.endswith(("/icon", "/folder_icon_view"))
        is_widget = any(c.get("class", "").endswith("AppWidgetHostView") for c in n.iter("node"))
        if is_icon or is_widget:
            items.append(n)
    return items

def tap_menu(root, *names):
    # Match the visible text, or the accessibility label before its ", Button" suffix.
    for n in root.iter("node"):
        if (n.get("text") or "") in names or (n.get("content-desc") or "").split(",")[0] in names:
            x, y = centre(n); sh(f"input tap {x} {y}"); time.sleep(1.2)
            return True
    return False

def page_count(root):
    for n in root.iter("node"):
        m = re.search(r"Page \d+ of (\d+)", n.get("content-desc", ""))
        if m:
            return int(m.group(1))
    return 1

def clear_page():
    """Remove every icon, folder and widget from the page on screen. Returns the names it couldn't remove."""
    stuck = set()
    for _ in range(40):
        root = dump()
        todo = [n for n in home_items(root) if label(n) not in stuck]
        if not todo:
            return stuck
        n = todo[0]
        name = label(n) or "widget"
        removed = False
        for attempt in range(2):                  # the popup is sometimes slow to show "Remove"
            long_press(*centre(n), 1200 + 600 * attempt)
            if tap_menu(dump(), "Remove", "Remove from Home"):
                removed = True; break
            sh("input keyevent BACK"); time.sleep(0.8)
        if removed:
            print(f"   - removed {name}")
        else:
            print(f"   ! no Remove option for {name}")
            stuck.add(label(n))
    return stuck

def clear_all_pages():
    """Empty every home page and the dock. One UI deletes a page once it is empty."""
    stuck = set()
    for _ in range(8):
        home()
        stuck |= clear_page()
        if page_count(dump()) <= 1:
            break
        sh("input swipe 1700 500 200 500 250"); time.sleep(1.2)   # next page to the right
        stuck |= clear_page()
    return stuck

def find_on_home(name):
    for n in home_items(dump()):
        if label(n).split(",")[0].strip() == name:
            return n
    return None

def open_app_list():
    for _ in range(3):
        home()
        sh("input swipe 960 1000 960 250 300"); time.sleep(2)     # swipe up: app list
        root = dump()
        if any(app_name(n) == "Settings" for n in root.iter("node")):
            return root
    return None

def drag_from_app_list(name, x, y):
    """Long-press the app in the app list and drag it onto the home screen at (x, y)."""
    root = open_app_list()
    node = next((n for n in (root.iter("node") if root is not None else [])
                 if app_name(n) == name and n.get("package") == LAUNCHER), None)
    if node is None:
        print(f"   ! {name} not found in the app list"); home(); return False
    x1, y1 = centre(node)
    sh(f"input motionevent DOWN {x1} {y1}"); time.sleep(1.4)        # hold: the app list gives way to the home screen
    sh(f"input motionevent MOVE {x1 + 40} {y1 + 40}"); time.sleep(1.2)
    for i in range(1, 11):
        sh(f"input motionevent MOVE {x1 + 40 + (x - x1 - 40)*i//10} {y1 + 40 + (y - y1 - 40)*i//10}"); time.sleep(0.06)
    time.sleep(1.0); sh(f"input motionevent UP {x} {y}"); time.sleep(1.8)
    home(); time.sleep(1.5)
    print(f"   + {name} dragged to the home screen"); return True

def by_id(root, rid):
    return next((n for n in root.iter("node") if n.get("resource-id", "").endswith("/" + rid)), None)

def edit_mode():
    """Long-press empty wallpaper: the launcher's page editor."""
    home(); long_press(250, 1000, 1300)
    return dump()

def centred_card_has_apps(root):
    """In the page editor: does the page card in the middle of the screen hold any icon?"""
    for n in root.iter("node"):
        if n.get("package") == LAUNCHER and (n.get("text") or "").strip() and n.get("resource-id", "").endswith(("/icon", "/folder_icon_view")):
            x1, _, x2, _ = bounds(n)
            if x1 < 960 < x2 or 500 < (x1 + x2) // 2 < 1420:
                return True
    return False

def centred_trash(root):
    for n in root.iter("node"):
        if n.get("resource-id", "").endswith("/delete_page_layout"):
            x1, _, x2, _ = bounds(n)
            if x1 < 960 < x2:
                return n
    return None

def tidy_pages():
    """In the page editor: switch off the media page (Google Discover) and delete empty pages.
    A page is deleted only if its card is the one in the middle and shows no icon."""
    root = edit_mode()
    # Media page switch: the first tap only brings its card to the middle; then tap the toggle itself
    # (right-hand end of the switch row) and check that it reads off.
    for _ in range(4):
        sw = by_id(root, "minus_one_switch")
        if sw is None or sw.get("checked") != "true":
            break
        x1, y1, x2, y2 = bounds(sw)
        if not (x1 < 960 < x2):
            sh("input tap %d %d" % centre(sw))                  # card off to the side: centre it
        else:
            sh("input tap %d %d" % (x2 - 28, (y1 + y2) // 2))    # the toggle
        time.sleep(1.4); root = dump()
    sw = by_id(root, "minus_one_switch")
    if sw is not None and sw.get("checked") == "true":
        print("   ! media page (Google Discover) still on")
    else:
        print("   - media page (Google Discover) off")
    for _ in range(6):
        home(); root = dump()
        if page_count(root) <= 1:
            break
        root = edit_mode()
        sh("input swipe 1700 500 300 500 300"); time.sleep(1.5)   # last page card into the middle
        root = dump()
        trash = centred_trash(root)
        if trash is None or centred_card_has_apps(root):
            print("   ! extra page isn't empty; left it"); break
        sh("input tap %d %d" % centre(trash)); time.sleep(1.2)
        tap_menu(dump(), "Delete", "Remove"); time.sleep(1)    # confirmation, if One UI asks
        print("   - empty page deleted")
    home()

def drawer_items(root):
    """Icons and folders on the app list's first page (cells are 180 px wide), in screen order."""
    items = []
    for n in root.iter("node"):
        t = n.get("text") or ""
        if not t or t == "Search" or n.get("package") != LAUNCHER:
            continue
        x1, y1, x2, y2 = bounds(n)
        if 150 <= x2 - x1 <= 200 and 80 < y1 and y2 < 1000:
            items.append((y1 // 100, x1, t, n))
    return [(t, n) for _, _, t, n in sorted(items, key=lambda i: (i[0], i[1]))]

def drag(x, y, tx, ty):
    sh(f"input motionevent DOWN {x} {y}"); time.sleep(1.0)
    for i in range(1, 11):
        sh(f"input motionevent MOVE {x + (tx-x)*i//10} {y + (ty-y)*i//10}"); time.sleep(0.06)
    time.sleep(1.5); sh(f"input motionevent MOVE {tx+2} {ty+2}"); time.sleep(1.0)
    sh(f"input motionevent UP {tx} {ty}"); time.sleep(1.5)

def tidy_drawer():
    """App list: dissolve the Samsung/Google folders, drop icons of removed apps and Play's queued
    "Pending…" installs, then put Decaid first and Decent Help second."""
    print("   tidying the app list")
    root = open_app_list()
    if root is None:
        print("   ! couldn't open the app list"); return False
    real = set()                                   # installed apps: leave alone
    for _ in range(40):
        todo = [(t, n) for t, n in drawer_items(root) if t not in real]
        if not todo:
            break
        t, n = todo[0]
        long_press(*centre(n))
        menu = {(m.get("content-desc") or m.get("text") or "").split(",")[0] for m in dump().iter("node")}
        if t == "Pending…" and "Uninstall" in menu:          # cancels Play's queued install
            tap_menu(dump(), "Uninstall"); time.sleep(1.5); tap_menu(dump(), "OK"); time.sleep(2)
            print("   - cancelled a queued install")
        elif "Delete" in menu:                               # a folder; its apps stay in the list
            tap_menu(dump(), "Delete"); time.sleep(1.2); tap_menu(dump(), "Delete"); time.sleep(1.5)
            print(f"   - dissolved the {t} folder")
        elif "Remove" in menu:                               # icon of an app that was removed
            tap_menu(dump(), "Remove"); time.sleep(1.2)
            print(f"   - removed leftover icon {t}")
        else:
            real.add(t); sh("input keyevent BACK"); time.sleep(0.8)
        root = dump()
    # Order: drop each one on the left edge of its target cell (dropping on an icon makes a folder).
    for slot, name in enumerate(("Decaid", "Decent Help")):
        items = drawer_items(dump())
        names = [t for t, _ in items]
        if name not in names or names.index(name) == slot:
            continue
        x1, y1, _, y2 = bounds(items[slot][1])
        drag(*centre(dict(items)[name]), x1 + 10, (y1 + y2) // 2)
    names = [t for t, _ in drawer_items(dump())]
    print(f"   app list: {', '.join(names)}")
    return names[:2] == ["Decaid", "Decent Help"] and "Pending…" not in names

def main():
    print("   clearing the home screen and dock")
    clear_all_pages()
    # John's layout (2026-12-16), left of the espresso machine in the wallpaper: Decaid in the
    # second grid row, Decent Help in the fifth (cells are 180x145 px; icon cell centres measured).
    for name, (x, y) in POSITIONS.items():
        drag_from_app_list(name, x, y)
    tidy_pages()
    drawer_ok = tidy_drawer()
    home(); time.sleep(1)
    root = dump()
    items = [label(n).split(",")[0].strip() for n in home_items(root)]
    pages = page_count(root)
    print(f"   home screen now: {', '.join(items) or 'nothing'} ({pages} page{'s' if pages > 1 else ''})")
    placed = {label(n).split(",")[0].strip(): centre(n) for n in home_items(root)}
    off = [k for k, (x, y) in POSITIONS.items() if k in placed and (abs(placed[k][0]-x) > 60 or abs(placed[k][1]-y) > 60)]
    if off:
        print(f"   ! not where planned: {', '.join(off)}")
    return 0 if sorted(items) == sorted(KEEP) and pages == 1 and not off and drawer_ok else 1

if __name__ == "__main__":
    sys.exit(main())
