# Setting up a Bengle tablet automatically: everything we learned

This is a briefing for anyone (and their AI) who wants to rebuild or extend Decent's unattended
setup of the Samsung tablets we ship with the Bengle. It covers the goal, the method, every
setting and why, and the traps we hit. Written December 2026, Samsung Galaxy Tab A9+ (SM-X210),
One UI 8, Android 16.

## The goal

We set up 2,000–3,000 tablets a year. Each one must end up:

- on the latest Samsung OS,
- with the latest stable Decaid (our app for the Bengle) and a "Decent Help" icon that opens
  https://decentespresso.com/help in Chrome,
- with the Bengle wallpaper and nothing else on the home screen,
- free of bloatware, and
- **unmanaged**: the customer owns a normal tablet afterwards. No device management, no Samsung
  or Google enrolment.

And it must be hands-off: plug a factory-fresh tablet into a Mac, walk away, come back to a
finished tablet.

## Routes we rejected, and why

| Route | Why not |
|---|---|
| Samsung Knox Mobile Enrollment / Knox Configure | Costs money per device. |
| QR-code provisioning with our own "device owner" app | Google blocks custom device-owner apps on certified devices from Android 15 on ("something went wrong" at the end). Tested twice. |
| Google Android Management API (free EMM) | Its terms forbid using it to manage devices for your own company's customers, and the tablet would stay managed. |
| A Raspberry Pi pretending to be a keyboard (USB gadget mode) | A Pi 5 can't run on the power the tablet's USB-C port supplies, so it browns out. |
| Robot finger / tapping machines | Expensive and slow; unnecessary once the keyboard trick works. |

## The route that works

Two stages, both from a Mac over the plain USB-C cable:

1. **Before USB debugging exists** (Samsung's setup screens, then turning on Developer options
   and USB debugging), the Mac pretends to be a **USB keyboard and mouse** using Android's
   built-in *Android Open Accessory 2.0* (AOA2) protocol. Any Android device supports it, no app
   or permission needed. The Mac sends HID reports over the cable, and the tablet treats them as
   a real keyboard and mouse. Script: `clickthrough.py` (uses `aoa-hid.py`; Python + pyusb + libusb).
2. **Once USB debugging is on**, everything else is done with `adb` (Android's debug bridge):
   `setup-bengle-tablet.sh`, with helpers `samsung-update.py`, `chrome-firstrun.py` and
   `tidy-home.py`. These find buttons by their text through `uiautomator`, not by position.

The Mac can't see the screen in stage 1. Every step there is a fixed click at a position we
measured on this model, followed by a generous wait.

### AOA2 HID: the details that matter

- AOA control requests: 51 = GET_PROTOCOL (must return ≥ 2), 54 = REGISTER_HID, 56 =
  SET_HID_REPORT_DESC, 57 = SEND_HID_EVENT. Register three devices: a boot keyboard, a
  **relative** mouse (Android ignores absolute pointers and touch digitisers sent this way), and
  a consumer-control device (Home 0x223, Back 0x224).
- **Mouse accuracy:** Android accelerates fast mouse moves, so big jumps land in unpredictable
  places. What works: slam the pointer to the top-left corner (many large negative moves), then
  move one axis at a time in steps of 4 units every 12 ms. That speed has a constant gain of
  **2.0414 screen pixels per unit** on this tablet (screen 1920×1200 in landscape). Clicks then
  land within a pixel or two.
- **Keep the screen awake** with a lone Ctrl tap every 8 seconds. Never use a lone Shift tap:
  on Samsung it switches the hardware keyboard layout (we got Chinese). Mouse moves don't
  count as activity.
- **Don't rely on keyboard focus.** Tab-key navigation replays that worked once went astray on
  the next fresh tablet: focus is invisible and depends on history. Use mouse clicks at
  measured positions. The wizard's buttons sit in the same place on every tablet.
- Avoid Esc in Settings: it raises a "use Esc as Back?" popup.
- Measuring positions: once adb works, `adb exec-out screencap -p` includes the mouse pointer,
  so you can check exactly where a click lands. Before adb, we used a webcam pointed at the
  screen plus a 4-point perspective transform from camera pixels to screen pixels.

### Stage 1, step by step (Samsung setup wizard, One UI 8)

All positions are landscape screen pixels. "Bottom-right" (1708, 1046) is the wizard's
Next/Agree/Skip/More/Accept button on every page.

1. Welcome: language selector (955, 814), scroll down 13 wheel clicks, English (United States)
   (917, 916), OK (1090, 1116), Start (957, 918).
2. For your review: tick EULA (1050, 283) and Privacy (1051, 480), leave Diagnostic data off,
   Agree (bottom-right). The next page takes ~10 s.
3. Easy setup with another device: Set up manually (1372, 1071).
4. Wi-Fi: Skip (bottom-right), then Skip in the dialog (1145, 1043). Wi-Fi is joined later by
   adb, from a `wifi.conf` file, so the password is never typed on screen.
5. Date & time: Next.
6. Protect your tablet: Skip, then Skip anyway (1074, 1044).
7. Google services: More, switch off "Send usage and diagnostic data" (1711, 431), More, Accept.
8. Samsung services: untick Auto Blocker (1050, 283), Customization Service (1050, 600),
   Personal data intelligence (1051, 824); More (wait ~8 s), Agree.
   **Auto Blocker must be off: it blocks commands over USB.**
9. Display mode: Light is preselected, Next. "You're all set up!" appears after ~20 s.
10. Home (958, 972). The tablet drops off USB and comes back.
11. Settings (Meta+I): one click in the empty gap between the panes (800, 300) to close the
    "Show multiple apps together" hint if it's up. Scroll the left list to the **bottom** (its
    last rows sit in fixed places; rows reached from the top drift because the big header
    absorbs part of the scroll). About tablet = last row (220, 1040), Software information
    (1044, 794), Build number (989, 675) × 8, OK (1506, 1049).
