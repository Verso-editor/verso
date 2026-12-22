#!/usr/bin/env python3
"""Verso AI helper: a small local service the editor calls for AI features.

It runs on the host (not in Verso's container) because it starts `claude` with the
user's own Claude Code login. It listens on 127.0.0.1:8472 only, and accepts a
request only when
  * the Host header is 127.0.0.1:8472 / localhost:8472 (DNS-rebinding guard),
  * a browser Origin, if any, is Verso itself (web app or desktop app, or a web app on another
    address that the user allowed on the helper's own page: connect.py), and
  * the request carries `X-Verso-AI: 1`, which a browser cannot send cross-site
    without a CORS preflight, and preflights are granted only to Verso's origins.
The AI never writes anything: it returns text, and the editor shows it for review.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import config  # noqa: E402
import connect  # noqa: E402
import prompts  # noqa: E402

HOST = os.environ.get("VERSO_AI_HOST", "127.0.0.1")
PORT = int(os.environ.get("VERSO_AI_PORT", "8472"))
ORIGINS = {"http://localhost:8470", "http://127.0.0.1:8470", "verso://app"} | {
    o.strip() for o in os.environ.get("VERSO_AI_ORIGINS", "").split(",") if o.strip()}
LINKS = connect.Connections(config.DATA)
# All a web app on another address may use: work on text it sends itself. Not Ask your notes (that reads the library on
# THIS computer) and not the settings, so a web server that is broken into can't read this computer's pages.
WEB_FEATURES = ("rewrite", "write", "convert", "diagram")
MAX_BODY = 200_000
# Typed by the user (the editor stops at the same lengths and shows a counter): a question for Ask your notes,
# and the user's own instruction for Rewrite.
MAX_QUESTION = 100
MAX_HOW = 1000
TIMEOUT = int(os.environ.get("VERSO_AI_TIMEOUT", "300"))

JOB = threading.Lock()                 # one AI job at a time
STATE = {"engine": None, "asker": None, "status": (0.0, None)}      # asker: the Origin the running job is for


def signed_in(cfg: dict) -> dict:
    """The engine's sign-in status, cached for a minute (claude auth status takes a moment)."""
    stamp, cached = STATE["status"]
    key = (cfg["engine"], cfg["claude_path"], cfg["separate_profile"], cfg["local_url"])
    if cached and cached[0] == key and time.monotonic() - stamp < 60:
        return cached[1]
    st = config.make_engine(cfg).status()
    keep = {k: st[k] for k in ("loggedIn", "subscriptionType", "authMethod", "models", "error") if k in st}
    if keep.get("loggedIn"):       # "not signed in" is asked again each time: the user may just have done it
        STATE["status"] = (time.monotonic(), (key, keep))
    return keep


def mcp_config(tmp: Path) -> Path:
    """A one-server MCP config: the read-only library tools, and nothing else."""
    path = tmp / "mcp.json"
    path.write_text(json.dumps({"mcpServers": {"verso": {
        "command": sys.executable, "args": ["-I", str(HERE / "verso_mcp.py")],
        "env": {"VERSO_DATA": str(config.LIBRARY)}}}}))
    return path


