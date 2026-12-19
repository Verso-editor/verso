#!/usr/bin/env bash
# Copy what runs into ~/Podman/verso (disposable bundle - never edit it there), then rebuild + restart.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
dst="$HOME/Podman/verso"
mkdir -p "$dst" "$HOME/Appdata/verso"
rsync -a --delete --exclude '__pycache__' "$src/server.py" "$src/auth.py" "$src/requirements.txt" "$src/static" "$src/extensions" "$src/Containerfile" "$src/compose.yaml" "$dst/"
cd "$dst"
podman compose build
podman compose up -d --force-recreate
# start at boot: a unit that starts only this container (by name, so recreating it is fine)
install -Dm644 "$src/verso.service" "$HOME/.config/systemd/user/verso.service"
systemctl --user daemon-reload
systemctl --user enable verso.service >/dev/null 2>&1
systemctl --user start verso.service      # marks it active; the container is already up
echo "Verso running: http://localhost:8470 (starts at boot: verso.service)"
