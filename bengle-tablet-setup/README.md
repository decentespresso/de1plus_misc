# Bengle tablet setup (Samsung Galaxy Tab A9+, SM-X210)

Turns a new or factory-reset tablet into the one we ship with a Bengle: latest Samsung OS,
latest Decaid, no bloatware, a home screen with only **Decaid** and **Decent Help**, and the Bengle wallpaper.

## Each tablet, by hand (about 3 minutes)

1. Go through Samsung's setup screens: language, **connect to Wi-Fi**, skip the Google and Samsung accounts.
2. Settings > About tablet > Software information > tap **Build number** 7 times.
3. Settings > Developer options > turn on **USB debugging**.
4. Plug it into the Mac. On the "Allow USB debugging?" prompt tick **Always allow from this computer**, then **Allow**.

## Then, on the Mac

```bash
./watch-tablets.sh
```

Leave it running: every tablet you plug in is set up automatically, several at once, with a log
per tablet in `logs/`. Or run one tablet in the foreground with `./setup-bengle-tablet.sh`.

A run takes about 20–40 minutes, mostly the Samsung OS update. At the end the tablet reboots
with Decaid open and Wi-Fi on but not connected, ready for the customer's network.

## Each tablet, by hand at the end

1. Pair it with the Bengle in Decaid, then Decaid > Settings > **Reset onboarding** (keeps the paired machine).

USB debugging stays on (decided 2026-12-17), so support and later re-runs of the script can reach the tablet.

## What the script does

| Step | What | How |
|---|---|---|
| 1 | Samsung OS update | `samsung-update.py` taps through Settings > Software update, through every reboot, until up to date |
| 2 | Bloatware | ~65 Samsung/Google/partner apps removed for the user (`pm uninstall --user 0`: reversible, a factory reset restores them), including Phone, Contacts, Messages, Gallery, Galaxy Store and Samsung Browser. Play Store, Chrome, Camera, My Files and Settings stay installed |
| 3 | Decaid | latest stable from GitHub, checksum-verified |
| 4 | Help + wallpaper | `help-app/decent-help.apk`: a "Decent Help" icon that opens decentespresso.com/help in Chrome; it also sets the wallpaper built into it |
| 5 | Settings | Daily Board off, Chrome default browser and ready to use (`chrome-firstrun.py`: no account, every prompt declined, default tiles removed, Discover feed off, new-tab tiles for the Decent pages in `TILES`; tiles need Wi-Fi), screen on while charging (10 min on battery), no lock screen, full brightness, volume 0, no recent apps in the dock, Bluetooth on, named "Decent Tablet" |
| 6 | Home screen | `tidy-home.py` long-presses every other icon/widget and taps Remove, then places Decaid and Decent Help left of the machine (positions in `POSITIONS`), switches off the Google Discover page and deletes empty pages. App list: dissolves the Samsung/Google folders, removes icons of removed apps and Play's queued "Pending…" installs, puts Decaid and Decent Help first |
| 7 | Finish | forgets our Wi-Fi networks (Wi-Fi stays on, so the customer just picks theirs), reboots, opens Decaid |

## Changing the wallpaper or the Decent Help link

`help-app/build.sh new-wallpaper.png` rebuilds `decent-help.apk` (any size; it's centre-cropped to 1920×1200).
The Help URL is in `help-app/res/values/strings.xml`. The signing key `help-app/help-release.jks` and
its password `help-app/help-release.pass` must be kept: a Help app signed with another key won't install over this one.
