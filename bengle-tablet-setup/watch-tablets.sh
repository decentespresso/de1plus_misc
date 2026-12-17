#!/bin/bash
# watch-tablets.sh: leave this running; every tablet plugged in gets set up, several at once.
#
#   ./watch-tablets.sh                 (Ctrl-C to stop; running setups carry on)
#
# Each tablet still needs the manual first steps (Samsung setup screens, USB debugging on,
# "Allow USB debugging" with "Always allow from this computer" ticked). As soon as it shows up
# in adb, setup-bengle-tablet.sh starts for it in the background, logging to logs/<serial>.log.
# A tablet is set up once per run of this script; unplug and replug after a factory reset.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HERE/logs"
CACHE="${TMPDIR:-/tmp}/bengle-tablet-setup"; mkdir -p "$CACHE"
# Fetch Decaid once up front, so parallel setups don't all download it at the same moment.
"$HERE/setup-bengle-tablet.sh" --prefetch-only || exit 1

declare -a DONE=()
seen() { local s; for s in ${DONE[@]+"${DONE[@]}"}; do [ "$s" = "$1" ] && return 0; done; return 1; }

echo "Waiting for tablets (plug one in; Ctrl-C to stop watching)"
while true; do
  for s in $(adb devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1}'); do
    seen "$s" && continue
    DONE+=("$s")
    echo "$(date +%H:%M:%S)  $s connected: setting up (log: logs/$s.log)"
    ( "$HERE/setup-bengle-tablet.sh" -s "$s" > "$HERE/logs/$s.log" 2>&1 \
        && echo "$(date +%H:%M:%S)  $s DONE" \
        || echo "$(date +%H:%M:%S)  $s FAILED: see logs/$s.log" ) &
  done
  for s in $(adb devices | awk 'NR>1 && $2=="unauthorized" {print $1}'); do
    echo "$(date +%H:%M:%S)  $s waiting: tap Allow (tick 'Always allow') on the tablet"; sleep 5
  done
  sleep 3
done
