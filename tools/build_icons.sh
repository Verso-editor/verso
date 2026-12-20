#!/usr/bin/env bash
# Builds the home-screen icons for the phone version (static/icon-*.png, static/apple-touch-icon.png)
# from the logo in static/favicon.svg, with headless Chromium. Run it again after changing the logo.
#   icon-192.png, icon-512.png  rounded logo on a clear background ("any" in manifest.webmanifest)
#   icon-maskable.png           full square, logo inside the middle 80% (Android crops it to its own shape)
#   apple-touch-icon.png        full square 180 px (iPhone rounds the corners itself)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
STATIC="$HERE/static"
CHROME="${CHROME:-$(command -v chromium-browser || command -v chromium || command -v google-chrome)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

svg="$(cat "$STATIC/favicon.svg")"
blue="$(grep -o 'fill="#[0-9a-fA-F]*"' "$STATIC/favicon.svg" | head -1 | cut -d'"' -f2)"
mark="$(grep -o '<path[^>]*>' "$STATIC/favicon.svg")"

shot() {   # shot <html body> <size> <out.png>
  printf '<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:%spx;height:%spx}</style>%s' \
    "$2" "$2" "$1" > "$TMP/i.html"
  "$CHROME" --headless --disable-gpu --no-sandbox --hide-scrollbars --default-background-color=00000000 \
    --window-size="$2,$2" --screenshot="$3" "file://$TMP/i.html" >/dev/null 2>&1
  echo "made $3"
}
# full square, the logo scaled into the middle (scale 0.8 = Android's safe zone, 0.82 looks right on iPhone)
square() { echo "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect width=\"64\" height=\"64\" fill=\"$blue\"/><g transform=\"translate(32 32) scale($1) translate(-32 -32)\">$mark</g></svg>"; }

shot "$svg" 192 "$STATIC/icon-192.png"
shot "$svg" 512 "$STATIC/icon-512.png"
shot "$(square 0.8)" 512 "$STATIC/icon-maskable.png"
shot "$(square 0.82)" 180 "$STATIC/apple-touch-icon.png"
