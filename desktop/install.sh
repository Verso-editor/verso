#!/usr/bin/env bash
#
# install.sh - install Verso desktop for you (no root).
#
#   ./install.sh               build ~/Applications/verso-desktop, add "Verso" to the app menu
#   ./install.sh --uninstall   remove it (your pages in ~/Appdata/verso are left alone)
#
# Run it again after changing the app or the shared editor (../static): it copies a fresh build.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/Applications/verso-desktop"
BIN="$HOME/.local/bin/verso-desktop"
APPS="$HOME/.local/share/applications"
ICONS="$HOME/.local/share/icons/hicolor/scalable/apps"
say() { printf '  %s\n' "$*"; }

refresh() {
  command -v update-desktop-database >/dev/null && update-desktop-database "$APPS" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -qtf "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
}

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -rf "$DEST"
  rm -f "$BIN" "$APPS/verso-desktop.desktop" "$ICONS/verso-desktop.svg" "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/verso-desktop.desktop"
  refresh
  say "removed. Your pages (~/Appdata/verso) and app settings (~/Appdata/verso-desktop) were left alone."
  exit 0
fi
[[ $# -eq 0 ]] || { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

ELECTRON="$HERE/node_modules/electron/dist"
WANT="$(sed -n 's/^ *"electron": "\(.*\)".*/\1/p' "$HERE/package.json")"
if [[ ! -x "$ELECTRON/electron" || "$(cat "$ELECTRON/version" 2>/dev/null)" != "$WANT" ]]; then
  say "fetching Electron (npm ci)..."
  (cd "$HERE" && npm ci --no-audit --no-fund && node node_modules/electron/install.js)
  [[ "$(cat "$ELECTRON/version" 2>/dev/null)" == "$WANT" ]] || { echo "Electron $WANT could not be fetched" >&2; exit 1; }
fi
[[ -f "$HERE/../static/index.html" ]] || { echo "the shared editor (../static) is missing" >&2; exit 1; }

say "building $DEST"
NEW="$DEST.new"
rm -rf "$NEW"
mkdir -p "$NEW/app"
cp -a --reflink=auto "$ELECTRON" "$NEW/electron"
cp -a "$HERE"/{package.json,main.js,preload.js,protocol.js,site.js,menu.js,ai-helper.js,library.js,updates.js,autostart.js} "$NEW/app/"
# the library code shared with the web app
mkdir -p "$NEW/app/core"
(cd "$HERE/../core" && cp -a app.js api.js extensions.js paths.js store.js sync-host.js voice.js zipfile.js "$NEW/app/core/")
# the sync engine (shared with the web server); relay.js is only for running a relay, but agent.js uses its constants
mkdir -p "$NEW/app/sync"
(cd "$HERE/../sync" && cp -a agent.js engine.js identity.js peer.js picks.js relay.js share.js ws.js "$NEW/app/sync/")
cp -a "$HERE/renderer" "$NEW/app/renderer"
# the shared editor, minus things only the source tree needs
mkdir -p "$NEW/app/shared"
(cd "$HERE/../static" && cp -a --parents index.html icons.js keys.js shortcuts.js app.js store.js zip.js convert.js tools.js prefs.js about.js picker.js templates.js importer.js lock.js share.js menubar.js mobile.js app.css mobile.css verso.js verso.css theme-boot.js guide.verso favicon.svg manifest.webmanifest apple-touch-icon.png fonts "$NEW/app/shared/")
# the Store's catalog (looks, AI): main.js finds it beside the app
cp -a "$HERE/../extensions" "$NEW/app/extensions"
# every /static/ file index.html loads must be in the copy (ai.js was once left out: no AI button)
for f in $(grep -o '/static/[^"]*' "$NEW/app/shared/index.html" | sed 's|^/static/||' | sort -u); do
  [[ -e "$NEW/app/shared/$f" ]] || { echo "index.html loads /static/$f but install.sh does not copy it" >&2; exit 1; }
done
chmod -R u+rwX,go-rwx "$NEW"
# swap in one step, so a failed build never leaves a half-installed app
rm -rf "$DEST.old"
[[ -d "$DEST" ]] && mv "$DEST" "$DEST.old"
mv "$NEW" "$DEST"
rm -rf "$DEST.old"

mkdir -p "$(dirname "$BIN")" "$APPS" "$ICONS"
cat > "$BIN" <<EOF
#!/bin/sh
# Verso desktop (installed by $HERE/install.sh)
exec "$DEST/electron/electron" "$DEST/app" "\$@"
EOF
chmod 755 "$BIN"
cp "$HERE/../static/favicon.svg" "$ICONS/verso-desktop.svg"
cat > "$APPS/verso-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Verso
GenericName=Document editor
Comment=Write in the Verso language and see the finished page as you type
Exec=$BIN
Icon=verso-desktop
Terminal=false
Categories=Office;WordProcessor;TextEditor;
Keywords=notes;writing;markdown;wiki;documents;html;
StartupNotify=true
StartupWMClass=verso-desktop
EOF
refresh
say "done: open \"Verso\" from the app menu, or run verso-desktop"
say "pages: ${VERSO_DATA:-$HOME/Appdata/verso} (shared with the web app at http://localhost:8470)"
