#!/bin/bash
# Render icon.png with make_icon.swift, cut it into an .iconset and pack it as <name>.icns.
# Usage: ./make-icns.sh NAME
set -euo pipefail
cd "$(dirname "$0")"
NAME="${1:?usage: make-icns.sh NAME}"
swift make_icon.swift icon.png
SET="$(mktemp -d)/$NAME.iconset"
mkdir -p "$SET"
for s in 16 32 128 256 512; do
    sips -z $s $s icon.png --out "$SET/icon_${s}x${s}.png" >/dev/null
    sips -z $((2 * s)) $((2 * s)) icon.png --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$NAME.icns"
sips -z 256 256 icon.png --out icon-preview.png >/dev/null
rm -rf "$(dirname "$SET")"
echo "Wrote Design/$NAME.icns"
