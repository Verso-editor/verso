#!/usr/bin/env bash
# Copy what runs into ~/Podman/verso (disposable bundle - never edit it there), then rebuild + restart.
# `bundle.sh --copy-only DIR` only copies the files the container needs into DIR (for other deploy scripts).
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
dst="$HOME/Podman/verso"
copy_only=
if [ "${1:-}" = --copy-only ]; then
  dst="${2:?usage: bundle.sh --copy-only DIR}"
  copy_only=1
fi
mkdir -p "$dst"
rsync -a --delete --exclude '__pycache__' "$src/server.py" "$src/auth.py" "$src/people.py" "$src/requirements.txt" "$src/static" "$src/extensions" "$src/Containerfile" "$src/compose.yaml" "$dst/"
# the core shared with the desktop app, and the Sync add-on's engine
rsync -a --delete "$src/core/" "$dst/core/"
rsync -a --delete "$src/sync/" "$dst/sync/"
[ -n "$copy_only" ] && exit 0
mkdir -p "$HOME/Appdata/verso"
cd "$dst"
podman compose build
podman compose up -d --force-recreate
# start at boot: a unit that starts only this container (by name, so recreating it is fine)
install -Dm644 "$src/verso.service" "$HOME/.config/systemd/user/verso.service"
systemctl --user daemon-reload
systemctl --user enable verso.service >/dev/null 2>&1
systemctl --user start verso.service      # marks it active; the container is already up
echo "Verso running: http://localhost:8470 (starts at boot: verso.service)"