class Handler(BaseHTTPRequestHandler):
    server_version = "verso-ai"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    # ── checks
    def origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        return origin is None or self.known(origin)

    @staticmethod
    def known(origin) -> bool:
        return origin in ORIGINS or (origin is not None and origin in LINKS.origins())

    def remote(self) -> bool:
        """Asked by a web app on another address (one the user connected)."""
        origin = self.headers.get("Origin")
        return origin is not None and origin not in ORIGINS

    def engine_error(self, error: str) -> str:
        """What went wrong, without this computer's folders and addresses when a web app elsewhere asks."""
        if not self.remote() or error == "Cancelled.":
            return error
        return "The AI on this computer could not answer. Try it in Verso on this computer (the desktop app) to see why."

    def connected(self) -> list[str]:
        """The connected addresses the asker may know of: a web app on another address sees only itself."""
        return [o for o in LINKS.origins() if not self.remote() or o == self.headers.get("Origin")]

    def host_ok(self) -> bool:
        return self.headers.get("Host", "") in (f"127.0.0.1:{PORT}", f"localhost:{PORT}")

    def guard(self) -> bool:
        if not self.host_ok():
            self.reply(421, {"error": "unknown host"})
        elif not self.origin_ok():
            self.reply(403, {"error": "origin not allowed"})
        elif self.headers.get("X-Verso-AI") != "1":
            self.reply(403, {"error": "missing X-Verso-AI header"})
        else:
            return True
        return False

    def reply(self, status: int, obj) -> None:
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        origin = self.headers.get("Origin")
        if self.known(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            self.reply(413, {"error": "too large"})
            return None
        try:
            data = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            self.reply(400, {"error": "bad json"})
            return None
        if not isinstance(data, dict):
            self.reply(400, {"error": "expected an object"})
            return None
        return data

    # ── routes
    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        if not self.host_ok() or not self.known(origin):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Verso-AI")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def own_page(self, status: int, made) -> None:
        body, headers = made
        self.send_response(status)
        for k, v in {**headers, "Cache-Control": "no-store", "Content-Length": str(len(body))}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def connect_ask(self):
        """GET /connect?origin=…: the helper's own page that asks the user."""
        if not self.host_ok():
            return self.reply(421, {"error": "unknown host"})
        origin = (parse_qs(urlsplit(self.path).query).get("origin") or [""])[0]
        token = LINKS.ask(origin)
        if not token:
            return self.own_page(400, connect.refused_page("Only a Verso on an https:// address (or on this computer) can be connected."))
        self.own_page(200, connect.ask_page(origin, token))

    def connect_allow(self):
        """POST /connect: Allow was pressed on that page (and only there: same origin, one-time token)."""
        n = self.headers.get("Content-Length") or "0"
        if not self.host_ok() or self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
            return self.own_page(403, connect.refused_page("This can only be allowed from the helper's own page."))
        if not n.isdigit() or int(n) > 2000:
            return self.own_page(400, connect.refused_page("That request was not understood."))
        form = parse_qs(self.rfile.read(int(n)).decode("utf-8", "replace"))
        origin = LINKS.allow((form.get("token") or [""])[0])
        if not origin:
            return self.own_page(400, connect.refused_page("This page is too old. Close it and press Connect in Verso again."))
        config.save(config.merge(config.load(), {"enabled": True}))       # the page said so
        self.own_page(200, connect.done_page(origin))

    def do_GET(self):
        if urlsplit(self.path).path == "/connect":
            return self.connect_ask()
        if not self.guard():
            return
        cfg = config.load()
        if self.path == "/status":
            web = self.remote()
            sign = signed_in(cfg) if cfg["enabled"] else None
            if web and sign:           # only whether it works, not which models or account this computer has
                sign = {"loggedIn": bool(sign.get("loggedIn")), **({"error": self.engine_error(sign["error"])} if sign.get("error") else {})}
            return self.reply(200, {"enabled": cfg["enabled"], "engine": cfg["engine"], "model": cfg["model"],
                                    "features": {k: v and (not web or k in WEB_FEATURES) for k, v in cfg["features"].items()},
                                    "web": web, "busy": JOB.locked(),
                                    "signIn": sign})
        if self.path == "/settings":
            if self.remote():       # no login command when it would name a folder here
                return self.reply(200, {"login": "" if cfg["separate_profile"] else config.login_command(cfg), "connected": self.connected()})
            return self.reply(200, {"settings": cfg, "labels": config.FEATURES,
                                    "login": config.login_command(cfg), "connected": self.connected()})
        self.reply(404, {"error": "not found"})

    def do_PUT(self):
        if not self.guard():
            return
        if self.path != "/settings":
            return self.reply(404, {"error": "not found"})
        if self.remote():
            return self.reply(403, {"error": "AI settings can only be changed in Verso on this computer (the desktop app)."})
        data = self.body()
        if data is None:
            return
        cfg = config.merge(config.load(), data)
        config.save(cfg)
        STATE["status"] = (0.0, None)
        self.reply(200, {"settings": cfg, "login": config.login_command(cfg)})

    def do_POST(self):
        if self.path == "/connect":
            return self.connect_allow()
        if not self.guard():
            return
        if self.path == "/disconnect":
            data = self.body()
            if data is None:
                return
            origin = str(data.get("origin") or "")
            if self.remote() and origin != self.headers.get("Origin"):
                return self.reply(403, {"error": "A web app can only disconnect itself."})
            LINKS.remove(origin)
            return self.reply(200, {"connected": self.connected()})
        if self.path == "/cancel":
            eng = STATE["engine"]
            if eng and (not self.remote() or STATE["asker"] == self.headers.get("Origin")):      # a web app: only its own job
                eng.cancel()
            return self.reply(200, {"ok": True})
        feature = self.path.strip("/")
        if feature not in config.FEATURES:
            return self.reply(404, {"error": "not found"})
        if self.remote() and feature not in WEB_FEATURES:
            return self.reply(403, {"error": "Ask your notes only works in Verso on this computer (the desktop app)."})
        data = self.body()
        if data is None:
            return
        cfg = config.load()
        if not cfg["enabled"]:
            return self.reply(409, {"error": "AI is off. Turn it on in AI settings."})
        if not cfg["features"].get(feature):
            return self.reply(409, {"error": f"“{config.FEATURES[feature]}” is switched off in AI settings."})
        text = str(data.get("text") or data.get("question") or data.get("description") or data.get("request") or "")
        if not text.strip():
            return self.reply(400, {"error": "nothing to work on"})
        if feature == "ask" and len(text.strip()) > MAX_QUESTION:
            return self.reply(400, {"error": f"A question can be at most {MAX_QUESTION} characters."})
        if feature == "write" and len(text.strip()) > MAX_HOW:
            return self.reply(400, {"error": f"A request can be at most {MAX_HOW} characters."})
        how = str(data.get("how") or "clearer")
        if feature == "rewrite" and len(how.strip()) > MAX_HOW:
            return self.reply(400, {"error": f"An instruction can be at most {MAX_HOW} characters."})
        if feature == "rewrite":
            system, prompt = prompts.rewrite(text, how)
        elif feature == "write":
            system, prompt = prompts.write(text)
        elif feature == "convert":
            system, prompt = prompts.convert(text)
        elif feature == "diagram":
            system, prompt = prompts.diagram(text)
        else:
            if cfg["engine"] != "claude":
                return self.reply(409, {"error": "Ask your notes needs the Claude Code engine."})
            system, prompt = prompts.ask(text)
        if not JOB.acquire(blocking=False):
            return self.reply(429, {"error": "The AI is busy with another request."})
        try:
            eng = config.make_engine(cfg)
            eng.timeout = TIMEOUT
            STATE["asker"] = self.headers.get("Origin")
            STATE["engine"] = eng
            start = time.monotonic()
            with tempfile.TemporaryDirectory(prefix="verso-ai-mcp.") as tmp:
                kw = {"mcp_config": mcp_config(Path(tmp)), "allowed_tools": ["mcp__verso"]} if feature == "ask" else {}
                res = eng.run(system, prompt, **kw)
        finally:
            STATE["engine"] = None
            JOB.release()
        if res.error:
            return self.reply(502, {"error": self.engine_error(res.error), "usage_pct": res.usage_pct})
        out = res.text if feature == "ask" else prompts.clean(res.text)
        self.reply(200, {"text": out, "usage_pct": res.usage_pct, "seconds": round(time.monotonic() - start, 1)})


def main() -> int:
    if sys.stdout is None or sys.stderr is None:     # windowless (pythonw on Windows): log to a file
        config.DATA.mkdir(parents=True, exist_ok=True)
        log = open(config.DATA / "helper.log", "w", encoding="utf-8", buffering=1)
        sys.stdout = sys.stdout or log
        sys.stderr = sys.stderr or log
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    srv.daemon_threads = True
    signal.signal(signal.SIGTERM, lambda *a: threading.Thread(target=srv.shutdown, daemon=True).start())
    print(f"verso-ai on http://{HOST}:{PORT} (library {config.LIBRARY}, settings {config.PATH})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