12. Left list to the bottom again: Developer options is now the last row (220, 1040). Stay awake
    on (1786, 668), scroll the right pane 14 clicks, USB debugging (1004, 821), OK (1506, 1049).
13. "Allow USB debugging?": click the "Always allow from this computer" **label** (905, 963)
    (the small circle is easy to miss), then Allow (1092, 1041).

### Stage 2: what the adb script does, and why

| Step | What | Why |
|---|---|---|
| 0 | Joins Wi-Fi from `wifi.conf`. `WIFI_SSID` may be a pattern like `decent*`: every matching network is tried, strongest first | All Decent networks share one password; one may be down |
| 0 | `settings put global adb_allowed_connection_time 0` | See "the clock trap" below |
| 1 | Samsung OS update: opens Software update, taps Download and install / Install now, follows every reboot until up to date | Customers get current security patches, and the update brings a recent Chrome |
| 2 | Removes ~65 apps for the user (`pm uninstall -k --user 0`: reversible, a factory reset restores them) | A clean, single-purpose tablet. List below |
| 3 | Installs the latest stable Decaid from GitHub, checksum-verified | Always the newest release, never a corrupted download |
| 4 | Installs "Decent Help" (a tiny app that opens decentespresso.com/help in Chrome) and sets the Bengle wallpaper (the help app carries it) | Customers find help in one tap |
| 5 | Settings, listed below | |
| 6 | Tidies the home screen: removes every icon and widget except Decaid and Decent Help, turns off the Google Discover page, deletes empty pages, cleans the app list | One UI has no adb command for layout, so this drives the launcher like a person, finding items by name |
| 7 | Forgets our Wi-Fi networks but leaves Wi-Fi on, waits 15 s, reboots, checks they're still gone, opens Decaid | The customer only has to pick their own network |

**Apps removed, and why**

- *Installers that keep adding apps* during the first minutes online: Samsung's regional
  installer (omcagent), Smart Tutor, Galaxy Store. They go first, or removed apps come back.
- *Pointless on a Wi-Fi coffee-machine tablet*: Phone, Contacts, Messages (Samsung and Google),
  Gallery.
- *Partner apps*: Netflix, Spotify, Microsoft Office/Outlook/OneDrive/Link to Windows,
  Facebook, LinkedIn.
- *Google apps a machine tablet doesn't need*: Gmail, YouTube, YouTube Music, Google TV, Photos,
  Drive/Docs, Maps, Meet, Assistant, Google One, Keep, Calendar, News, and the Google app (its
  search bar and Discover feed clutter the home screen).
- *Samsung extras*: Samsung Internet (Chrome is kept instead), Free/TV Plus, Game Launcher and
  game tools, Global Goals, Members, Notes, Voice Recorder, Kids, Calendar, Reminder, Health,
  SmartThings, Tips, AR Zone, Smart Switch, Wearable, Bixby, Routines, Daily Board, Clock,
  Calculator, parental controls, stickers, Weather (its widget).
- *Kept on purpose*: Play Store (customers install what they like), Chrome (Decent Help opens
  in it), Camera (Decaid can use it), My Files (support: copying files in), Settings, Google
  Play services, keyboard, launcher.

**Settings, and why**

- Chrome is the default browser and already past its first-run screens, with no account, every
  prompt declined, Discover off, and new-tab tiles for decentespresso.com pages: so Decent Help
  opens a page straight away.
- Screen stays on while charging (`stay_on_while_plugged_in 3`), 10 minutes on battery: the
  tablet sits on the machine, usually powered.
