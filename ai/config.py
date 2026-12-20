"""Verso AI helper settings: ~/Appdata/verso-ai/settings.json (mode 0600).

AI is off until turned on, and each feature has its own switch. The library it may
read (for "Ask your notes") is ~/Appdata/verso/docs, opened read-only.
On Windows: settings in %APPDATA%\\verso-ai, library in Documents\\Verso (as the desktop app).
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path

from engine import ClaudeCodeEngine, LocalEngine

IS_WIN = os.name == "nt"
# On Windows ~/Appdata is the hidden AppData folder: settings go to %APPDATA%, and the library
# is Documents\Verso, the desktop app's default (core/store.js defaultLibrary).
DATA = Path(os.environ.get("VERSO_AI_DATA") or (
    Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "verso-ai" if IS_WIN
    else Path.home() / "Appdata" / "verso-ai"))
LIBRARY = Path(os.environ.get("VERSO_DATA") or (
    Path.home() / "Documents" / "Verso" if IS_WIN else Path.home() / "Appdata" / "verso"))
PATH = DATA / "settings.json"
PROFILE_DIR = DATA / "claude"                 # only with "separate_profile"

FEATURES = {
    "rewrite": "Rewrite the selection",
    "write": "Write new text from your request",
    "convert": "Convert notes or Markdown to Verso",
    "diagram": "Diagram from a description",
    "ask": "Ask your notes (Claude Code only; reads pages, never writes)",
}
DEFAULTS = {
    "enabled": False,
    "engine": "claude",
    "claude_path": "",
    "model": "",
    "separate_profile": False,
    "local_url": "http://127.0.0.1:11434/v1",
    "local_model": "",
    "features": {k: True for k in FEATURES},
}


def load(path: Path = None) -> dict:
    path = path or PATH
    cfg = copy.deepcopy(DEFAULTS)
    try:
        data = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return cfg
    return merge(cfg, data)


def merge(cfg: dict, data) -> dict:
    """Copy known keys of the right type from data into cfg (used for loading and for PUT /settings)."""
    if not isinstance(data, dict):
        return cfg
    for key, default in DEFAULTS.items():
        val = data.get(key)
        if isinstance(default, dict) and isinstance(val, dict):
            cfg[key].update({k: bool(v) for k, v in val.items() if k in default})
        elif val is not None and isinstance(val, type(default)):
            cfg[key] = val
    if cfg["engine"] not in ("claude", "local"):
        cfg["engine"] = "claude"
    return cfg


def save(cfg: dict, path: Path = None) -> None:
    path = path or PATH
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def make_engine(cfg: dict):
    if cfg.get("engine") == "local":
        return LocalEngine(cfg.get("local_url", ""), cfg.get("local_model", ""))
    return ClaudeCodeEngine(cfg.get("claude_path", ""), cfg.get("model", ""),
                            PROFILE_DIR if cfg.get("separate_profile") else None)


def login_command(cfg: dict) -> str:
    if not cfg.get("separate_profile"):
        return "claude auth login"
    if IS_WIN:      # PowerShell, the Windows default shell
        return f"$env:CLAUDE_CONFIG_DIR='{PROFILE_DIR}'; claude auth login"
    return f"CLAUDE_CONFIG_DIR={PROFILE_DIR} claude auth login"
