#!/bin/bash
# setup-bengle-tablet.sh: prepare a factory-reset Samsung Galaxy Tab A9+ (SM-X210) to ship with a Bengle.
#
# Before running, the tablet needs USB debugging on and this Mac allowed. Unattended:
#   python3 clickthrough.py   (start it on the first setup screen: it acts as a USB keyboard and
#                              mouse, clicks through Samsung's setup, turns on USB debugging,
#                              then runs this script)
# By hand instead (~3 min): Samsung's setup screens (skip Wi-Fi and accounts), Settings > About
# tablet > Software information > tap "Build number" 7 times, Settings > Developer options >
# "USB debugging" on, plug into this Mac, tick "Always allow" and tap "Allow".
# Wi-Fi is joined by step 0 from wifi.conf.
#
# Then:  ./setup-bengle-tablet.sh            (all steps)
#        ./setup-bengle-tablet.sh -s SERIAL  (pick one tablet when several are plugged in)
#        ./setup-bengle-tablet.sh --skip-os-update
#        ./watch-tablets.sh                   (set up every tablet that gets plugged in, in parallel)
#
# What it does (each step is safe to re-run):
#   1. Samsung OS update: taps through Software update by itself, through every reboot, until up to date.
#   2. Removes Samsung/Google/partner bloatware for the user (pm uninstall --user 0: reversible,
#      a factory reset brings it all back). Play Store, Galaxy Store and Chrome stay installed.
#   3. Installs the latest stable Decaid from GitHub (checksum verified).
#   4. Installs the "Decent Help" app (opens decentespresso.com/help in Chrome) and sets the Bengle wallpaper.
#   5. Settings: Daily Board off, Chrome as default browser and past its first-run screens (no account), screen stays on while charging
#      (10 min on battery), no lock screen, full brightness, volume 0, no recent apps in the dock,
#      Bluetooth on, device and Bluetooth name "Decent Tablet".
#   6. Tidies the home screen: only Decaid and Decent Help.
#   7. Forgets our Wi-Fi (Wi-Fi stays on for the customer's network), reboots, launches Decaid, prints what's left to do by hand.
#
# Chrome is not updated here (decided 2026-12-16): the Samsung OS update brings a recent Chrome,
# and Play keeps it current once the customer signs in to Google.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SERIAL=""; SKIP_OS=0; PREFETCH=0
while [ $# -gt 0 ]; do
  case "$1" in
    -s) SERIAL="$2"; shift 2;;
    --skip-os-update) SKIP_OS=1; shift;;
    --prefetch-only) PREFETCH=1; shift;;
    -h|--help) sed -n '2,30p' "$0"; exit 0;;
    *) echo "unknown option $1"; exit 2;;
  esac
done

DECAID_URL=https://github.com/decentespresso/decaid/releases/latest/download/decaid-android-latest.apk
DECAID_SUMS=https://github.com/decentespresso/decaid/releases/latest/download/decaid-latest-SHA256SUMS.txt
HELP_APK="$HERE/help-app/decent-help.apk"
SCREEN_TIMEOUT_MS=${SCREEN_TIMEOUT_MS:-600000}   # 10 min, on battery
DEVICE_NAME="Decent Tablet"
CACHE="${TMPDIR:-/tmp}/bengle-tablet-setup"; mkdir -p "$CACHE"