- No lock screen (`locksettings set-disabled true`): it's a machine display, not a phone.
- Full brightness, adaptive brightness off: kitchens are bright.
- Media and system volume 0: no beeps.
- No recent apps in the dock (`taskbar_recent_apps_enabled 0`): a cleaner screen.
- **Side button long press opens the power-off menu**, not Gemini. Samsung's default launches
  the AI assistant, and power-off is hidden behind Side + Volume down, which nobody remembers.
  Keys (all `global`): `function_key_config_longpress_type 1`,
  `function_key_config_longpress_selected_item long_press_power_off`,
  `function_key_config_longpress_value globalAction/globalAction`,
  `function_key_config_longpress_intent` (a JSON intent for globalAction),
  `power_button_long_press 1`.
- Daily Board off (its app is removed).
- Device and Bluetooth name "Decent Tablet", Bluetooth on (the Bengle connects over Bluetooth).
- Decaid gets "display over other apps", so it can open itself at boot once Decaid supports it.

Left by hand for now: pair with the Bengle in Decaid, then Decaid > Settings > Reset onboarding.
USB debugging stays on, on purpose: support and later re-runs of the script can reach the tablet
without clicking through Settings again.

## Traps we hit (read these first)

- **The clock trap.** Setup skips Wi-Fi, so the tablet's clock is weeks behind when it saves the
  Mac's USB debugging key. When adb joins Wi-Fi the clock jumps forward, the key looks weeks
  unused, and Android (which drops keys unused for 7 days) forgets it at the next reboot. The
  tablet then asks "Allow USB debugging?" again and the script hangs. Fix:
  `adb_allowed_connection_time 0` before joining Wi-Fi.
- **USB after setup.** Pressing Home at "You're all set up" makes the tablet drop off USB and
  come back. On two of five runs it then refused the USB keyboard (I/O error) until it was
  unplugged and replugged; waiting didn't help. The script asks for a replug after 30 s, or
  power-cycles the port itself through a switchable USB hub with `uhubctl` (set the `UHUBCTL`
  environment variable; not yet tested with real hardware).
- **A fresh tablet in the setup wizard** shows as "device" in `adb devices` but refuses every
  command ("error: closed"). Test with `adb shell echo ok`, not `adb devices`.
- **USB tethering** turned on by accident blocks AOA. Turn it off.
- **Settings search is fragile** to click blindly: its icon moves as the header collapses, and
  the first typing raises a Samsung Keyboard permission popup.
- **Settings shows only the right pane** to `uiautomator` in split view. Left-pane positions
  come from screenshots.
- **Notification badges change labels**: "Settings, 1 notification". Match on the name before
  the comma.
- **Factory reset over adb**: `am start -a android.settings.MASTER_CLEAR` is blocked (needs a
  system permission). Going through Settings search > Factory data reset > Reset > Delete all
  with uiautomator taps works.
- **Forgetting Wi-Fi, then rebooting at once, doesn't stick**: Android writes the change to
  storage a few seconds later, so the network was back after the reboot. Wait ~15 s first.
- **Don't edit a bash script while it runs**: bash reads it as it goes.
- **GitHub downloads from a web page**: api.github.com allows cross-site requests, but the final
  release-asset download host does not, so a browser page can't fetch the Decaid APK directly.
  A web version needs a copy on decentespresso.com that allows it, or a file picker.

## The files

| File | What |
|---|---|
| `clickthrough.py` | Stage 1: the USB keyboard/mouse click-through, then runs the adb script. `--list`, `--from STEP`, `--test` (pause per step), `--no-setup` |
| `aoa-hid.py` | AOA2 keyboard/mouse library and command-line tool (`goto X Y`, `gclick X Y`, `wheel N`, `key meta+i`, ...) |
| `aoa-daemon.py` | Live helper for measuring: keeps the keyboard registered, takes commands from a pipe |
| `setup-bengle-tablet.sh` | Stage 2 over adb (steps 0–7 above). `watch-tablets.sh` runs it for every tablet plugged in, in parallel |
| `samsung-update.py`, `chrome-firstrun.py`, `tidy-home.py` | The OS update, Chrome first run and home-screen tidy, driven through uiautomator |
| `help-app/` | The Decent Help app and wallpaper. `build.sh new.png` rebuilds it; keep its signing key, or updates won't install over it |
| `wifi.conf` | `WIFI_SSID=` and `WIFI_PASS=` lines; never committed |

## Next: a Chrome version

Chrome can talk to USB devices from JavaScript (WebUSB), and the open-source ya-webadb / Tango
library speaks adb in the browser. So the whole thing can become a page on decentespresso.com:
plug in a tablet, click a button, done, with no Mac software to install. The AOA keyboard and
mouse part ports directly (it's just USB control transfers). The one gap is the Decaid download
(see the GitHub trap above).
