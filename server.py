#!/usr/bin/env python3
"""Verso - the web app's server.

Two parts, so the web app and the desktop app share ONE copy of everything that touches your pages:
  - this file (Python stdlib): the front door. It checks every request (Host header, the X-Verso header on
    writes) and, when the Sign in add-on is on, the sign-in session (auth.py: password, authenticator app,
    email codes, passkeys). Signed-out browsers get only the sign-in page and its files.
  - core/serve.js (Node): everything else - pages, folders, History, the Bin, uploads, backups, add-ons,
    Sync. The desktop app runs the very same core (core/app.js). This server starts it as a child on a free
    127.0.0.1 port with a random token, passes each checked request on, and restarts it if it stops.

Data lives in $VERSO_DATA (default ~/Appdata/verso); see core/store.js for the layout. auth.json (the sign-in
account) is only ever read and written here.
"""
import http.client
import json
import os
import re
import secrets
import shutil
import signal
import subprocess  # nosec B404 - only to run Verso's own core (node core/serve.js)
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

import auth

HERE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("VERSO_DATA") or Path.home() / "Appdata" / "verso")
HOST = os.environ.get("VERSO_HOST", "127.0.0.1")
PORT = int(os.environ.get("VERSO_PORT", "8470"))
# Host headers we answer to (blocks DNS-rebinding); add a proxy name via VERSO_HOSTS.
ALLOWED_HOSTS = {"localhost", "127.0.0.1", "[::1]"} | {
    h.strip().lower() for h in os.environ.get("VERSO_HOSTS", "").split(",") if h.strip()}
CORE = HERE / "core" / "serve.js"
MAX_BODY = 60 * 1024 * 1024                  # pages, uploads, JSON (the core checks its own limits too)
MAX_RESTORE = 4 * 1024 * 1024 * 1024         # a backup to restore (no zip64: at most 4 GB)
AUTH = auth.Auth(DATA)
# Response headers passed back from the core (everything else it sends is about the connection).
PASS_HEADERS = {"content-type", "content-length", "etag", "content-security-policy", "content-disposition",
                "cache-control", "x-version", "x-modified", "x-content-type-options", "referrer-policy", "x-robots-tag"}


def move_legacy_library():
    """Verso was called Plume until 2026-12-16: move an old ~/Appdata/plume library to the new place once
    (only when the data folder is the default and doesn't exist yet). Runs before dirs() makes the folder;
    the core then renames old *.plume files (core/store.js migrateLegacy)."""
    old = Path.home() / "Appdata" / "plume"
    if not os.environ.get("VERSO_DATA") and not DATA.exists() and old.is_dir():
        old.rename(DATA)


def dirs():
    for d in ("docs", "media", "trash", "trash/media", "history"):
        (DATA / d).mkdir(parents=True, exist_ok=True)


