#!/usr/bin/env bash
# Renders every mockup screen at 1280x800 and 1600x900 into screens/.
# Usage: CHROME=/path/to/chrome-headless-shell ./shoot.sh [direction...]
set -euo pipefail
cd "$(dirname "$0")"
CHROME=${CHROME:-$(ls -d ~/.cache/ms-playwright/chromium_headless_shell-*/chrome-*/chrome-headless-shell 2>/dev/null | tail -1)}
DIRS=${*:-b-broadcast}
SCREENS="signin account library clip watch share studio settings community leaderboard"
for d in $DIRS; do
  [ -f "$d/index.html" ] || continue
  for s in $SCREENS; do
    for size in 1280,800 1600,900; do
      w=${size%,*}
      "$CHROME" --no-sandbox --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --allow-file-access-from-files \
        --window-size=$size --virtual-time-budget=3000 --screenshot="screens/${d%%-*}-${s}-${w}.png" \
        "file://$PWD/$d/index.html#$s" >/dev/null 2>&1
    done
  done
done
ls screens | wc -l
