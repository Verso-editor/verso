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
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "mailer"))
import mailer  # noqa: E402

PW = "correct horse battery"
RECOVERY = "owner@example.com"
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
        # Verso's mail service: the real mailer.py, handing its mail to the sink (never the live service)
        cls.old_mailer = auth.MAILER
        cfg = {**mailer.settings(), "host": "127.0.0.1", "port": 0, "smtp_host": "127.0.0.1",
               "smtp_port": cls.sink.server_address[1]}
        cls.limits = mailer.Limits(3, 0, 0, 0)
        cls.mailer = mailer.serve(cfg, cls.limits)
        threading.Thread(target=cls.mailer.serve_forever, daemon=True).start()
        auth.MAILER = f"http://127.0.0.1:{cls.mailer.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.sink.shutdown()
        cls.sink.server_close()
        cls.mailer.shutdown()
        cls.mailer.server_close()
        auth.MAILER = cls.old_mailer
        server.DATA = server.AUTH.data = cls.old_data

    def setUp(self):
        self.off()
        Sink.mails.clear()
        self.cookie = None

    def tearDown(self):
        self.off()

    def off(self):
        server.AUTH.reset()
        (Path(server.DATA) / "extensions.json").unlink(missing_ok=True)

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

    def setup_account(self, confirm=True):
        st, data, r = self.post("/api/auth/setup", {"user": "Owner", "password": PW, "email": RECOVERY})
        self.assertEqual((st, data), (200, {"ok": True}))
        self.cookie = self.token(r)
        if confirm:
            a = server.AUTH.load()
            a["recovery_ok"] = True                    # as if the code sent at set-up was typed
            server.AUTH.save(a)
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
    def test_open_until_an_account_is_made(self):
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)
        self.assertEqual(self.req("GET", "/api/auth/state")[1], {"account": False, "signedIn": False})
        self.assertEqual(self.post("/api/auth/totp", {"action": "start"})[0], 400)   # nothing to change yet
        st, data, r = self.post("/api/auth/setup", {"user": "Owner", "password": PW, "email": RECOVERY})
        cookie = r.getheader("Set-Cookie")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        self.assertNotIn("Secure", cookie)                                     # http://localhost
        self.assertEqual(self.post("/api/auth/setup", {"user": "x", "password": PW + "x", "email": RECOVERY})[0], 409)
        self.assertEqual(oct((Path(server.DATA) / "auth.json").stat().st_mode & 0o777), "0o600")
        saved = (Path(server.DATA) / "auth.json").read_text()
        self.assertNotIn(PW, saved)
        self.assertNotIn(self.token(r), saved)                                 # sessions only as hashes

    def test_signing_in_again_in_the_same_browser_is_still_one_device(self):
        # regression: each new sign-in of one phone counted as one more device, 2026-12-22
        old = self.setup_account()
        count = lambda c: self.req("GET", "/api/auth/state", cookie=c)[1]["sessions"]
        st, _, r = self.post("/api/auth/login", {"user": "owner", "password": PW}, old)
        new = self.token(r)
        self.assertEqual((st, count(new)), (200, 1))
        self.assertEqual(self.req("GET", "/api/docs", cookie=old)[0], 401)      # replaced, not left behind
        other = self.token(self.login()[2])                                     # another browser: no cookie yet
        self.assertEqual(count(other), 2)
        self.assertEqual(self.post("/api/auth/login", {"user": "owner", "password": "wrong wrong"}, new)[0], 401)
        self.assertEqual(self.req("GET", "/api/docs", cookie=new)[0], 200)      # a wrong try signs nobody out

    def test_setup_rules(self):
        self.assertEqual(self.post("/api/auth/setup", {"user": "Owner", "password": "short"})[0], 400)
        self.assertEqual(self.post("/api/auth/setup", {"user": "a<b>", "password": PW, "email": RECOVERY})[0], 400)
        self.assertEqual(self.post("/api/auth/setup", {"user": "Owner", "password": PW})[0], 400)       # an email is needed
        self.assertEqual(self.post("/api/auth/setup", {"user": "Owner", "password": PW, "email": "a@b\r\nBcc: x@y.z"})[0], 400)
        self.assertFalse(server.AUTH.has_account())

    def test_everything_locked_without_a_session(self):
        self.req("PUT", "/api/docs/Secret", b"top secret")
        (Path(server.DATA) / "media" / "pic.png").write_bytes(b"\x89PNG")
        self.setup_account()
        for method, path, body in [("GET", "/api/docs", None), ("GET", "/api/docs/Secret", None), ("GET", "/media/pic.png", None),
                                   ("GET", "/api/search?q=secret", None), ("GET", "/api/trash", None), ("GET", "/api/history/Secret", None),
                                   ("GET", "/api/extensions", None), ("PUT", "/api/docs/Secret", b"x"), ("DELETE", "/api/docs/Secret", None),
                                   ("POST", "/api/rename", {"from": "Secret", "to": "S"}), ("POST", "/api/media", b"x"),
                                   ("POST", "/api/extensions", {"action": "remove", "id": "signin"}),
                                   ("POST", "/api/auth/totp", {"action": "start"})]:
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
        for path in ("/static/app.css", "/static/theme-boot.js", "/static/signin/login.js", "/favicon.ico", "/api/auth/state"):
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

    def test_only_the_account_decides_never_the_extensions_list(self):
        """Sign in was an extension until 2026-12-22: what the list says about it must not open the lock."""
        self.setup_account()
        lst = Path(server.DATA) / "extensions.json"
        for old in ('{"installed": {"signin": {"version": "1.0.0"}}}', '{"installed": {}}', "broken", None):
            lst.unlink(missing_ok=True)
            if old is not None:
                lst.write_text(old)
            self.assertEqual(self.req("GET", "/api/docs")[0], 401, old)
        self.assertEqual(self.post("/api/extensions", {"action": "remove", "id": "signin"})[0], 401)
        self.post("/api/extensions", {"action": "remove", "id": "signin"}, self.cookie)
        self.assertEqual(self.req("GET", "/api/docs")[0], 401, "removing the old extension changes nothing")
        ids = [x["id"] for x in self.req("GET", "/api/extensions", cookie=self.cookie)[1]["extensions"]]
        self.assertNotIn("signin", ids)

    def test_a_damaged_account_file_stays_locked(self):
        # regression: an unreadable auth.json opened Verso to everyone, 2026-12-22
        self.setup_account()
        (Path(server.DATA) / "auth.json").write_text("{half a fi")
        self.assertEqual(self.req("GET", "/api/docs")[0], 401)
        self.assertEqual(self.post("/api/auth/setup", {"user": "Eve", "password": PW, "email": RECOVERY})[0], 409)
        server.AUTH.reset()
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)

    def test_the_editor_brings_the_account_button_by_itself(self):
        page = self.req("GET", "/", write=False)[1]
        for f in (b"/static/signin/signin.js", b"/static/signin/people.js", b"/static/signin/signin.css"):
            self.assertIn(f, page)
            self.assertEqual(self.req("GET", f.decode(), write=False)[0], 200)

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

    def email_on(self, reset=True):
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp()}, self.cookie)[0], 200)
        server.AUTH.pending.clear()
        self.assertEqual(self.post("/api/auth/email", {"action": "start", "address": "me@example.com"}, self.cookie)[0], 200)
        st, data, _ = self.post("/api/auth/email", {"action": "confirm", "code": self.code_in_last_mail()}, self.cookie)
        self.assertEqual(st, 200, data)
        if reset:
            self.assertEqual(self.post("/api/auth/email", {"action": "reset", "on": True, "password": PW}, self.cookie)[0], 200)
        return data["backup"]

    def forgot(self, user="owner", mails=1):
        """Ask for a reset code; the email goes out in the background, so wait for `mails` more of them."""
        server.AUTH.forgot_reset()
        want = len(Sink.mails) + mails
        out = self.post("/api/auth/forgot", {"user": user})
        for _ in range(100):
            if len(Sink.mails) >= want:
                break
            time.sleep(0.02)
        return out

    def wait_mails(self, n=0.3):
        time.sleep(n)

    def test_forgot_password_by_email(self):
        self.setup_account()
        other = self.token(self.login()[2])
        self.email_on()
        Sink.mails.clear()
        # a wrong name gets the same answer, but no email
        st, data, _ = self.forgot("someone else", mails=0)
        self.assertEqual((st, data["ok"]), (200, True))
        self.wait_mails()
        self.assertEqual(Sink.mails, [])
        st, data, _ = self.forgot()
        self.assertEqual((st, data["ok"]), (200, True))
        self.assertIn("Subject: Verso password reset code: ", Sink.mails[-1])
        self.assertIn("To: " + RECOVERY, Sink.mails[-1])                      # the recovery address, not the codes one
        code = self.code_in_last_mail()
        wrong = "999999" if code != "999999" else "111111"
        new = "a brand new password"
        # too short, wrong code, wrong name: refused
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "short"})[0], 400)
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": wrong, "password": new})[0], 401)
        server.AUTH.wait_until = 0
        self.assertEqual(self.post("/api/auth/reset", {"user": "nobody", "code": code, "password": new})[0], 401)
        server.AUTH.wait_until = 0
        st, data, r = self.post("/api/auth/reset", {"user": "Owner", "code": code, "password": new})
        self.assertEqual((st, data), (200, {"ok": True}))
        self.assertIsNone(self.token(r))                                       # not signed in by it
        # every device signed out, old password gone, the code works once
        self.assertEqual(self.req("GET", "/api/docs", cookie=other)[0], 401)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.cookie)[0], 401)
        self.assertEqual(self.login()[0], 401)
        server.AUTH.wait_until = 0
        self.assertEqual(self.login(password=new)[1]["methods"], ["email"])   # the second step still asked
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "another new password"})[0], 401)

    def own_mail_server(self):
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp()}, self.cookie)[0], 200)

    def test_reset_with_only_a_password(self):
        """No second step at all: the recovery address given at set-up is enough, as the owner chose."""
        self.setup_account()
        self.own_mail_server()
        self.assertEqual(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["recovery"], RECOVERY)
        self.assertEqual(self.forgot()[0], 200)
        self.assertIn("To: " + RECOVERY, Sink.mails[-1])
        st, _, _ = self.post("/api/auth/reset", {"user": "owner", "code": self.code_in_last_mail(), "password": "a brand new password"})
        self.assertEqual(st, 200)
        self.assertEqual(self.login(password="a brand new password")[1], {"ok": True})

    def test_old_account_without_a_recovery_address(self):
        self.setup_account()
        a = server.AUTH.load()
        a.pop("recovery")
        a["email"].pop("reset")
        server.AUTH.save(a)
        st, data, _ = self.forgot(mails=0)
        self.assertEqual(st, 400)
        self.assertIn("reset-password", data["error"])

    def test_changing_the_recovery_address(self):
        self.setup_account()
        self.own_mail_server()
        self.assertEqual(self.forgot()[0], 200)
        old_code = self.code_in_last_mail()
        new = {"action": "start", "address": "new@example.com"}
        self.assertEqual(self.post("/api/auth/recovery", new, self.cookie)[0], 403)                 # needs the password
        self.assertEqual(self.post("/api/auth/recovery", {**new, "password": "wrong"}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/recovery", {**new, "address": "not an address", "password": PW}, self.cookie)[0], 400)
        self.assertEqual(self.post("/api/auth/recovery", {**new, "password": PW}, self.cookie)[0], 200)
        self.assertIn("To: new@example.com", Sink.mails[-1])
        self.assertIn("Subject: Verso recovery address code: ", Sink.mails[-1])
        code = self.code_in_last_mail()
        self.assertEqual(self.post("/api/auth/recovery", {"action": "confirm", "code": "999999" if code != "999999" else "111111"}, self.cookie)[0], 400)
        self.assertEqual(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["recovery"], RECOVERY)   # not yet
        self.assertEqual(self.post("/api/auth/recovery", {"action": "confirm", "code": code}, self.cookie)[0], 200)
        self.assertEqual(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["recovery"], "new@example.com")
        # a code sent to the old address stops working
        server.AUTH.wait_until = 0
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": old_code, "password": "a brand new password"})[0], 401)
        self.assertEqual(self.forgot()[0], 200)
        self.assertIn("To: new@example.com", Sink.mails[-1])

    def test_owner_resets_password_on_the_server(self):
        self.setup_account()
        self.totp_on()
        with unittest.mock.patch("getpass.getpass", side_effect=["short", "short"]), unittest.mock.patch("builtins.print") as said:
            self.assertEqual(server.reset_password(), 1)
        self.assertIn("at least", said.call_args[0][0])
        with unittest.mock.patch("getpass.getpass", side_effect=["the owner's new one", "the owner's new one"]), \
                unittest.mock.patch("builtins.print"):
            self.assertEqual(server.reset_password(), 0)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.cookie)[0], 401)          # every device signed out
        self.assertEqual(self.login()[0], 401)
        server.AUTH.wait_until = 0
        self.assertEqual(self.login(password="the owner's new one")[1]["methods"], ["totp"])   # second step kept

    def test_owner_resets_second_steps_on_the_server(self):
        self.setup_account()
        self.totp_on()
        self.email_on()
        with unittest.mock.patch("builtins.print") as said:
            self.assertEqual(server.reset_second_steps(), 0)
        self.assertIn("password only", said.call_args[0][0])
        a = server.AUTH.load()
        self.assertEqual((a["totp"]["on"], a["totp"]["secret"], a["email"]["on"], a["passkey"]["keys"], a["backup"], a["sessions"]),
                         (False, "", False, [], [], {}))
        self.assertEqual(a["recovery"], RECOVERY)                              # the recovery address stays
        self.assertEqual(self.login()[1], {"ok": True})

    def test_recovery_address_from_set_up_works_only_once_proven(self):
        self.setup_account(confirm=False)
        self.own_mail_server()
        state = self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]
        self.assertEqual((state["recovery"], state["recoveryOk"]), (RECOVERY, False))
        Sink.mails.clear()
        self.assertEqual(self.forgot(mails=0)[0], 400)                         # a typo'd address gets nothing
        self.assertEqual(Sink.mails, [])
        self.assertEqual(self.post("/api/auth/recovery", {"action": "start", "address": RECOVERY, "password": PW}, self.cookie)[0], 200)
        self.assertEqual(self.post("/api/auth/recovery", {"action": "confirm", "code": self.code_in_last_mail()}, self.cookie)[0], 200)
        self.assertTrue(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["recoveryOk"])
        self.assertEqual(self.forgot()[0], 200)

    def test_no_reset_without_a_way_to_send_mail(self):
        self.setup_account()
        with unittest.mock.patch.object(auth, "MAILER", ""):
            st, data, _ = self.forgot(mails=0)
            self.assertEqual(st, 400)
            self.assertEqual(server.AUTH.forgot_sends, [])

    def test_same_mailbox_for_codes_and_recovery_needs_a_backup_code(self):
        """Email codes going to the recovery mailbox: that mailbox alone must not be enough."""
        self.setup_account()
        self.own_mail_server()
        server.AUTH.pending.clear()
        self.assertEqual(self.post("/api/auth/email", {"action": "start", "address": RECOVERY}, self.cookie)[0], 200)
        backup = self.post("/api/auth/email", {"action": "confirm", "code": self.code_in_last_mail()}, self.cookie)[1]["backup"]
        self.assertEqual(self.forgot()[0], 200)
        code, new = self.code_in_last_mail(), "a brand new password"
        st, data, _ = self.post("/api/auth/reset", {"user": "owner", "code": code, "password": new})
        self.assertEqual((st, data.get("second")), (401, True))
        self.assertIn("backup", data["error"])
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": new, "second": backup[0]})[0], 200)

    def test_server_commands_end_what_the_running_server_holds(self):
        """reset-password runs in another process: the server must drop its half-done sign-ins and reset codes."""
        self.setup_account()
        self.own_mail_server()
        self.totp_on()
        ticket = self.login()[1]["ticket"]
        self.assertEqual(self.forgot()[0], 200)
        code = self.code_in_last_mail()
        with unittest.mock.patch("getpass.getpass", side_effect=["the owner's new one"] * 2), unittest.mock.patch("builtins.print"):
            self.assertEqual(server.reset_password(), 0)
        st, data, _ = self.post("/api/auth/verify", {"ticket": ticket, "method": "backup", "code": "AAAAA-AAAAA"})
        self.assertEqual((st, data.get("restart")), (401, True))
        server.AUTH.wait_until = 0
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "attacker's password"})[0], 401)

    def test_auth_file_lock_is_shared_between_processes(self):
        import fcntl
        self.setup_account()
        other = auth.Auth(server.DATA)
        with other.lock:
            with open(server.DATA / "auth.json.lock", "a") as f:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_forgot_password_limits(self):
        self.setup_account()
        self.email_on()
        Sink.mails.clear()
        self.assertEqual(self.forgot()[0], 200)
        # 30 s between emails: the same answer, but no second email (an answer that differed would give the name away)
        self.assertEqual(self.post("/api/auth/forgot", {"user": "owner"})[0], 200)
        self.wait_mails()
        self.assertEqual(len(Sink.mails), 1)
        # wrong names never use up the owner's emails
        server.AUTH.forgot_reset()
        for _ in range(auth.RESET_MAX + 1):
            self.assertEqual(self.post("/api/auth/forgot", {"user": "nobody"})[0], 200)
        server.AUTH.forgot_last = 0
        self.assertEqual(self.post("/api/auth/forgot", {"user": "owner"})[0], 200)
        self.wait_mails()
        self.assertEqual(len(Sink.mails), 2)
        # a code dies after FREE_TRIES wrong tries
        code = self.code_in_last_mail()
        wrong = "999999" if code != "999999" else "111111"
        for _ in range(auth.FREE_TRIES):
            server.AUTH.wait_until = 0
            self.post("/api/auth/reset", {"user": "owner", "code": wrong, "password": "a brand new password"})
        server.AUTH.wait_until = 0
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "a brand new password"})[0], 401)
        # wrong tries share the sign-in lockout
        server.AUTH.wait_until = time.time() + 60
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "a brand new password"})[0], 429)
        server.AUTH.wait_until = 0
        # an old code runs out
        self.assertEqual(self.forgot()[0], 200)
        server.AUTH.forgot["t"] -= auth.CODE_TTL + 1
        st, data, _ = self.post("/api/auth/reset", {"user": "owner", "code": self.code_in_last_mail(), "password": "a brand new password"})
        self.assertEqual(st, 401)
        server.AUTH.wait_until = 0
        self.assertEqual(self.login()[1]["methods"], ["email"])                # password unchanged

    def test_forgot_password_needs_the_other_second_step_too(self):
        self.setup_account()
        backup = self.email_on()
        secret, _ = self.totp_on()
        self.assertEqual(self.forgot()[0], 200)
        code, new = self.code_in_last_mail(), "a brand new password"
        st, data, _ = self.post("/api/auth/reset", {"user": "owner", "code": code, "password": new})
        self.assertEqual(st, 401)
        self.assertEqual(data.get("second"), True)                            # asks for an app or backup code
        server.AUTH.wait_until = 0
        self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": new, "second": "000000"})[0], 401)
        server.AUTH.wait_until = 0
        st, _, _ = self.post("/api/auth/reset", {"user": "owner", "code": code, "password": new, "second": backup[0]})
        self.assertEqual(st, 200)
        self.assertEqual(server.AUTH.load()["backup"].count(auth.sha(auth.norm_backup(backup[0]))), 0)   # spent
        # and with an app code
        self.assertEqual(self.forgot()[0], 200)
        app = auth.hotp(auth.totp_secret_bytes(secret), int(time.time() // 30) + 1)
        st, _, _ = self.post("/api/auth/reset", {"user": "owner", "code": self.code_in_last_mail(), "password": "third password here", "second": app})
        self.assertEqual(st, 200)
        self.assertEqual(self.login(password="third password here")[0], 200)

    def test_forgot_password_off_until_turned_on(self):
        """Accounts made before this (no "reset" saved) must not get it switched on silently."""
        self.setup_account()
        self.email_on(reset=False)
        a = server.AUTH.load()
        a["email"].pop("reset", None)
        a.pop("recovery", None)
        server.AUTH.save(a)
        self.assertFalse(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["reset"])
        Sink.mails.clear()
        self.assertEqual(self.forgot(mails=0)[0], 400)
        self.wait_mails()
        self.assertEqual(Sink.mails, [])

    def test_forgot_password_answer_never_gives_the_name_away(self):
        self.setup_account()
        self.email_on()
        with unittest.mock.patch.object(auth, "send_mail", side_effect=OSError("mail server down")):
            self.assertEqual(self.forgot("owner", mails=0)[1], self.forgot("nobody", mails=0)[1])
            self.assertEqual(self.forgot("owner", mails=0)[0], 200)

    def test_reset_code_dies_when_the_owner_acts(self):
        self.setup_account()
        self.email_on()
        for act in ({"action": "reset", "on": False}, "password"):
            if act == "password":
                self.post("/api/auth/email", {"action": "reset", "on": True, "password": PW}, self.cookie)
            self.assertEqual(self.forgot()[0], 200)
            code = self.code_in_last_mail()
            if act == "password":
                self.assertEqual(self.post("/api/auth/password", {"current": PW, "new": "changed by the owner"}, self.cookie)[0], 200)
            else:
                self.assertEqual(self.post("/api/auth/email", act, self.cookie)[0], 200)
                self.post("/api/auth/email", {"action": "reset", "on": True, "password": PW}, self.cookie)
            server.AUTH.wait_until = 0
            self.assertEqual(self.post("/api/auth/reset", {"user": "owner", "code": code, "password": "the attacker's one"})[0], 401)

    def test_reset_guesses_without_a_code_do_not_lock_the_owner_out(self):
        self.setup_account()
        self.email_on()
        for _ in range(auth.FREE_TRIES + 2):
            self.assertEqual(self.post("/api/auth/reset", {"user": "a", "code": "0", "password": "xxxxxxxxxxxx"})[0], 401)
        self.assertEqual(server.AUTH.wait(), 0)

    def test_forgot_password_can_be_turned_off(self):
        self.setup_account()
        self.email_on()
        self.assertEqual(self.post("/api/auth/email", {"action": "reset", "on": False}, self.cookie)[0], 200)
        self.assertFalse(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["reset"])
        Sink.mails.clear()
        st, data, _ = self.forgot(mails=0)
        self.assertEqual(st, 400)
        self.assertEqual(Sink.mails, [])
        # turning it back on is a weakening: needs the password
        self.assertEqual(self.post("/api/auth/email", {"action": "reset", "on": True}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/email", {"action": "reset", "on": True, "password": PW}, self.cookie)[0], 200)
        self.assertEqual(self.forgot()[0], 200)

    def test_mail_server_down(self):
        self.setup_account()
        dead = {**self.smtp(), "port": 1}
        self.post("/api/auth/email", {"action": "smtp", "smtp": dead}, self.cookie)
        st, data, _ = self.post("/api/auth/email", {"action": "test", "address": "me@example.com"}, self.cookie)
        self.assertEqual(st, 502)
        self.assertEqual(data["error"], auth.MAIL_FAILED)

    def test_mail_service(self):
        """No mail server saved = Verso's mail service: setup, test and sign-in codes all go through it."""
        self.setup_account()
        self.limits.addresses.clear()
        state = self.req("GET", "/api/auth/state", cookie=self.cookie)[1]
        self.assertEqual((state["email"]["smtp"], state["email"]["service"]), (None, "127.0.0.1"))
        self.assertEqual(self.post("/api/auth/email", {"action": "test", "address": "me@example.com"}, self.cookie)[0], 200)
        self.assertIn("Subject: Verso: test email", Sink.mails[-1])
        self.assertIn("From: Verso <no-reply@versoeditor.co.za>", Sink.mails[-1])
        server.AUTH.pending.clear()
        self.assertEqual(self.post("/api/auth/email", {"action": "start", "address": "me@example.com"}, self.cookie)[0], 200)
        self.assertIn("Subject: Verso code: ", Sink.mails[-1])
        self.assertEqual(self.post("/api/auth/email", {"action": "confirm", "code": self.code_in_last_mail()}, self.cookie)[0], 200)
        ticket = self.login()[1]["ticket"]
        self.assertEqual(self.post("/api/auth/email-code", {"ticket": ticket})[0], 200)
        self.assertIn("Subject: Verso sign-in code: ", Sink.mails[-1])
        self.assertEqual(self.post("/api/auth/verify", {"ticket": ticket, "method": "email", "code": self.code_in_last_mail()})[0], 200)
        # the service's limit (3 a day per address here) reaches the user in its own words
        ticket = self.login()[1]["ticket"]
        st, data, _ = self.post("/api/auth/email-code", {"ticket": ticket})
        self.assertEqual(st, 429)
        self.assertEqual(data["error"], mailer.REFUSED["address"])
        # own mail server, then back to the service (email codes are on: needs the password)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": self.smtp(), "password": PW}, self.cookie)[0], 200)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": {"service": True}}, self.cookie)[0], 403)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": {"service": True}, "password": PW}, self.cookie)[0], 200)
        self.assertIsNone(self.req("GET", "/api/auth/state", cookie=self.cookie)[1]["email"]["smtp"])
        # the service turned off later: a clear answer, not "the mail server said no"
        with unittest.mock.patch.object(auth, "MAILER", ""):
            ticket = self.login()[1]["ticket"]
            st, data, _ = self.post("/api/auth/email-code", {"ticket": ticket})
            self.assertEqual((st, data["error"]), (503, auth.MAIL_SERVICE_OFF))

    def test_mail_service_off(self):
        self.setup_account()
        with unittest.mock.patch.object(auth, "MAILER", ""):
            state = self.req("GET", "/api/auth/state", cookie=self.cookie)[1]
            self.assertEqual(state["email"]["service"], "")
            self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": {"service": True}}, self.cookie)[0], 400)
            self.assertEqual(self.post("/api/auth/email", {"action": "test", "address": "me@example.com"}, self.cookie)[0], 400)
        self.assertEqual(Sink.mails, [])

    def test_mail_service_setting(self):
        for value, want in [("", auth.MAILER_DEFAULT), ("off", ""), ("OFF", ""), ("https://mail.example.com/", "https://mail.example.com"),
                            ("http://127.0.0.1:9000", "http://127.0.0.1:9000"), ("http://mail.example.com", ""), ("ftp://x", "")]:
            with unittest.mock.patch.dict(os.environ, {"VERSO_MAILER": value}):
                self.assertEqual(auth.mail_service(), want, value)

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

    def test_the_app_cannot_turn_sign_in_off(self):
        # sign-in is part of the web app (user, 2026-12-22): only the server's owner can reset it, on the server
        self.setup_account()
        self.assertEqual(self.post("/api/auth/remove", {"password": PW}, self.cookie)[0], 404)
        self.assertTrue((Path(server.DATA) / "auth.json").exists())
        self.assertEqual(self.req("GET", "/api/docs")[0], 401)

    def test_reset_command(self):
        self.setup_account()
        with unittest.mock.patch("builtins.print") as said:
            server.reset_signin()
        self.assertIn("Sign-in removed", said.call_args[0][0])
        self.assertEqual(self.req("GET", "/api/docs")[0], 200)
        self.assertFalse(server.AUTH.has_account())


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
