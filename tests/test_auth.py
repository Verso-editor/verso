"""Sign in add-on tests (auth.py + server.py's lock): python3 -m unittest discover -s tests

Runs a real server on a free port with its own library in a temp folder (server.DATA points there for
this class only, so test_server.py's folder is never touched). Email goes to a tiny SMTP sink on 127.0.0.1;
passkeys are made with the cryptography package, the same way a browser's authenticator signs.
"""
import hashlib
import http.client
import json
import os
import re
import socketserver
import struct
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
from pathlib import Path
from urllib.parse import unquote

os.environ["VERSO_QUIET"] = "1"
os.environ.setdefault("VERSO_DATA", tempfile.mkdtemp(prefix="verso-auth-test-"))   # never the real library
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import auth  # noqa: E402
import server  # noqa: E402

PW = "correct horse battery"
ORIGIN = "http://localhost"


class Sink(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    mails = []


class SmtpHandler(socketserver.StreamRequestHandler):
    """Just enough SMTP for smtplib: EHLO, MAIL, RCPT, DATA, QUIT. Keeps each message."""
    def handle(self):
        w = lambda s: self.wfile.write((s + "\r\n").encode())
        w("220 sink")
        while True:
            line = self.rfile.readline().decode(errors="replace").strip()
            if not line:
                return
            cmd = line.split()[0].upper()
            if cmd in ("EHLO", "HELO"):
                w("250 sink")
            elif cmd == "DATA":
                w("354 go")
                body = []
                while (l := self.rfile.readline().decode(errors="replace")) not in (".\r\n", ""):
                    body.append(l)
                Sink.mails.append("".join(body))
                w("250 kept")
            elif cmd == "QUIT":
                w("221 bye")
                return
            else:
                w("250 ok")


class AuthTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # its own library (a new temp folder) for this class; test_server.py's folder is put back after
        cls.old_data = server.DATA
        server.DATA = server.AUTH.data = Path(tempfile.mkdtemp(prefix="verso-auth-test-"))
        server.dirs()
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.sink = Sink(("127.0.0.1", 0), SmtpHandler)
        threading.Thread(target=cls.sink.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.sink.shutdown()
        cls.sink.server_close()
        server.DATA = server.AUTH.data = cls.old_data

    def setUp(self):
        self.off()
        Sink.mails.clear()
        self.cookie = None

    def tearDown(self):
        self.off()

    def off(self):
        server.AUTH.reset()
        server.uninstall_signin()

    # ------------------------------------------------------------ helpers
    def req(self, method, path, body=None, cookie=None, headers=None, write=True):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-Verso": "1"} if write else {}
        if cookie:
            h["Cookie"] = f"{auth.COOKIE}={cookie}"
        h.update(headers or {})
        if isinstance(body, dict):
            body, h["Content-Type"] = json.dumps(body), "application/json"
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        try:
            data = json.loads(data)
        except ValueError:
            pass
        return r.status, data, r

    def post(self, path, body, cookie=None, **kw):
        return self.req("POST", path, body, cookie=cookie, **kw)

    def token(self, r):
        m = re.search(auth.COOKIE + r"=([^;]*)", r.getheader("Set-Cookie") or "")
        return m.group(1) if m else None

    def setup_account(self):
        self.assertEqual(self.post("/api/extensions", {"action": "install", "id": "signin"})[0], 200)
        st, data, r = self.post("/api/auth/setup", {"user": "Owner", "password": PW})
        self.assertEqual((st, data), (200, {"ok": True}))
        self.cookie = self.token(r)
        return self.cookie

    def login(self, user="owner", password=PW):
        return self.post("/api/auth/login", {"user": user, "password": password})

    def totp_on(self):
        st, data, _ = self.post("/api/auth/totp", {"action": "start"}, self.cookie)
        self.assertEqual(st, 200)
        secret = data["secret"]
        code = auth.hotp(auth.totp_secret_bytes(secret), int(time.time() // 30))
        st, data, _ = self.post("/api/auth/totp", {"action": "confirm", "code": code}, self.cookie)
        self.assertEqual(st, 200, data)
        return secret, data["backup"]

    # ------------------------------------------------------------ the lock
    def test_open_until_installed_and_account_made(self):
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)
        self.post("/api/extensions", {"action": "install", "id": "signin"})
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)            # installed, no account yet
        self.assertEqual(self.req("GET", "/api/auth/state")[1], {"installed": True, "account": False, "signedIn": False})
        self.assertEqual(self.post("/api/auth/totp", {"action": "start"})[0], 400)   # nothing to change yet
        st, data, r = self.post("/api/auth/setup", {"user": "Owner", "password": PW})
        cookie = r.getheader("Set-Cookie")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        self.assertNotIn("Secure", cookie)                                     # http://localhost
        self.assertEqual(self.post("/api/auth/setup", {"user": "x", "password": PW + "x"})[0], 409)
        self.assertEqual(oct((Path(server.DATA) / "auth.json").stat().st_mode & 0o777), "0o600")
        saved = (Path(server.DATA) / "auth.json").read_text()
        self.assertNotIn(PW, saved)
        self.assertNotIn(self.token(r), saved)                                 # sessions only as hashes

    def test_setup_rules(self):
        self.post("/api/extensions", {"action": "install", "id": "signin"})
        self.assertEqual(self.post("/api/auth/setup", {"user": "Owner", "password": "short"})[0], 400)
        self.assertEqual(self.post("/api/auth/setup", {"user": "a<b>", "password": PW})[0], 400)
        self.off()
        self.assertEqual(self.post("/api/auth/setup", {"user": "Owner", "password": PW})[0], 400)  # not installed

    def test_everything_locked_without_a_session(self):
        self.req("PUT", "/api/docs/Secret", b"top secret")
        (Path(server.DATA) / "media" / "pic.png").write_bytes(b"\x89PNG")
        self.setup_account()
        for method, path, body in [("GET", "/api/docs", None), ("GET", "/api/docs/Secret", None), ("GET", "/media/pic.png", None),
                                   ("GET", "/api/search?q=secret", None), ("GET", "/api/trash", None), ("GET", "/api/history/Secret", None),
                                   ("GET", "/api/extensions", None), ("PUT", "/api/docs/Secret", b"x"), ("DELETE", "/api/docs/Secret", None),
                                   ("POST", "/api/rename", {"from": "Secret", "to": "S"}), ("POST", "/api/media", b"x"),
                                   ("POST", "/api/extensions", {"action": "remove", "id": "signin"}),
                                   ("POST", "/api/auth/totp", {"action": "start"}), ("POST", "/api/auth/remove", {"password": PW})]:
            st, data, _ = self.req(method, path, body)
            self.assertEqual((st, data.get("signin")), (401, True), f"{method} {path}")
            st, _, _ = self.req(method, path, body, cookie="made-up-token")
            self.assertEqual(st, 401, f"{method} {path} with a made-up cookie")
        st, page, _ = self.req("GET", "/", write=False)
        self.assertEqual(st, 200)
        self.assertIn(b"Sign in", page)
        self.assertNotIn(b"Secret", page)
        self.assertNotIn(b"app.js", page)                                      # the editor is not sent
        st, page, r = self.req("GET", "/static/index.html", write=False)
        self.assertNotIn(b"app.js", page)
        self.assertIn("frame-ancestors 'none'", r.getheader("Content-Security-Policy"))
        for path in ("/static/app.css", "/static/theme-boot.js", "/ext/signin/login.js", "/favicon.ico", "/api/auth/state"):
            self.assertEqual(self.req("GET", path, write=False)[0], 200, path)
        self.assertEqual(self.req("GET", "/api/docs/Secret", cookie=self.cookie)[1], b"top secret")
        self.assertIn(b"app.js", self.req("GET", "/", cookie=self.cookie, write=False)[1])

    def test_shared_pages_open_to_anyone_with_the_link(self):
        self.req("PUT", "/api/docs/Public%20plan", b"title: Public plan\n\nfor everyone")
        self.req("PUT", "/api/docs/Secret", b"top secret")
        st, made, _ = self.post("/api/shares", {"action": "create", "name": "Public plan"})
        self.assertEqual(st, 200, made)
        self.setup_account()
        st, page, r = self.req("GET", "/s/" + made["token"], write=False)
        self.assertEqual(st, 200)
        self.assertIn(b"for everyone", page)
        self.assertNotIn(b"top secret", page)
        self.assertTrue(r.getheader("Content-Security-Policy").startswith("sandbox "))
        self.assertIn("noindex", r.getheader("X-Robots-Tag"))
        self.assertEqual(self.req("GET", "/s/" + "A" * 32, write=False)[0], 404)
        for method, path, body in [("GET", "/api/shares", None), ("POST", "/api/shares", {"action": "create", "name": "Secret"}),
                                   ("POST", "/s/" + made["token"], b"x")]:
            self.assertEqual(self.req(method, path, body)[0], 401, f"{method} {path}")
        st, data, _ = self.post("/api/shares", {"action": "remove", "token": made["token"]}, self.cookie)
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", "/s/" + made["token"], write=False)[0], 404)

    def test_dot_segments_cannot_slip_past_the_lock(self):
        self.req("PUT", "/api/docs/Secret", b"top secret")
        self.setup_account()
        for path in ("/static/../api/docs", "/static/../api/docs/Secret", "/static/%2e%2e/api/docs/Secret",
                     "/static/%2E%2E/api/docs", "/ext/x/../../api/docs", "/static/..%5capi/docs", "/s/./../api/docs",
                     "/static\\..\\api/docs"):
            st, data, _ = self.req("GET", path, write=False)
            self.assertIn(st, (400, 401), path)
            self.assertNotIn(b"top secret", data if isinstance(data, bytes) else json.dumps(data).encode(), path)
        # signed in, a dotted path can't skip the password check for removing Sign in
        st, _, _ = self.post("/api/x/../extensions", {"action": "remove", "id": "signin"}, self.cookie)
        self.assertEqual(st, 400)
        self.assertTrue(server.AUTH.has_account())

    def test_failed_removal_keeps_the_account(self):
        from unittest import mock
        self.setup_account()
        with mock.patch.object(server.CORE_PROC, "ensure", side_effect=RuntimeError("core is starting")):
            st, _, r = self.post("/api/extensions", {"action": "remove", "id": "signin", "password": PW}, self.cookie)
        self.assertEqual(st, 503)
        self.assertTrue(server.AUTH.has_account(), "the core did not remove the add-on: the account stays")
        self.assertIsNone(r.getheader("Set-Cookie"))
        st, _, r = self.post("/api/extensions", {"action": "remove", "id": "signin", "password": PW}, self.cookie)
        self.assertEqual(st, 200)
        self.assertFalse(server.AUTH.has_account())
        self.assertIn("Max-Age=0", r.getheader("Set-Cookie"))

    def test_login_with_password_only(self):
        self.setup_account()
        self.assertEqual(self.login(password="wrong password")[0], 401)
        self.assertEqual(self.login(user="someone", password=PW)[0], 401)
        st, data, r = self.login(user="  OWNER ")                              # name: any case, spaces trimmed
        self.assertEqual((st, data), (200, {"ok": True}))
        tok = self.token(r)
        self.assertEqual(self.req("GET", "/api/docs", cookie=tok)[0], 200)
        st, _, r = self.post("/api/auth/logout", {}, tok)
        self.assertIn("Max-Age=0", r.getheader("Set-Cookie"))
        self.assertEqual(self.req("GET", "/api/docs", cookie=tok)[0], 401)

    def test_wrong_tries_make_you_wait(self):
        self.setup_account()
        for _ in range(auth.FREE_TRIES):
            self.assertEqual(self.login(password="nope nope nope")[0], 401)
        st, data, _ = self.login()                                             # even the right password waits
        self.assertEqual(st, 429)
        self.assertGreater(data["wait"], 0)
        server.AUTH.wait_until = 0
        self.assertEqual(self.login()[0], 200)
        self.assertEqual(server.AUTH.fails, 0)

    def test_lockout_wait_weaker(self):
        w = auth.wait_weaker
        self.assertTrue(w(60, 0))            # automatic climbs to 15 min: a fixed minute is weaker
        self.assertTrue(w(300, 0))
        self.assertFalse(w(900, 0))
        self.assertFalse(w(3600, 0))
        self.assertTrue(w(0, 3600))          # automatic starts at 30 s
        self.assertTrue(w(60, 300))
        self.assertFalse(w(300, 60))
        self.assertFalse(w(0, 0))

    def test_lockout_settings(self):
        self.setup_account()
        st, data, _ = self.req("GET", "/api/auth/state", cookie=self.cookie, write=False)
        self.assertEqual(data["lockout"], {"tries": 5, "wait": 0, "idle": auth.SESSION_IDLE})
        # stricter: no password needed
        st, data, _ = self.post("/api/auth/lockout", {"tries": 3, "wait": 3600, "idle": 3600}, self.cookie)
        self.assertEqual(st, 200, data)
        # a choice that is not offered
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 4, "wait": 3600, "idle": 3600}, self.cookie)[0], 400)
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 3, "wait": False, "idle": 3600}, self.cookie)[0], 400)
        # weaker without / with the password
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 10, "wait": 3600, "idle": 3600}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 3, "wait": 60, "idle": 3600, "password": "wrong wrong"}, self.cookie)[0], 403)
        server.AUTH.succeeded()
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 3, "wait": 3600, "idle": 3600, "password": PW}, self.cookie)[0], 200)
        # three wrong tries lock for an hour
        for _ in range(3):
            self.assertEqual(self.login(password="nope nope nope")[0], 401)
        st, data, _ = self.login()
        self.assertEqual(st, 429)
        self.assertGreater(data["wait"], 3500)
        server.AUTH.succeeded()
        # an idle hour signs the device out
        a = server.AUTH.load()
        for s in a["sessions"].values():
            s["seen"] -= 3601
        server.AUTH.save(a)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.cookie)[0], 401)

    def test_forwarded_proto_only_counts_for_proxy_names(self):
        self.setup_account()
        body = {"user": "owner", "password": PW}
        _, _, r = self.post("/api/auth/login", body, headers={"X-Forwarded-Proto": "https"})
        self.assertNotIn("Secure", r.getheader("Set-Cookie"))                  # localhost: nobody in between
        server.ALLOWED_HOSTS.add("notes.example.com")
        try:
            _, _, r = self.post("/api/auth/login", body, headers={"Host": "notes.example.com", "X-Forwarded-Proto": "https"})
            self.assertIn("; Secure", r.getheader("Set-Cookie"))               # behind an HTTPS proxy
        finally:
            server.ALLOWED_HOSTS.discard("notes.example.com")

    # ------------------------------------------------------------- app codes
    def test_authenticator_app(self):
        self.setup_account()
        st, data, _ = self.post("/api/auth/totp", {"action": "start"}, self.cookie)
        self.assertTrue(data["uri"].startswith("otpauth://totp/Verso%3AOwner?secret=" + data["secret"]))
        if auth.segno:
            self.assertTrue(data["qr"].startswith("data:image/svg+xml"))
            self.assertIn("xmlns", unquote(data["qr"]))                    # a standalone SVG, or <img> shows nothing
        st, _, _ = self.post("/api/auth/totp", {"action": "confirm", "code": "000000"}, self.cookie)
        self.assertEqual(st, 400)                                              # not on with a wrong code
        self.assertFalse(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["totp"]["on"])
        key = auth.totp_secret_bytes(data["secret"])
        st, data, _ = self.post("/api/auth/totp", {"action": "confirm", "code": auth.hotp(key, int(time.time() // 30))}, self.cookie)
        self.assertEqual(st, 200)
        self.assertEqual(len(data["backup"]), auth.BACKUP_CODES)               # first second step: backup codes, once
        self.assertEqual(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["backupLeft"], auth.BACKUP_CODES)
        # signing in now needs the password AND a code
        st, data, r = self.login()
        self.assertEqual((st, data["step"], data["methods"]), (200, "second", ["totp"]))
        self.assertIsNone(self.token(r))
        ticket = data["ticket"]
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "totp", "code": "123456"})[0], 401)
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "email", "code": "123456"})[0], 400)
        step = int(time.time() // 30) + 1                                      # the one used for setup is spent
        st, _, r = self.post("/api/auth/verify", {"ticket": ticket, "method": "totp", "code": auth.hotp(key, step)})
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.token(r))[0], 200)
        # the same code never works twice, and a used ticket is gone
        t2 = self.login()[1]["ticket"]
        self.assertEqual(self.post("/api/auth/verify", {"ticket": t2, "method": "totp", "code": auth.hotp(key, step)})[0], 401)
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "totp", "code": auth.hotp(key, step + 1)})[0], 401)
        # turning it off needs the password
        self.assertEqual(self.post("/api/auth/totp", {"action": "off", "password": "wrong"}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/totp", {"action": "off", "password": PW}, self.cookie)[0], 200)
        self.assertEqual(self.login()[1], {"ok": True})

    def test_ticket_dies_after_five_wrong_codes(self):
        self.setup_account()
        self.totp_on()
        ticket = self.login()[1]["ticket"]
        for i in range(auth.FREE_TRIES):
            server.AUTH.wait_until = 0
            st, data, _ = self.post("/api/auth/verify", {"ticket": ticket, "method": "totp", "code": "000000"})
            self.assertEqual((st, data.get("restart")), (401, i == auth.FREE_TRIES - 1))
        server.AUTH.wait_until = 0
        st, data, _ = self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": "AAAAA-AAAAA"})
        self.assertEqual((st, data.get("restart")), (401, True))

    def test_backup_codes_work_once(self):
        self.setup_account()
        _, codes = self.totp_on()
        ticket = self.login()[1]["ticket"]
        st, _, r = self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": codes[0].lower().replace("-", " ")})
        self.assertEqual(st, 200)
        ticket = self.login()[1]["ticket"]
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": codes[0]})[0], 401)
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": codes[1]})[0], 200)
        # new codes need the password and replace the old ones
        self.assertEqual(self.post("/api/auth/backup", {"password": "x"}, self.cookie)[0], 403)
        st, data, _ = self.post("/api/auth/backup", {"password": PW}, self.cookie)
        ticket = self.login()[1]["ticket"]
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": codes[2]})[0], 401)
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": data["backup"][0]})[0], 200)

    # ----------------------------------------------------------------- email
    def smtp(self):
        return {"host": "127.0.0.1", "port": self.sink.server_address[1], "security": "none", "user": "", "from": "verso@example.com"}

    def code_in_last_mail(self):
        return re.search(r"Subject: .*?(\d{6})", Sink.mails[-1]).group(1)

    def test_email_codes(self):
        self.setup_account()
        bad = {**self.smtp(), "host": "smtp.example.com"}
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": bad}, self.cookie)[0], 400)  # plain only to this computer
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": {**self.smtp(), "from": "a\r\nBcc: x@y.z"}}, self.cookie)[0], 400)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp()}, self.cookie)[0], 200)
        st, _, _ = self.post("/api/auth/email", {"action": "test", "address": "me@example.com"}, self.cookie)
        self.assertEqual(st, 200)
        self.assertIn("To: me@example.com", Sink.mails[-1])
        self.assertEqual(self.post("/api/auth/email", {"action": "start", "address": "me@example.com"}, self.cookie)[0], 429)  # 30 s apart
        server.AUTH.pending.clear()
        self.assertEqual(self.post("/api/auth/email", {"action": "start", "address": "me@example.com"}, self.cookie)[0], 200)
        code = self.code_in_last_mail()
        self.assertEqual(self.post("/api/auth/email", {"action": "confirm", "code": "999999" if code != "999999" else "111111"}, self.cookie)[0], 400)
        st, data, _ = self.post("/api/auth/email", {"action": "confirm", "code": code}, self.cookie)
        self.assertEqual(st, 200)
        self.assertEqual(len(data["backup"]), auth.BACKUP_CODES)
        state = self.req("GET", "/api/auth/state", cookie=self.cookie)[1]
        self.assertEqual((state["email"]["on"], state["email"]["address"]), (True, "me@example.com"))
        self.assertNotIn("password", json.dumps(state["email"]["smtp"]).replace("passwordSet", ""))
        # signing in
        st, data, _ = self.login()
        self.assertEqual((data["methods"], data["email"]), (["email"], "m…@example.com"))
        ticket = data["ticket"]
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "email", "code": code})[0], 401)  # no code sent yet
        self.assertEqual(self.post("/api/auth/email-code", {"ticket": ticket})[0], 200)
        self.assertEqual(self.post("/api/auth/email-code", {"ticket": ticket})[0], 429)
        st, _, r = self.post("/api/auth/verify", {"ticket": ticket, "method": "email", "code": self.code_in_last_mail()})
        self.assertEqual(st, 200)
        self.assertEqual(self.post("/api/auth/email-code", {"ticket": ticket})[0], 401)  # ticket used up
        # while on, changing the mail server needs the password
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp()}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp(), "password": PW}, self.cookie)[0], 200)

    def test_mail_server_down(self):
        self.setup_account()
        dead = {**self.smtp(), "port": 1}
        self.post("/api/auth/email", {"action": "smtp", "smtp": dead}, self.cookie)
        st, data, _ = self.post("/api/auth/email", {"action": "test", "address": "me@example.com"}, self.cookie)
        self.assertEqual(st, 502)
        self.assertEqual(data["error"], auth.MAIL_FAILED)

    # -------------------------------------------------------------- passkeys
    def lh(self):
        return {"Host": f"localhost:{self.port}"}

    def make_passkey(self, kind="es256", origin=None, rp="localhost"):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec, ed25519
        priv = ec.generate_private_key(ec.SECP256R1()) if kind == "es256" else ed25519.Ed25519PrivateKey.generate()
        alg = -7 if kind == "es256" else -8
        spki = priv.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        st, o, _ = self.post("/api/auth/passkey", {"action": "options"}, self.cookie, headers=self.lh())
        self.assertEqual(st, 200, o)
        o = o["publicKey"]
        self.assertEqual((o["rp"]["id"], o["attestation"]), ("localhost", "none"))
        cid = os.urandom(16)
        cdj = json.dumps({"type": "webauthn.create", "challenge": o["challenge"], "origin": origin or f"http://localhost:{self.port}"}).encode()
        ad = hashlib.sha256(rp.encode()).digest() + bytes([0x45]) + struct.pack(">I", 0) + bytes(16) + struct.pack(">H", len(cid)) + cid + b"\xa0"
        cred = {"id": auth.b64u(cid), "clientDataJSON": auth.b64u(cdj), "authenticatorData": auth.b64u(ad),
                "publicKey": auth.b64u(spki), "alg": alg, "transports": ["internal"]}
        return priv, alg, cid, cred

    def sign_in_with(self, priv, alg, cid, ticket, count=1, origin=None, chal=None):
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        st, o, _ = self.post("/api/auth/passkey-options", {"ticket": ticket}, headers=self.lh())
        self.assertEqual(st, 200, o)
        self.assertIn(auth.b64u(cid), [c["id"] for c in o["publicKey"]["allowCredentials"]])
        cdj = json.dumps({"type": "webauthn.get", "challenge": chal or o["publicKey"]["challenge"],
                          "origin": origin or f"http://localhost:{self.port}"}).encode()
        ad = hashlib.sha256(b"localhost").digest() + bytes([0x05]) + struct.pack(">I", count)
        data = ad + hashlib.sha256(cdj).digest()
        sig = priv.sign(data, ec.ECDSA(hashes.SHA256())) if alg == -7 else priv.sign(data)
        return self.post("/api/auth/verify", {"ticket": ticket, "method": "passkey", "credential": {
            "id": auth.b64u(cid), "clientDataJSON": auth.b64u(cdj), "authenticatorData": auth.b64u(ad), "signature": auth.b64u(sig)}},
            headers=self.lh())

    @unittest.skipUnless(auth.HAVE_CRYPTO, "needs the cryptography package")
    def test_passkeys(self):
        self.setup_account()
        # made for another site, or another origin: refused
        _, _, _, cred = self.make_passkey(rp="evil.example")
        self.assertEqual(self.post("/api/auth/passkey", {"action": "add", "credential": cred, "on": True}, self.cookie, headers=self.lh())[0], 400)
        _, _, _, cred = self.make_passkey(origin="http://evil.example")
        self.assertEqual(self.post("/api/auth/passkey", {"action": "add", "credential": cred, "on": True}, self.cookie, headers=self.lh())[0], 400)
        # a P-256 key and an Ed25519 key
        priv, alg, cid, cred = self.make_passkey()
        st, data, _ = self.post("/api/auth/passkey", {"action": "add", "credential": cred, "on": True, "name": "Phone"}, self.cookie, headers=self.lh())
        self.assertEqual(st, 200, data)
        self.assertEqual(len(data["backup"]), auth.BACKUP_CODES)
        self.assertEqual(self.post("/api/auth/passkey", {"action": "add", "credential": cred}, self.cookie, headers=self.lh())[0], 400)  # challenge spent
        priv2, alg2, cid2, cred2 = self.make_passkey("ed25519")
        self.assertEqual(self.post("/api/auth/passkey", {"action": "add", "credential": cred2}, self.cookie, headers=self.lh())[0], 200)
        state = self.req("GET", "/api/auth/state", cookie=self.cookie, headers=self.lh())[1]
        self.assertEqual([k["name"] for k in state["passkey"]["keys"]], ["Phone", "Passkey 2"])
        self.assertTrue(state["passkey"]["on"])
        # passkey options at an IP address: refused, passkeys need a name
        self.assertEqual(self.post("/api/auth/passkey", {"action": "options"}, self.cookie)[0], 400)

        data = self.login()[1]
        self.assertEqual((data["methods"], data["passkeyHere"]), (["passkey"], False))     # 127.0.0.1 is not localhost
        ticket = self.post("/api/auth/login", {"user": "owner", "password": PW}, headers=self.lh())[1]["ticket"]
        st, _, r = self.sign_in_with(priv, alg, cid, ticket, count=5)
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.token(r))[0], 200)
        ticket = self.post("/api/auth/login", {"user": "owner", "password": PW}, headers=self.lh())[1]["ticket"]
        self.assertEqual(self.sign_in_with(priv2, alg2, cid2, ticket)[0], 200)
        # wrong origin, a replayed challenge, a key's counter going backwards, a wrong key: refused
        for kw in ({"origin": "http://evil.example"}, {"chal": auth.b64u(os.urandom(32))}, {"count": 3}):
            server.AUTH.wait_until = 0
            ticket = self.post("/api/auth/login", {"user": "owner", "password": PW}, headers=self.lh())[1]["ticket"]
            self.assertEqual(self.sign_in_with(priv, alg, cid, ticket, **kw)[0], 401, kw)
        server.AUTH.wait_until = 0
        ticket = self.post("/api/auth/login", {"user": "owner", "password": PW}, headers=self.lh())[1]["ticket"]
        self.assertEqual(self.sign_in_with(priv2, alg2, cid, ticket, count=9)[0], 401)                # signed by another key
        # removing needs the password; the last one turns passkeys off
        ids = [k["id"] for k in state["passkey"]["keys"]]
        self.assertEqual(self.post("/api/auth/passkey", {"action": "remove", "id": ids[0], "password": "x"}, self.cookie)[0], 403)
        server.AUTH.wait_until = 0
        for i in ids:
            self.assertEqual(self.post("/api/auth/passkey", {"action": "remove", "id": i, "password": PW}, self.cookie)[0], 200)
        state = self.req("GET", "/api/auth/state", cookie=self.cookie)[1]
        self.assertEqual((state["passkey"]["on"], state["passkey"]["keys"]), (False, []))
        self.assertEqual(self.login()[1], {"ok": True})

    # ------------------------------------------------- password, devices, removal
    def test_password_change_signs_other_devices_out(self):
        self.setup_account()
        other = self.token(self.login()[2])
        self.assertEqual(self.post("/api/auth/password", {"current": "wrong", "new": "a whole new password"}, self.cookie)[0], 403)
        st, data, _ = self.post("/api/auth/password", {"current": PW, "new": "a whole new password"}, self.cookie)
        self.assertEqual((st, data["ended"]), (200, 1))
        self.assertEqual(self.req("GET", "/api/docs", cookie=other)[0], 401)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.cookie)[0], 200)
        self.assertEqual(self.login()[0], 401)
        self.assertEqual(self.login(password="a whole new password")[0], 200)

    def test_sign_out_other_devices(self):
        self.setup_account()
        others = [self.token(self.login()[2]) for _ in range(2)]
        self.assertEqual(self.post("/api/auth/logout-others", {}, self.cookie)[1]["ended"], 2)
        self.assertEqual([self.req("GET", "/api/docs", cookie=t)[0] for t in others], [401, 401])
        self.assertEqual(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["sessions"], 1)

    def test_sessions_run_out(self):
        self.setup_account()
        a = server.AUTH.load()
        for s in a["sessions"].values():
            s["seen"] -= auth.SESSION_IDLE + 1
        server.AUTH.save(a)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.cookie)[0], 401)

    def test_removing_needs_the_password(self):
        self.setup_account()
        body = {"action": "remove", "id": "signin"}
        self.assertEqual(self.post("/api/extensions", body, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/extensions", {**body, "password": "wrong"}, self.cookie)[0], 403)
        st, _, r = self.post("/api/extensions", {**body, "password": PW}, self.cookie)
        self.assertEqual(st, 200)
        self.assertIn("Max-Age=0", r.getheader("Set-Cookie"))
        self.assertFalse((Path(server.DATA) / "auth.json").exists())
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)                 # open again
        # and from the settings
        self.setup_account()
        self.assertEqual(self.post("/api/auth/remove", {"password": "wrong"}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/remove", {"password": PW}, self.cookie)[0], 200)
        self.assertNotIn("signin", server.load_installed()["installed"])

    def test_reset_command(self):
        self.setup_account()
        with unittest.mock.patch("builtins.print") as said:
            server.reset_signin()
        self.assertIn("Sign-in removed", said.call_args[0][0])
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)
        self.assertFalse(server.AUTH.has_account())

    def test_only_offered_to_the_web_app(self):
        m = json.loads((server.HERE / "extensions" / "signin" / "manifest.json").read_text())
        self.assertEqual(m["platforms"], ["web"])


class AuthUnitTest(unittest.TestCase):
    def test_totp_matches_rfc6238(self):
        key = b"12345678901234567890"          # RFC 6238 appendix B, SHA-1, 8 digits
        for t, want in ((59, "94287082"), (1111111109, "07081804"), (2000000000, "69279037")):
            self.assertEqual(auth.hotp(key, t // 30, 8), want)

    def test_password_hash(self):
        h = auth.hash_password("pässword one")
        self.assertTrue(auth.check_password("pässword one", h))
        self.assertFalse(auth.check_password("pässword two", h))
        self.assertFalse(auth.check_password("x", "not a hash"))
        self.assertNotEqual(h, auth.hash_password("pässword one"))           # salted


if __name__ == "__main__":
    unittest.main()
