"""Letting a Verso web app on another address use this computer's AI helper.

The helper answers only addresses on its list. The usual ones (localhost, the desktop app) are built in; any other
one asks here: Verso opens http://127.0.0.1:8472/connect?origin=<address> in a small window, and only a click on
Allow in that window (the helper's own page) adds it. A website can open the window, but it can't press the button:
the page can't be framed, its one-time token never leaves it, and the button wakes up a moment after it is seen.
Allowed addresses are kept in connected.json beside the settings; AI settings lists them, with Disconnect.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import secrets
import threading
import time
from base64 import b64encode
from pathlib import Path

# https anywhere, plain http only on this computer (browsers refuse the rest anyway)
ORIGIN_RE = re.compile(r"https://[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?|http://(localhost|127\.0\.0\.1)(:\d{1,5})?")
TOKEN_TTL = 600
MAX_TOKENS = 20
MAX_ORIGINS = 50

STYLE = """body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1b2757;font:16px/1.5 system-ui,sans-serif;color:#2d3239}
main{max-width:26rem;margin:16px;padding:24px 28px;background:#fdfcf7;border-radius:12px}h1{margin:0 0 .5em;font-size:1.25rem}
b.o{overflow-wrap:anywhere}button{font:inherit;font-weight:700;padding:9px 18px;border:0;border-radius:8px;cursor:pointer;background:#f1efe6;color:inherit}
button.go{background:#ffe36e}button:disabled{opacity:.5}p.b{display:flex;gap:8px;margin-bottom:0}"""
ASK_JS = """const b=document.querySelector('.go');const wake=()=>setTimeout(()=>{b.disabled=false},900);
if(document.hasFocus())wake();else addEventListener('focus',wake,{once:true});document.getElementById('no').onclick=()=>window.close();"""
DONE_JS = "setTimeout(()=>window.close(),1200);"


class Connections:
    def __init__(self, folder: Path):
        self.path = folder / "connected.json"
        self.lock = threading.Lock()
        self.tokens: dict[str, tuple[str, float]] = {}

    def origins(self) -> list[str]:
        try:
            data = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            return []
        return [o for o in data if isinstance(o, str) and ORIGIN_RE.fullmatch(o)] if isinstance(data, list) else []

    def _save(self, items: list[str]) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        tmp = self.path.with_name(self.path.name + ".tmp")
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as fh:
            json.dump(items, fh, indent=1)
        os.replace(tmp, self.path)

    def ask(self, origin: str) -> str | None:
        """A one-time token for the Allow button, or None for an address that can never be allowed."""
        if not ORIGIN_RE.fullmatch(origin):
            return None
        now = time.monotonic()
        with self.lock:
            self.tokens = {k: v for k, v in self.tokens.items() if now - v[1] < TOKEN_TTL}
            while len(self.tokens) >= MAX_TOKENS:
                del self.tokens[next(iter(self.tokens))]
            token = secrets.token_urlsafe(32)
            self.tokens[token] = (origin, now)
        return token

    def allow(self, token: str) -> str | None:
        """Allow pressed: the address that was added, or None (unknown, used or old token)."""
        with self.lock:
            origin, stamp = self.tokens.pop(token, ("", 0.0))
            if not origin or time.monotonic() - stamp >= TOKEN_TTL:
                return None
            self._save(([o for o in self.origins() if o != origin] + [origin])[-MAX_ORIGINS:])
        return origin

    def remove(self, origin: str) -> None:
        with self.lock:
            self._save([o for o in self.origins() if o != origin])


def page(title: str, body: str, js: str = "") -> tuple[bytes, dict[str, str]]:
    """(html, headers) of one of the helper's own pages: nothing from outside, no frames, only this script."""
    digest = b64encode(hashlib.sha256(js.encode()).digest()).decode()
    text = (f"<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'>"
            f"<title>{html.escape(title)}</title><style>{STYLE}</style><main><h1>{html.escape(title)}</h1>{body}</main>"
            + (f"<script>{js}</script>" if js else ""))
    return text.encode(), {
        "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; "
                                   f"frame-ancestors 'none'; script-src 'sha256-{digest}'"}


def ask_page(origin: str, token: str):
    o = html.escape(origin)
    return page("Use this computer's AI in Verso?", f"""<p>Verso at <b class=o>{o}</b> asks to use the AI on this computer.</p>
<p>Allow turns the AI on and lets this address send text to it (your own Claude login or local model), to rewrite, write,
convert or draw. It can't read the pages on this computer or change the AI settings. Those are in Verso on this computer:
the desktop app, or the web app at http://localhost:8470. Allow it only if you trust this Verso.</p>
<form method=post action=/connect><input type=hidden name=token value="{html.escape(token)}">
<p class=b><button class=go disabled>Allow</button><button type=button id=no>Cancel</button></p></form>""", ASK_JS)


def done_page(origin: str):
    return page("Connected", f"<p>Verso at <b class=o>{html.escape(origin)}</b> can use the AI now. You can close this window.</p>", DONE_JS)


def refused_page(why: str):
    return page("Not connected", f"<p>{html.escape(why)}</p>")