say()  { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
ok()   { printf '   \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '   \033[33m!\033[0m %s\n' "$*"; TODO+=("$*"); }
TODO=()

# ---- fetch the latest Decaid (before touching any tablet) ------------------------
fetch_decaid() {
  curl -fsSL -o "$CACHE/SHA256SUMS.txt" "$DECAID_SUMS"
  want=$(awk '/decaid-android-latest\.apk/ {print $1}' "$CACHE/SHA256SUMS.txt")
  if [ ! -f "$CACHE/decaid.apk" ] || [ "$(shasum -a 256 "$CACHE/decaid.apk" | cut -d' ' -f1)" != "$want" ]; then
    echo "Downloading the latest Decaid: $DECAID_URL"
    curl -fL --progress-bar -o "$CACHE/decaid.apk.part" "$DECAID_URL" && mv "$CACHE/decaid.apk.part" "$CACHE/decaid.apk"
  fi
  [ "$(shasum -a 256 "$CACHE/decaid.apk" | cut -d' ' -f1)" = "$want" ] || { echo "Decaid checksum mismatch"; exit 1; }
}
fetch_decaid
[ $PREFETCH -eq 1 ] && { echo "Decaid ready: $CACHE/decaid.apk"; exit 0; }

# ---- pick the tablet --------------------------------------------------------
if [ -z "$SERIAL" ]; then
  DEVS=($(adb devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1}'))
  if [ ${#DEVS[@]} -eq 0 ]; then
    echo "No tablet found. Check the cable, that USB debugging is on, and that you tapped Allow."; adb devices; exit 1
  elif [ ${#DEVS[@]} -gt 1 ]; then
    echo "Several tablets connected (${DEVS[*]}): pick one with -s SERIAL"; exit 1
  fi
  SERIAL=${DEVS[0]}
fi
A()  { adb -s "$SERIAL" "$@"; }
sh_() { adb -s "$SERIAL" shell "$@" | tr -d '\r'; }
put() { adb -s "$SERIAL" shell "settings put $1 $2 '$3'" >/dev/null 2>&1 || true; }
get() { adb -s "$SERIAL" shell "settings get $1 $2" 2>/dev/null | tr -d '\r' || true; }
check() { [ "$(get "$1" "$2")" = "$3" ] && ok "$4" || warn "not set: $4 ($1 $2 should be $3)"; }
run() { adb -s "$SERIAL" shell "$@" >/dev/null 2>&1 || true; }

has_pkg() { sh_ pm list packages "$1" | grep -x "package:$1" >/dev/null; }

MODEL=$(sh_ getprop ro.product.model)
say "Tablet $SERIAL: $MODEL, Android $(sh_ getprop ro.build.version.release), build $(sh_ getprop ro.build.display.id)"
[[ "$MODEL" == SM-X21* ]] || warn "This script was written for the Galaxy Tab A9+ (SM-X210/X216); this is a $MODEL."
run svc power stayon usb    # keep the screen on while plugged in during setup
# A tablet set up offline has a stale clock (weeks behind); joining Wi-Fi corrects it, and this Mac's
# USB debugging key then looks weeks unused and expires at the next reboot (Android drops keys
# unused for 7 days), so step 7's reboot would ask "Allow USB debugging?" again. 0 = never expire.
put global adb_allowed_connection_time 0

# ---- 0. Wi-Fi (for the OS update and the Decaid download) --------------------
# Network name and password come from wifi.conf next to this script, written once by whoever runs
# the line (never kept in this script):   printf 'WIFI_SSID=%s\nWIFI_PASS=%s\n' 'decent*' 'password' > wifi.conf
# WIFI_SSID may be a pattern (decent*): every visible network that matches is tried, strongest
# signal first, until one connects (Decent's networks all share one password).
# The password goes to the tablet over USB only; it is not printed. Step 7 forgets the network again.
WIFI_CONF="$HERE/wifi.conf"
wifi_up() { sh_ cmd wifi status 2>/dev/null | grep -q "Wifi is connected to"; }
if [ -f "$WIFI_CONF" ]; then
  WIFI_SSID=$(sed -n 's/^WIFI_SSID=//p' "$WIFI_CONF" | head -1)
  WIFI_PASS=$(sed -n 's/^WIFI_PASS=//p' "$WIFI_CONF" | head -1)
  if [ -n "$WIFI_SSID" ] && [ -n "$WIFI_PASS" ]; then
    say "0. Wi-Fi: joining $WIFI_SSID"
    run svc wifi enable; sleep 3
    q() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }   # quote for the tablet's shell
    # visible networks matching the pattern, strongest first: "rssi<TAB>ssid<TAB>flags"
    CANDIDATES=()
    for try in 1 2 3; do
      run cmd wifi start-scan; sleep 4
      while IFS=$'\t' read -r rssi ssid flags; do
        case "$ssid" in $WIFI_SSID) CANDIDATES+=("$ssid"$'\t'"$flags") ;; esac
      done < <(sh_ cmd wifi list-scan-results 2>/dev/null | awk 'NR>1 && NF>=6 {
          rssi=$3; sub(/\(.*/,"",rssi); ssid=$5; for(i=6;i<NF;i++) ssid=ssid" "$i
          if (!(ssid in best) || rssi+0 > best[ssid]+0) { best[ssid]=rssi; fl[ssid]=$NF }
        } END { for (s in best) printf "%s\t%s\t%s\n", best[s], s, fl[s] }' | sort -t$'\t' -k1,1 -rn)
      [ ${#CANDIDATES[@]} -gt 0 ] && break
    done
    [ ${#CANDIDATES[@]} -eq 0 ] && CANDIDATES=("$WIFI_SSID"$'\t'"[WPA2-PSK]")   # hidden or exact name
    for c in "${CANDIDATES[@]}"; do
      ssid=${c%%$'\t'*}; flags=${c#*$'\t'}
      case "$flags" in *PSK*) sec=wpa2 ;; *SAE*) sec=wpa3 ;; *) sec=wpa2 ;; esac
      printf '   trying %s (%s)\n' "$ssid" "$sec"
      adb -s "$SERIAL" shell "cmd wifi connect-network $(q "$ssid") $sec $(q "$WIFI_PASS")" >/dev/null 2>&1 || true
      for i in $(seq 1 15); do wifi_up && break; sleep 2; done
      if wifi_up; then ok "Wi-Fi connected to $ssid"; break; fi
      for id in $(sh_ cmd wifi list-networks 2>/dev/null | awk 'NR>1{print $1}' | sort -u); do run cmd wifi forget-network "$id"; done
    done
    wifi_up || warn "Wi-Fi didn't connect to any $WIFI_SSID network (check the password in wifi.conf)"
  else warn "wifi.conf needs WIFI_SSID= and WIFI_PASS= lines"; fi
elif ! wifi_up; then
  warn "No Wi-Fi: create wifi.conf (see step 0 in this script) so the OS update and Decaid download work"
fi

# ---- 1. Samsung OS update ---------------------------------------------------
if [ $SKIP_OS -eq 0 ]; then
  say "1. Samsung OS update (unattended: downloads, installs, reboots, repeats until up to date)"
  python3 -u "$HERE/samsung-update.py" "$SERIAL" || warn "OS update didn't finish: Settings > Software update > Download and install"
  run svc power stayon usb
fi

# ---- 2. Remove bloatware ----------------------------------------------------
say "2. Removing bloatware (for this user only; a factory reset restores it)"
# Never removed: Play Store (com.android.vending), Chrome, Google Play services, Settings,
# Camera (Decaid can call it for photos), My Files (support: copying in skins), keyboard, launcher
# (their icons come off the home screen in step 6, the apps stay).
BLOAT=(
  # installers that keep adding apps for the first minutes online: Samsung's regional installer
  # (Notes, Calendar, Clock, Kids, Galaxy Shop, Flow, Voice Recorder...), so it goes first
  com.samsung.android.app.omcagent
  com.rsupport.rs.activity.rsupport.aas2   # Smart Tutor (remote support), added by Settings
  # no use on a Wi-Fi tablet that only runs Decaid (John, 2026-12-16)
  com.samsung.android.dialer com.samsung.android.app.contacts com.samsung.android.messaging
  com.sec.android.gallery3d
  com.sec.android.app.samsungapps   # Galaxy Store: pushes and re-adds Samsung apps
  # partner apps
  com.netflix.mediaclient com.netflix.partner.activation com.spotify.music
  com.microsoft.office.outlook com.microsoft.office.officehubrow com.microsoft.skydrive com.microsoft.appmanager
  com.facebook.katana com.facebook.appmanager com.facebook.services com.facebook.system com.linkedin.android
  # Google apps a coffee-machine tablet doesn't need
  com.google.android.apps.messaging com.google.android.gm com.google.android.youtube
  com.google.android.apps.youtube.music com.google.android.videos com.google.android.apps.photos
  com.google.android.apps.docs com.google.android.apps.maps com.google.android.apps.tachyon
  com.google.android.apps.googleassistant com.google.android.apps.subscriptions.red
  com.google.android.keep com.google.android.calendar com.google.android.apps.magazines
  # Samsung extras
  com.sec.android.app.sbrowser com.samsung.android.app.spage com.samsung.android.game.gamehome
  com.samsung.android.game.gametools com.samsung.sree com.samsung.android.voc com.samsung.android.app.notes
  com.sec.android.app.voicenote com.sec.android.app.kidshome com.samsung.android.kidsinstaller
  com.samsung.android.calendar com.samsung.android.app.reminder com.sec.android.app.shealth
  com.samsung.android.tvplus com.samsung.android.oneconnect com.samsung.android.app.tips
  com.samsung.android.arzone com.samsung.android.galaxy com.sec.android.easyMover
  com.samsung.android.smartswitchassistant com.samsung.android.app.watchmanagerstub
  com.samsung.android.bixby.agent com.samsung.android.bixby.wakeup com.samsung.android.visionintelligence
  com.samsung.android.app.routines com.samsung.android.mobileservice
  # Daily Board (com.samsung.android.homemode), clock, calculator, parental controls, stickers, game tuning
  com.samsung.android.homemode
  com.sec.android.app.clockpackage com.sec.android.app.popupcalculator com.samsung.android.app.parentalcare
  com.samsung.android.stickercenter com.samsung.android.game.gos com.samsung.android.galaxycontinuity
  # Google app (search-bar widget, Discover page) and Samsung Weather (weather widget)
  com.google.android.googlequicksearchbox com.sec.android.daemonapp
)
remove_bloat() {
  local removed=0 p
  for p in "${BLOAT[@]}"; do
    if has_pkg "$p"; then
      if sh_ pm uninstall -k --user 0 "$p" | grep Success >/dev/null; then removed=$((removed+1)); echo "   - $p"; fi
    fi
  done
  ok "$removed apps removed"
}
remove_bloat

# ---- 3. Decaid --------------------------------------------------------------
say "3. Decaid (latest stable)"
A install -r -g "$CACHE/decaid.apk" | tail -1
# Stable Decaid is net.tadel.reaprime (the canary build is com.decentespresso.decaid.canary).
AAPT2=$(ls "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/build-tools/*/aapt2 2>/dev/null | tail -1) || true
DECAID_PKG=$([ -n "$AAPT2" ] && "$AAPT2" dump badging "$CACHE/decaid.apk" 2>/dev/null | sed -n "s/^package: name='\([^']*\)'.*/\1/p") || true
DECAID_PKG=${DECAID_PKG:-net.tadel.reaprime}
ok "$DECAID_PKG $(sh_ dumpsys package "$DECAID_PKG" | awk -F= '/versionName/ {print $2; exit}')"
# "Display over other apps": Android needs it before an app may open itself at boot. Decaid will
# use it for "start on boot" (decentespresso/decaid#1411); harmless until then.
if sh_ dumpsys package "$DECAID_PKG" | grep "android.permission.SYSTEM_ALERT_WINDOW" >/dev/null; then
  run appops set "$DECAID_PKG" SYSTEM_ALERT_WINDOW allow
  sh_ appops get "$DECAID_PKG" SYSTEM_ALERT_WINDOW | grep allow >/dev/null && ok "Decaid may open itself at boot" || warn "couldn't allow Decaid to display over other apps"
else
  echo "   (this Decaid has no start-on-boot yet)"
fi

# ---- 4. Help app + wallpaper --------------------------------------------------
say "4. Help icon and wallpaper"
[ -f "$HELP_APK" ] || "$HERE/help-app/build.sh"
A install -r "$HELP_APK" | tail -1
run logcat -c
run am start -W -n com.decentespresso.help/.SetWallpaperActivity --ez lock true
sleep 2
if sh_ logcat -d -s DecentHelp:I | grep "wallpaper set" >/dev/null; then ok "wallpaper set (home and lock screen)"; else warn "wallpaper not set: see adb logcat -s DecentHelp"; fi

# ---- 5. Settings ------------------------------------------------------------
# Several of these follow the old DE1 tablet script (de1app/misc/prepare_tablet_de1.sh), done without root.
say "5. Settings"
# Writes are fire-and-forget (an adb call inside a pipeline was once killed by SIGPIPE mid-run);
# every value is then read back and checked.
run cmd role add-role-holder android.app.role.BROWSER com.android.chrome
[ "$(sh_ cmd role get-role-holders android.app.role.BROWSER || true)" = com.android.chrome ] && ok "Chrome is the default browser" || warn "set Chrome as default browser by hand"
has_pkg com.samsung.android.homemode && warn "Daily Board still installed: turn it off in Settings > Display > Daily Board" || ok "Daily Board off"
# Factory default is 30 s. Decaid keeps the screen on while brewing; this is for the home screen on battery.
put system screen_off_timeout "$SCREEN_TIMEOUT_MS"; check system screen_off_timeout "$SCREEN_TIMEOUT_MS" "screen turns off after $((SCREEN_TIMEOUT_MS/60000)) min idle (on battery)"
put global stay_on_while_plugged_in 3;  check global stay_on_while_plugged_in 3 "screen stays on while charging"
run locksettings set-disabled true
[ "$(sh_ locksettings get-disabled || true)" = true ] && ok "no lock screen" || warn "lock screen still on"
# Side button long press: Samsung's default opens Gemini; set it to the power-off menu (Settings >
# Advanced features > Side button > Long press). These are the values that screen writes.
put global function_key_config_longpress_type 1
put global function_key_config_longpress_selected_item long_press_power_off
put global function_key_config_longpress_value globalAction/globalAction
put global function_key_config_longpress_intent '{"intentUri":"intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;component=globalAction/globalAction;end","type":0}'
put global power_button_long_press 1
check global power_button_long_press 1 "side button long press opens the power-off menu"
put system screen_brightness_mode 0; put system screen_brightness 255
check system screen_brightness 255 "brightness 100%, adaptive brightness off"
run cmd media_session volume --stream 3 --set 0; run cmd media_session volume --stream 1 --set 0; ok "media and system volume 0"
put global taskbar_recent_apps_enabled 0; check global taskbar_recent_apps_enabled 0 "no recent apps in the dock"
put global device_name "$DEVICE_NAME"; put system device_name "$DEVICE_NAME"; put secure bluetooth_name "$DEVICE_NAME"
run svc bluetooth disable; sleep 2; run svc bluetooth enable; sleep 4   # restart applies the new name
bt=$(adb -s "$SERIAL" shell dumpsys bluetooth_manager 2>/dev/null | tr -d '\r' | awk -F': ' '/^ *name:/ {print $2; exit}' || true)
[ "$bt" = "$DEVICE_NAME" ] && ok "named \"$DEVICE_NAME\", Bluetooth on" || warn "Bluetooth name is \"$bt\", not \"$DEVICE_NAME\""
run am force-stop com.sec.android.app.launcher   # launcher reloads with the dock setting


# ---- 6. Home screen ------------------------------------------------------------
# After a reset, Play Store and Samsung keep installing their extras in the background for the
# first minutes online (with no account signed in, too). Wait until nothing new has appeared for
# 3 minutes (15 at most), then remove again, so the home screen tidy sees the final set of apps.
say "5b. Waiting for background app installs to finish"
last=$(sh_ pm list packages | sort | cksum); still=0
for i in $(seq 1 90); do
  sleep 10
  now=$(sh_ pm list packages | sort | cksum)
  if [ "$now" = "$last" ]; then still=$((still+10)); else still=0; last=$now; echo "   (new apps arrived, waiting)"; fi
  [ $still -ge 180 ] && break
done
remove_bloat

say "5c. Chrome ready to use"
python3 -u "$HERE/chrome-firstrun.py" "$SERIAL" || warn "open Chrome once by hand and choose 'Use without an account'"

say "6. Home screen: only Decaid and Decent Help"
"$HERE/tidy-home.py" "$SERIAL" || warn "home screen needs tidying by hand: long-press each extra icon > Remove"

# ---- 7. Forget our Wi-Fi, reboot, launch Decaid --------------------------------
say "7. Forget our Wi-Fi, reboot, final check"
forget_wifi() { for id in $(sh_ cmd wifi list-networks | awk 'NR>1 {print $1}' | sort -u); do run cmd wifi forget-network "$id"; done; }
forget_wifi
# Wi-Fi stays on (John, 2026-12-17): the customer only has to pick their network.
put global wifi_scan_always_enabled 0; run svc wifi enable
# Android saves the forgotten networks to storage a few seconds later: rebooting at once brought
# the office network back (2026-12-17). Wait, and check again after the reboot.
sleep 15
ok "our Wi-Fi networks forgotten, Wi-Fi left on for the customer's network"
A reboot; sleep 10
# After the reboot adb needs this Mac to be allowed again unless "Always allow" was ticked: don't hang silently.
for i in $(seq 1 90); do st=$(adb devices | awk -v s="$SERIAL" '$1==s {print $2}'); [ "$st" = device ] && break
  [ "$i" = 15 ] && [ "$st" = unauthorized ] && warn "tablet shows \"Allow USB debugging?\" again: tick Always allow, tap Allow"; sleep 2; done
[ "$st" = device ] || { warn "tablet didn't come back on adb after the reboot ($st)"; exit 1; }
until [ "$(sh_ getprop sys.boot_completed)" = 1 ]; do sleep 2; done; sleep 5
if sh_ cmd wifi list-networks | grep -q "No networks"; then ok "no saved Wi-Fi networks after the reboot"
else forget_wifi; sleep 15; sh_ cmd wifi list-networks | grep -q "No networks" && ok "Wi-Fi networks forgotten (second try)" || warn "a Wi-Fi network is still saved: Settings > Connections > Wi-Fi, forget it"; fi
sh_ monkey -p "$DECAID_PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 && ok "Decaid launched: check it opens" || warn "Decaid didn't launch"

say "Done: $MODEL $SERIAL"
echo "   Still to do by hand before boxing:"
echo "   - Pair the tablet with the Bengle in Decaid, then Decaid > Settings > Reset onboarding (keeps the paired machine)."
# USB debugging stays on (John, 2026-12-17): support and re-runs of this script need it.
for t in ${TODO[@]+"${TODO[@]}"}; do echo "   - $t"; done
