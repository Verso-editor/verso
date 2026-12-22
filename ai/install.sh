#!/usr/bin/env bash
# Install the Verso AI helper: code -> ~/Applications/verso-ai, data -> ~/Appdata/verso-ai,
# user unit verso-ai.service (127.0.0.1:8472). Re-run after any change in ai/ or static/guide.verso.
#   ./ai/install.sh            install + (re)start
#   ./ai/install.sh --remove   stop, disable and remove the code (settings in ~/Appdata/verso-ai are kept)
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
app="$HOME/Applications/verso-ai"
data="$HOME/Appdata/verso-ai"
unit="$HOME/.config/systemd/user/verso-ai.service"

if [[ "${1:-}" == "--remove" ]]; then
  systemctl --user disable --now verso-ai.service 2>/dev/null || true
  rm -f "$unit"
  rm -rf "$app"
  systemctl --user daemon-reload
  echo "Removed the Verso AI helper (settings kept in $data)."
  exit 0
fi

py="$(command -v python3)"
mkdir -p "$app" "$data"
chmod 700 "$data"
install -m 0644 "$src"/engine.py "$src"/config.py "$src"/prompts.py "$src"/connect.py "$app/"
install -m 0755 "$src"/helper.py "$src"/verso_mcp.py "$app/"
install -m 0644 "$src/../static/guide.verso" "$app/guide.verso"
rm -rf "$app/__pycache__"

# Absolute paths only: systemd does not expand %h in every field.
install -d "$(dirname "$unit")"
cat > "$unit" <<UNIT
[Unit]
Description=Verso AI helper (127.0.0.1:8472; Claude Code login or a local model)
After=network.target

[Service]
ExecStart=$py -I $app/helper.py
Environment=VERSO_AI_DATA=$data
Environment="VERSO_DATA=${VERSO_DATA:-$HOME/Appdata/verso}"
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin
NoNewPrivileges=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable verso-ai.service >/dev/null 2>&1
systemctl --user restart verso-ai.service
echo "Verso AI helper running on http://127.0.0.1:8472 (verso-ai.service). It stays off until you"
echo "turn it on in Verso: the AI button. AI settings are in the desktop app, or in the web app opened at"
echo "http://localhost:8470; a web app on another address asks once to be connected."