def write_atomic(p, data):
    tmp = p.with_name(f"{p.name}.{os.getpid()}.{os.urandom(4).hex()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, p)


def load_installed():
    try:
        x = json.loads((DATA / "extensions.json").read_text())
        if isinstance(x.get("installed"), dict):
            return x
    except (OSError, ValueError, AttributeError):
        pass
    return {"installed": {}}


def signin_installed():
    # Only the installed list counts, not the catalog: if the add-on's folder went missing, the lock stays on
    return auth.EXT_ID in load_installed()["installed"]


def signin_on():
    """Sign-in is enforced: the add-on is installed and its account has been made."""
    return signin_installed() and AUTH.has_account()


def uninstall_signin():
    x = load_installed()
    x["installed"].pop(auth.EXT_ID, None)
    write_atomic(DATA / "extensions.json", json.dumps(x, indent=1, sort_keys=True).encode())


# ------------------------------------------------------------------- the core
class Core:
    """node core/serve.js for the library in DATA: started on first use, restarted when it stops (or when
    DATA changes, as the tests do), stopped with this server. Requests carry its random token."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.port = 0
        self.token = ""
        self.data = None
        self.started = 0.0
        self.why = ""

    @staticmethod
    def node():
        return os.environ.get("VERSO_NODE") or shutil.which("node") or shutil.which("nodejs")

    def ensure(self):
        """The core's port (starting it if needed); raises RuntimeError with a plain reason."""
        with self.lock:
            alive = self.proc is not None and self.proc.poll() is None
            if alive and self.data == DATA:
                return self.port
            if alive:
                self._stop()
            if time.time() - self.started < 1:
                raise RuntimeError(self.why or "Verso's core is starting")
            self.started = time.time()
            node = self.node()
            if not node:
                self.why = "Verso needs Node.js (version 20 or newer) on the computer that runs it. Install it, then restart Verso."
                raise RuntimeError(self.why)
            token = secrets.token_hex(32)
            env = {**os.environ, "VERSO_CORE_TOKEN": token, "VERSO_DATA": str(DATA)}
            try:
                proc = subprocess.Popen(   # nosec B603 - fixed argv: node, our own core/serve.js, the data folder
                    [node, str(CORE), "--data", str(DATA)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
            except OSError as e:
                self.why = f"Verso's core could not start ({e.strerror or e})"
                raise RuntimeError(self.why)
            line = proc.stdout.readline()          # {"port": N} once it listens
            try:
                port = int(json.loads(line)["port"])
            except (ValueError, KeyError, TypeError):
                proc.kill()
                self.why = "Verso's core stopped while starting (see the log above)"
                raise RuntimeError(self.why)
            threading.Thread(target=self._drain, args=(proc,), daemon=True).start()
            self.proc, self.port, self.token, self.data, self.why = proc, port, token, DATA, ""
            return port

    @staticmethod
    def _drain(proc):
        for line in proc.stdout:   # the core logs to stderr; anything on stdout just passes through
            sys.stdout.write(line.decode("utf-8", "replace"))

    def _stop(self):
        p, self.proc = self.proc, None
        self.started = 0.0                        # stopped on purpose: the next request may start it at once
        if not p:
            return
        try:
            p.stdin.close()                       # the core stops when its stdin closes
            p.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            p.kill()

    def stop(self):
        with self.lock:
            self._stop()

    def watchdog(self):
        """Keep it running, so Sync works even when nobody has the editor open."""
        while True:
            try:
                self.ensure()
            except RuntimeError as e:
                print(f"core: {e}", flush=True)
            time.sleep(15)


CORE_PROC = Core()


# While sign-in is on, a browser without a session gets only these: the sign-in page and what it loads.
PUBLIC_GET_PREFIXES = ("/static/", "/ext/", "/s/")   # /s/<token>: a page shared with a secret link (core/share.js)
PUBLIC_GETS = {"/", "/favicon.ico", "/api/auth/state"}   # "/" (and /static/index.html) = the sign-in page


class Handler(auth.AuthRoutes, BaseHTTPRequestHandler):
    server_version = "Verso"
    protocol_version = "HTTP/1.1"
    AUTH = AUTH
    signin_installed = staticmethod(signin_installed)
    uninstall_signin = staticmethod(uninstall_signin)

    def log_message(self, fmt, *args):
        if os.environ.get("VERSO_QUIET") != "1":
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    # ---------------------------------------------------------------- helpers
    def send(self, code, body=b"", ctype="application/json", headers=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-cache")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code, obj):
        self.send(code, json.dumps(obj))

    def error(self, code, msg, **extra):
        # An unread request body would be parsed as the next request on this
        # keep-alive connection: drain small ones, drop the connection otherwise.
        if not self._read:
            n = int(self.headers.get("Content-Length") or 0)
            if 0 < n <= 1024 * 1024:
                self.rfile.read(n)
            elif n:
                self.close_connection = True
            self._read = True
        self.json(code, {"error": msg, **extra})

    def body(self, limit):
        n = int(self.headers.get("Content-Length") or 0)
        self._read = True
        if n > limit:
            self.close_connection = True
            raise ValueError("too large")
        return self.rfile.read(n)

    def json_body(self, limit=200_000):
        """The request's JSON object, or None after answering 400."""
        try:
            req = json.loads(self.body(limit) or b"{}")
            if isinstance(req, dict):
                return req
        except ValueError:
            pass
        self.error(400, "bad json")
        return None

    def host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        host = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        return host in ALLOWED_HOSTS

    def guard(self, write):
        """Reject foreign Host headers; writes also need our custom header, which a
        cross-site form or simple fetch cannot send without a CORS preflight we never grant."""
        self._read = False
        if not self.host_ok():
            self.error(421, "unknown host")
            return False
        if write and self.headers.get("X-Verso") != "1":
            self.error(403, "missing X-Verso header")
            return False
        # One reading of the path for everyone: the core's URL parser would resolve "." and ".." segments
        # (also as %2e, and with \ as a separator), so "/static/../api/docs" would pass the check below as
        # /static/ yet reach /api/docs. Verso never makes such paths: refuse them.
        raw = urlsplit(self.path).path
        if not raw.startswith("/") or any(seg in (".", "..") for seg in re.split(r"[/\\]", unquote(raw))) or "\\" in raw:
            self.error(400, "bad path")
            return False
        # Sign-in (auth.py): without a session only the sign-in page and its files are answered.
        self.sess, self.locked = None, False
        if signin_on():
            self.sess = AUTH.session(self.cookie_token())
            if not self.sess:
                path = unquote(urlsplit(self.path).path)
                if self.command in ("GET", "HEAD"):
                    public = path in PUBLIC_GETS or path.startswith(PUBLIC_GET_PREFIXES)
                else:
                    public = self.command == "POST" and path in auth.PUBLIC_POSTS
                if not public:
                    self.error(401, "Sign in first.", signin=True)
                    return False
                self.locked = True
        return True

    def route(self):
        return unquote(urlsplit(self.path).path)

    # ------------------------------------------------------------- passing on
    def proxy(self, path=None, body=None, extra=None):
        """Pass this (checked) request to the core and its answer back. `path` replaces the request's path
        (the sign-in page), `body` a body already read; otherwise the body streams through as it comes."""
        n = int(self.headers.get("Content-Length") or 0)
        limit = MAX_RESTORE if self.route() == "/api/backup/restore" else MAX_BODY
        if body is None and n > limit:
            return self.error(413, "This backup is too large to restore (over 4 GB)." if limit == MAX_RESTORE else "too large")
        try:
            port = CORE_PROC.ensure()
        except RuntimeError as e:
            return self.error(503, str(e))
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=600)
        try:
            u = urlsplit(self.path)       # always origin-form ("/path?query"), even if the client sent a full URL
            conn.putrequest(self.command, path or (u.path + ("?" + u.query if u.query else "")), skip_host=True, skip_accept_encoding=True)
            conn.putheader("Host", "core")
            conn.putheader("X-Verso-Core", CORE_PROC.token)
            for h in ("Content-Type", "X-Verso", "X-Base-Version", "X-Snapshot", "X-Filename", "If-None-Match"):
                if self.headers.get(h) is not None:
                    conn.putheader(h, self.headers[h])
            data = body if body is not None else None
            length = len(data) if data is not None else (n if self.command not in ("GET", "HEAD") else 0)
            if self.command not in ("GET", "HEAD"):
                conn.putheader("Content-Length", str(length))
            conn.endheaders()
            if data is not None:
                conn.send(data)
            else:
                left = length
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        self.close_connection = True
                        break
                    conn.send(chunk)
                    left -= len(chunk)
            self._read = True
            r = conn.getresponse()
            self.send_response(r.status)
            for k, v in r.getheaders():
                if k.lower() in PASS_HEADERS:
                    self.send_header(k, v)
            for k, v in ((extra(r.status) if callable(extra) else extra) or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (OSError, http.client.HTTPException) as e:
            self.close_connection = True
            try:
                self.error(502, f"Verso's core did not answer ({e})")
            except OSError:
                pass
        finally:
            conn.close()

    # ----------------------------------------------------------------- routes
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.guard(False):
            return
        path = self.route()
        if path.startswith("/api/auth/"):
            return self.auth_get(path)
        if path in ("/", "/static/index.html") and self.locked:
            return self.proxy("/__login")
        if path == "/__login":
            return self.error(404, "not found")
        return self.proxy()

    def do_PUT(self):
        if self.guard(True):
            self.proxy()

    def do_DELETE(self):
        if self.guard(True):
            self.proxy()

    def do_POST(self):
        if not self.guard(True):
            return
        path = self.route()
        if path.startswith("/api/auth/"):
            return self.auth_post(path)
        if path == "/api/extensions":
            # removing Sign in unlocks everything: only with the password (auth.py a_remove does the rest)
            req = self.json_body()
            if req is None:
                return
            if req.get("id") == auth.EXT_ID and req.get("action") == "remove" and AUTH.has_account():
                if not self.password_ok(AUTH.load(), req):
                    return

                def removed(status):        # the account goes only once the add-on really is removed
                    if status != 200:
                        return {}
                    AUTH.reset()
                    auth.log("sign-in removed (from Extensions)")
                    return self.cookie(None)
                return self.proxy(body=json.dumps(req).encode(), extra=removed)
            return self.proxy(body=json.dumps(req).encode())
        self.proxy()


def reset_signin():
    """`python3 server.py reset-signin`: forgot the password or lost the phone. Removes the sign-in
    account and the add-on (anyone who can run this can read the files anyway). Pages stay."""
    had = AUTH.has_account()
    AUTH.reset()
    uninstall_signin()
    print("Sign-in removed: Verso opens without a password. Install Sign in again from Extensions to set it up anew."
          if had else "There was no sign-in account. Verso opens without a password.")


def main():
    if sys.argv[1:] == ["reset-signin"]:
        return reset_signin()
    move_legacy_library()
    dirs()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    threading.Thread(target=CORE_PROC.watchdog, daemon=True).start()
    shown = 'localhost' if HOST in ('127.0.0.1', '0.0.0.0') else HOST  # nosec B104 - only the log text; the bind is HOST (127.0.0.1 unless VERSO_HOST says otherwise)
    print(f"Verso on http://{shown}:{PORT}  data: {DATA}", flush=True)
    # In the container this is PID 1, which gets no default SIGTERM action: without a handler
    # `podman stop` waits out its timeout and then SIGKILLs, possibly in the middle of a save.
    def on_term(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, on_term)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        CORE_PROC.stop()


if __name__ == "__main__":
    main()
