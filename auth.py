"""Sign-in for the Verso web app: its page and dialogs are in static/signin/.

Only the web app has it (the desktop app reads the files directly). Once an account has been
made, server.py answers nothing but the sign-in page, its files and /api/auth/* until
the browser has a session. The lock is on the server, so no browser trick gets round it.

The account made at set-up is the owner's; people.py adds more people, each with an auth.json of their own.
Two-step sign-in methods, each switched on by itself:
  totp     an authenticator app (RFC 6238: SHA-1, 6 digits, 30 s)
  email    a 6-digit code by email: through Verso's mail service (VERSO_MAILER, https://smtp.versoeditor.co.za;
           VERSO_MAILER=off turns it off) or through the owner's own mail server (STARTTLS or SSL)
  passkey  WebAuthn: a passkey, a phone or a security key (needs the `cryptography` package)
plus one-time backup codes once any of them is on.

State is DATA/auth.json (mode 600): the password as scrypt, the TOTP secret, the mail settings (with
its password: keep the data folder private), passkey public keys, backup codes and session tokens as
SHA-256 only. Login tickets, codes and challenges live in memory: a restart only means asking again.
Locked out? `python3 server.py reset-signin` (in the container: podman exec verso python3 server.py
reset-signin) removes the account: your pages are never touched.
"""
import base64
try:
    import fcntl
except ImportError:                 # not on Windows; the web app runs on Linux
    fcntl = None
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import ssl
import urllib.error
import urllib.request
import struct
import sys
import threading
import time
from email.message import EmailMessage
from urllib.parse import quote, urlsplit

try:   # passkeys: signature checks need a real crypto library (never hand-written maths)
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519, padding, rsa
    from cryptography.hazmat.primitives.serialization import load_der_public_key
    HAVE_CRYPTO = True
except ImportError:   # pragma: no cover - the container always has it
    HAVE_CRYPTO = False
try:   # the QR code for authenticator apps (the key can always be typed in instead)
    import segno
except ImportError:   # pragma: no cover
    segno = None

COOKIE = "verso_session"
SESSION_IDLE = 7 * 24 * 3600        # a session ends after a week unused...
SESSION_MAX = 30 * 24 * 3600        # ...and after 30 days whatever happens
MAX_SESSIONS = 20
TICKET_TTL = 5 * 60                 # time between the password and the second step
CODE_TTL = 10 * 60                  # an emailed code
CHALLENGE_TTL = 3 * 60              # a passkey challenge
EMAIL_GAP = 30                      # seconds between two emailed codes
EMAIL_MAX = 5                       # emailed codes per ticket / per setup
MIN_PASSWORD = 10
FREE_TRIES = 5                      # wrong passwords/codes in a row before waiting starts
MAX_WAIT = 15 * 60
# Lockout settings (user's to-do 2026-12-18), each its own choice in Sign-in settings > Lockout:
LOCK_TRIES = (3, 5, 10)                                  # wrong tries in a row before the lockout
LOCK_WAITS = (0, 60, 5 * 60, 15 * 60, 30 * 60, 3600, 86400)   # 0 = automatic: 30 s, doubling each try, up to MAX_WAIT
IDLE_TIMES = (3600, 86400, SESSION_IDLE, SESSION_MAX)     # sign a device out after it is unused this long
BACKUP_CODES = 10
METHODS = ("totp", "email", "passkey")
USER_RE = re.compile(r"^[\w .@+-]{1,64}$")
EMAIL_RE = re.compile(r"^[^@\s<>\"',;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")
HOST_RE = re.compile(r"^[A-Za-z0-9.-]{1,253}$")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
MAILER_DEFAULT = "https://smtp.versoeditor.co.za"
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"    # backup codes: no 0/O, 1/I
ALGS = {-7: "ES256", -8: "EdDSA", -257: "RS256"}


def log(msg):
    if os.environ.get("VERSO_QUIET") != "1":
        sys.stderr.write(f"{time.strftime('%d/%b/%Y %H:%M:%S')} sign-in: {msg}\n")


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s, limit=4096):
    if not isinstance(s, str) or len(s) > limit * 2 or not re.fullmatch(r"[A-Za-z0-9_-]*", s):
        raise ValueError("bad base64url")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sha(s):
    return hashlib.sha256(s.encode() if isinstance(s, str) else s).hexdigest()


# ------------------------------------------------------------------ passwords
SCRYPT = (2 ** 15, 8, 1)


PW_GATE = threading.BoundedSemaphore(4)    # each check takes 32 MB: a flood of sign-ins must not take them all at once


def hash_password(pw, salt=None, params=SCRYPT):
    salt = salt or secrets.token_bytes(16)
    n, r, p = params
    with PW_GATE:
        dk = hashlib.scrypt(pw.encode(), salt=salt, n=n, r=r, p=p, maxmem=128 * 1024 * 1024, dklen=32)
    return f"scrypt${n}${r}${p}${b64u(salt)}${b64u(dk)}"


def check_password(pw, stored):
    try:
        kind, n, r, p, salt, dk = stored.split("$")
        if kind != "scrypt":
            return False
        mine = hash_password(pw, unb64u(salt), (int(n), int(r), int(p)))
    except (ValueError, AttributeError):
        return False
    return hmac.compare_digest(mine.rsplit("$", 1)[1], dk)


# ----------------------------------------------------------------------- TOTP
def hotp(secret, counter, digits=6):
    mac = hmac.new(secret, struct.pack(">Q", counter), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    n = struct.unpack(">I", mac[off:off + 4])[0] & 0x7FFFFFFF
    return str(n % 10 ** digits).zfill(digits)


def totp_secret_bytes(b32):
    return base64.b32decode(b32 + "=" * (-len(b32) % 8))


def totp_match(b32, code, last_step, now=None):
    """The time step `code` belongs to (now, or one step either side), if it is newer than last_step."""
    now = time.time() if now is None else now
    if not re.fullmatch(r"\d{6}", code or ""):
        return None
    key, step = totp_secret_bytes(b32), int(now // 30)
    for s in (step - 1, step, step + 1):
        if s > last_step and hmac.compare_digest(hotp(key, s), code):
            return s
    return None


def otpauth_uri(user, b32):
    label = quote(f"Verso:{user}", safe="")
    return f"otpauth://totp/{label}?secret={b32}&issuer=Verso&algorithm=SHA1&digits=6&period=30"


def qr_data_uri(text):
    """A QR code as an SVG data: URI (shown in an <img>, so nothing in it can run), or None."""
    if not segno:
        return None
    return segno.make(text, error="m").svg_data_uri(scale=5, dark="#000", light="#fff", border=2)


def new_backup_codes():
    plain = ["".join(secrets.choice(CODE_ALPHABET) for _ in range(10)) for _ in range(BACKUP_CODES)]
    return [f"{c[:5]}-{c[5:]}" for c in plain], [sha(c) for c in plain]


def norm_backup(code):
    return re.sub(r"[\s-]", "", (code or "").upper())


# ---------------------------------------------------------------------- email
# The emails Verso sends. Verso's mail service (mailer/mailer.py) has the same texts: keep them in step.
MAIL_TEXTS = {
    "signin": ("Verso sign-in code: {code}",
               "Your code to sign in to Verso is {code}\n\nIt works for 10 minutes. If you did not just try to sign "
               "in, someone knows your Verso password: change it.\n"),
    "setup": ("Verso code: {code}",
              "Your code to turn on email sign-in codes in Verso is {code}\n\nIt works for 10 minutes.\n"),
    "reset": ("Verso password reset code: {code}",
              "Your code to choose a new Verso password is {code}\n\nIt works for 10 minutes. If you did not ask for "
              "it, someone typed your name on the Verso sign-in page: your password stays the same and you can "
              "ignore this email.\n"),
    "recovery": ("Verso recovery address code: {code}",
                 "Your code to use this address for resetting a forgotten Verso password is {code}\n\nIt works "
                 "for 10 minutes.\n"),
    "invite": ("Your link for Verso",
               "You can now sign in to Verso. Open this link and choose your own password:\n\n{code}\n\nIt works "
               "once, for 7 days. Don't pass it on: whoever opens it gets into your Verso. If you did not expect "
               "this email, you can ignore it.\n"),
    "test": ("Verso: test email",
             "This is a test from Verso's sign-in settings. Codes will come the same way.\n"),
}


def mail_service():
    """Verso's mail service address, or "" when it is off (VERSO_MAILER=off, or not https)."""
    raw = os.environ.get("VERSO_MAILER", "").strip() or MAILER_DEFAULT
    if raw.lower() == "off":
        return ""
    u = urlsplit(raw)
    if u.scheme == "https" or (u.scheme == "http" and u.hostname in LOCAL_HOSTS):
        return raw.rstrip("/")
    log("VERSO_MAILER must start with https:// (http:// only to this computer): Verso's mail service is off")
    return ""


MAILER = mail_service()


def send_quietly(smtp, to, kind, code):
    """send_mail for a reply that must not depend on it (the forgotten-password email): failures are logged."""
    if smtp is None and not MAILER:
        return log("a password reset code was asked for, but no mail server is set up (VERSO_MAILER is off)")
    try:
        send_mail(smtp, to, kind, code)
        log(f"email sent to {mask_email(to)}")
    except (MailRefused, OSError, smtplib.SMTPException, ValueError) as e:
        log(f"email to {mask_email(to)} failed: {type(e).__name__}: {e}")


class MailRefused(Exception):
    """Verso's mail service said no (a limit, or a bad address): its words go to the user."""


def send_by_service(to, kind, code):
    body = json.dumps({"to": to, "kind": kind, "code": code}).encode()
    req = urllib.request.Request(MAILER + "/send", data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "Verso"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read(2048)
    except urllib.error.HTTPError as e:
        with e:
            msg = None
            if e.code in (400, 429):
                try:
                    msg = json.loads(e.read(2048)).get("error")
                except (ValueError, AttributeError, OSError):
                    pass
        if isinstance(msg, str) and msg:
            raise MailRefused(msg[:300]) from None
        raise


def send_mail(smtp, to, kind, code=""):
    """Send one of MAIL_TEXTS: through Verso's mail service when smtp is None, else the saved mail server.
    Raises OSError / smtplib errors, or MailRefused."""
    if smtp is None:
        if not MAILER:
            raise ValueError("no mail server")
        return send_by_service(to, kind, code)
    subject, text = MAIL_TEXTS[kind]
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = smtp["from"] or smtp["user"], to, subject.format(code=code)
    msg.set_content(text.format(code=code))
    host, port, sec = smtp["host"], int(smtp["port"]), smtp["security"]
    ctx = ssl.create_default_context()
    if sec == "ssl":
        s = smtplib.SMTP_SSL(host, port, timeout=20, context=ctx)
    else:
        s = smtplib.SMTP(host, port, timeout=20)
    with s:
        if sec == "starttls":
            s.starttls(context=ctx)
        if smtp.get("user"):
            s.login(smtp["user"], smtp.get("password") or "")
        s.send_message(msg)


def check_smtp(req, old):
    """Validated mail settings from a request (an empty password keeps the saved one), or an error text."""
    host = str(req.get("host") or "").strip()
    sec = req.get("security")
    user, frm = str(req.get("user") or "").strip(), str(req.get("from") or "").strip()
    try:
        port = int(req.get("port") or 0)
    except (TypeError, ValueError):
        port = 0
    if not HOST_RE.match(host):
        return None, "Mail server: give a name like smtp.gmail.com."
    if not 0 < port < 65536:
        return None, "Port: a number such as 587."
    if sec not in ("starttls", "ssl", "none"):
        return None, "Pick how to connect."
    if sec == "none" and host.lower() not in LOCAL_HOSTS:
        return None, "Unencrypted mail is only allowed to a mail server on this computer."
    if len(user) > 254 or any(c in user + frm for c in "\r\n"):
        return None, "User name: one line."
    if frm and not EMAIL_RE.match(frm):
        return None, "From: an email address, e.g. you@example.com."
    if not frm and not EMAIL_RE.match(user):
        return None, "Fill in From (the address the codes come from)."
    pw = req.get("password")
    if pw is not None and (not isinstance(pw, str) or len(pw) > 512 or any(c in pw for c in "\r\n")):
        return None, "Password: one line."
    return {"host": host, "port": port, "security": sec, "user": user, "from": frm,
            "password": pw if pw else (old or {}).get("password", "")}, None


# -------------------------------------------------------------------- passkeys
class PasskeyError(ValueError):
    pass


def check_client_data(raw, kind, challenge, origin):
    try:
        cd = json.loads(raw)
    except ValueError:
        raise PasskeyError("bad client data")
    if not isinstance(cd, dict) or cd.get("type") != kind:
        raise PasskeyError("wrong kind of passkey answer")
    try:
        got = unb64u(cd.get("challenge"))
    except ValueError:
        raise PasskeyError("bad challenge")
    if not hmac.compare_digest(got, challenge):
        raise PasskeyError("the passkey answered an old or other request")
    if cd.get("origin") != origin:
        raise PasskeyError(f"made for {cd.get('origin')!r}, not for {origin!r}")
    if cd.get("crossOrigin"):
        raise PasskeyError("cross-origin passkey use")


def check_auth_data(ad, rp_id, attested=False):
    """Flags and sign count after checking it is for our site and the user was there."""
    if len(ad) < 37:
        raise PasskeyError("short authenticator data")
    if not hmac.compare_digest(ad[:32], hashlib.sha256(rp_id.encode()).digest()):
        raise PasskeyError("the passkey is for another site")
    flags = ad[32]
    if not flags & 0x01:
        raise PasskeyError("no user presence")
    if attested and not flags & 0x40:
        raise PasskeyError("no credential in the answer")
    return flags, struct.unpack(">I", ad[33:37])[0]


def load_key(spki, alg):
    """The public key, if it is of the kind `alg` says (P-256, Ed25519 or RSA >= 2048)."""
    try:
        key = load_der_public_key(spki)
    except (ValueError, TypeError):
        raise PasskeyError("bad public key")
    ok = ((alg == -7 and isinstance(key, ec.EllipticCurvePublicKey) and key.curve.name == "secp256r1")
          or (alg == -8 and isinstance(key, ed25519.Ed25519PublicKey))
          or (alg == -257 and isinstance(key, rsa.RSAPublicKey) and key.key_size >= 2048))
    if not ok:
        raise PasskeyError("unsupported key type")
    return key


def verify_signature(spki, alg, sig, data):
    key = load_key(spki, alg)
    try:
        if alg == -7:
            key.verify(sig, data, ec.ECDSA(hashes.SHA256()))
        elif alg == -8:
            key.verify(sig, data)
        else:
            key.verify(sig, data, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature:
        raise PasskeyError("the passkey signature does not match")


def finish_registration(cred, challenge, origin, rp_id):
    """Check a navigator.credentials.create() answer. Returns the key to store."""
    if not HAVE_CRYPTO:
        raise PasskeyError("passkeys need the cryptography package")
    try:
        cid = unb64u(cred.get("id"), 1024)
        cdj = unb64u(cred.get("clientDataJSON"), 4096)
        ad = unb64u(cred.get("authenticatorData"), 4096)
        spki = unb64u(cred.get("publicKey"), 4096)
        alg = int(cred.get("alg"))
    except (ValueError, TypeError):
        raise PasskeyError("bad passkey answer")
    if not cid or alg not in ALGS:
        raise PasskeyError("unsupported passkey")
    check_client_data(cdj, "webauthn.create", challenge, origin)
    _, count = check_auth_data(ad, rp_id, attested=True)
    n = struct.unpack(">H", ad[53:55])[0] if len(ad) >= 55 else -1
    if n != len(cid) or ad[55:55 + n] != cid:
        raise PasskeyError("credential id does not match")
    load_key(spki, alg)
    transports = [t for t in (cred.get("transports") or []) if isinstance(t, str) and re.fullmatch(r"[a-z-]{1,20}", t)][:6]
    return {"id": b64u(cid), "pub": b64u(spki), "alg": alg, "count": count, "rp": rp_id, "transports": transports}


def finish_login(cred, key, challenge, origin, rp_id):
    """Check a navigator.credentials.get() answer against a stored key. Returns the new sign count."""
    if not HAVE_CRYPTO:
        raise PasskeyError("passkeys need the cryptography package")
    try:
        cdj = unb64u(cred.get("clientDataJSON"), 4096)
        ad = unb64u(cred.get("authenticatorData"), 4096)
        sig = unb64u(cred.get("signature"), 2048)
    except (ValueError, TypeError):
        raise PasskeyError("bad passkey answer")
    check_client_data(cdj, "webauthn.get", challenge, origin)
    _, count = check_auth_data(ad, rp_id)
    verify_signature(unb64u(key["pub"]), key["alg"], sig, ad + hashlib.sha256(cdj).digest())
    if count and key.get("count") and count <= key["count"]:
        raise PasskeyError("this passkey's counter went backwards (a copied key?)")
    return count


# ----------------------------------------------------------------------- state
def blank_account(user, pw, recovery=""):
    return {"user": user, "pw": hash_password(pw) if pw is not None else "", "created": int(time.time()), "handle": b64u(secrets.token_bytes(16)),
            "recovery": recovery, "recovery_ok": False,     # proven by a code sent right after set-up
            "totp": {"on": False, "secret": "", "last": 0},
            "email": {"on": False, "address": "", "smtp": None, "reset": bool(recovery)},
            "passkey": {"on": False, "keys": []},
            "backup": [], "sessions": {}}


def lockout_of(a):
    """The account's lockout settings, or the defaults: {"tries", "wait" (0 = automatic), "idle"}."""
    lk = (a or {}).get("lockout")
    lk = lk if isinstance(lk, dict) else {}
    return {"tries": lk["tries"] if lk.get("tries") in LOCK_TRIES else FREE_TRIES,
            "wait": lk["wait"] if lk.get("wait") in LOCK_WAITS else 0,
            "idle": lk["idle"] if lk.get("idle") in IDLE_TIMES else SESSION_IDLE}


def wait_weaker(new, cur):
    """True when lockout wait `new` lets someone guess faster than `cur` at some point. Automatic (0) starts at
    30 s and climbs to MAX_WAIT, so a fixed wait under MAX_WAIT is weaker than it, and it is weaker than any
    fixed wait (all are over 30 s)."""
    if new == cur:
        return False
    if cur == 0:
        return new < MAX_WAIT
    return new == 0 or new < cur


class FileLock:
    """A re-entrant lock that also holds an flock on DATA/auth.json.lock, so `server.py reset-password` (another
    process) and the running server never change auth.json at the same time."""

    def __init__(self, path):
        self.path, self.inner, self.depth, self.fd = path, threading.RLock(), 0, None

    def __enter__(self):
        self.inner.acquire()
        if self.depth == 0 and fcntl:
            try:
                self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
                fcntl.flock(self.fd, fcntl.LOCK_EX)
            except OSError:
                if self.fd is not None:
                    os.close(self.fd)
                self.fd = None
                self.inner.release()
                raise
        self.depth += 1
        return self

    def __exit__(self, *_):
        self.depth -= 1
        if self.depth == 0 and self.fd is not None:
            os.close(self.fd)                  # closing lets the flock go
            self.fd = None
        self.inner.release()


class Auth:
    """auth.json plus what lives only in memory (tickets, codes, challenges, the wrong-try counter)."""

    paused = False             # True: someone the owner paused, on the sign-in page only (people.py PausedAuth)
    ghost = False              # True: a stand-in for a name without an account (people.py GhostAuth)

    def __init__(self, data):
        self.data = data
        self.prefix = ""       # goes before session tokens and tickets: whose they are (people.py)
        self.lock = FileLock(data / "auth.json.lock")
        self.gen = None        # auth.json's "gen" as this process last saw or wrote it
        self.tickets = {}      # sha(ticket) -> {"t", "tries", "code", "code_t", "sends", "last", "chal", "chal_t"}
        self.pending = {}      # sha(session) -> {"totp": {...}, "email": {...}, "pk": {...}}
        self.fails = 0
        self.wait_until = 0.0
        self.forgot_reset()

    def forgot_reset(self):
        """Forget the password-reset code and its send limits (memory only)."""
        self.forgot = None     # {"code": sha(code), "t", "tries"}
        self.forgot_last = 0.0
        self.forgot_sends = []

    @property
    def path(self):
        return self.data / "auth.json"

    def load(self):
        try:
            a = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            return None
        if not (isinstance(a, dict) and a.get("pw")):
            return None
        g = a.get("gen")
        if g != self.gen:
            if self.gen is not None or g is not None:
                # Changed by another process (a server command): what this one holds in memory was for the
                # old account state, so half-done sign-ins, settings codes and reset codes end.
                self.tickets.clear()
                self.pending.clear()
                self.forgot = None
            self.gen = g
        return a

    def save(self, a):
        a["gen"] = self.gen = secrets.token_hex(8)
        tmp = self.path.with_name("auth.json.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(a, f, indent=1)
        os.replace(tmp, self.path)

    def reset(self):
        with self.lock:
            self.path.unlink(missing_ok=True)
            self.gen = None
            self.tickets.clear()
            self.pending.clear()
            self.fails, self.wait_until = 0, 0.0
            self.forgot_reset()

    def has_account(self):
        return self.load() is not None

    # ------------------------------------------------------ wrong tries
    def wait(self):
        """Seconds until another password or code may be tried (0 = now)."""
        return max(0, int(self.wait_until - time.time() + 0.999))

    def failed(self, what):
        with self.lock:
            self.fails += 1
            lk = lockout_of(self.load())
            if self.fails >= lk["tries"]:
                self.wait_until = time.time() + (lk["wait"] or min(MAX_WAIT, 30 * 2 ** (self.fails - lk["tries"])))
            log(f"wrong {what} ({self.fails} in a row)")

    def succeeded(self):
        with self.lock:
            self.fails, self.wait_until = 0, 0.0

    # ---------------------------------------------------------- sessions
    def new_session(self, a, agent):
        token = self.prefix + secrets.token_urlsafe(32)
        now = int(time.time())
        a["sessions"][sha(token)] = {"created": now, "seen": now, "agent": (agent or "")[:120]}
        if len(a["sessions"]) > MAX_SESSIONS:
            for k in sorted(a["sessions"], key=lambda k: a["sessions"][k]["seen"])[:-MAX_SESSIONS]:
                del a["sessions"][k]
        return token

    def session(self, token):
        """sha(token) if it is a live session, else None. Ends sessions that ran out."""
        if not token or len(token) > 100:
            return None
        with self.lock:
            a = self.load()
            if not a:
                return None
            now, h, idle = time.time(), sha(token), lockout_of(a)["idle"]
            dead = [k for k, s in a["sessions"].items() if now - s["seen"] > idle or now - s["created"] > SESSION_MAX]
            for k in dead:
                del a["sessions"][k]
            s = a["sessions"].get(h)
            if s and now - s["seen"] > 600:
                s["seen"] = int(now)
                dead = True
            if dead:
                self.save(a)
            return h if s else None

    def end_session(self, h):
        with self.lock:
            a = self.load()
            if a and a["sessions"].pop(h, None):
                self.pending.pop(h, None)
                self.save(a)

    def end_sessions(self, a, keep=None):
        a["sessions"] = {k: v for k, v in a["sessions"].items() if k == keep}
        self.pending = {k: v for k, v in self.pending.items() if k == keep}

    # ------------------------------------------------------------ tickets
    def new_ticket(self):
        t = self.prefix + secrets.token_urlsafe(32)
        now = time.time()
        self.tickets = {k: v for k, v in self.tickets.items() if now - v["t"] < TICKET_TTL}
        self.tickets[sha(t)] = {"t": now, "tries": 0, "sends": 0, "last": 0}
        return t

    def ticket(self, t):
        if not isinstance(t, str) or len(t) > 100:
            return None
        tk = self.tickets.get(sha(t))
        if tk and time.time() - tk["t"] < TICKET_TTL:
            return tk
        self.tickets.pop(sha(t), None)
        return None

    def drop_ticket(self, t):
        self.tickets.pop(sha(t), None)

    def pend(self, sess):
        return self.pending.setdefault(sess, {})


def methods_on(a):
    out = [m for m in METHODS if a[m]["on"]]
    return [m for m in out if m != "passkey" or a["passkey"]["keys"]]


def recovery_address(a):
    """Where password reset codes go: the recovery address given at set-up (or changed later with the
    password + a code), else the proven email-codes address, else "" (no reset by email)."""
    r = a.get("recovery")
    if isinstance(r, str) and r and a.get("recovery_ok") is True:
        return r
    return a["email"]["address"] if "email" in methods_on(a) else ""


def reset_by_email(a):
    """Can a forgotten password be reset with an emailed code? Needs a recovery address and the "reset by
    email" tick box (on for accounts made with a recovery address; accounts made before it existed must not
    get it silently, so for them it stays off until the owner turns it on with the password)."""
    return bool(recovery_address(a)) and a["email"].get("reset") is True and bool(a["email"]["smtp"] or MAILER)


def mask_email(addr):
    user, _, dom = addr.partition("@")
    return (user[:2] + "…" if len(user) > 2 else user[:1] + "…") + "@" + dom


# ---------------------------------------------------------------------- routes
# Mixed into server.Handler, which provides send/json/error/json_body, AUTH (an Auth)
# and self.sess (sha of this browser's session, set by its guard()).
PUBLIC_POSTS = {"/api/auth/login", "/api/auth/verify", "/api/auth/email-code", "/api/auth/passkey-options",
                "/api/auth/logout", "/api/auth/setup", "/api/auth/forgot", "/api/auth/reset",
                "/api/auth/invite", "/api/auth/invite-info"}
IP_RE = re.compile(r"^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$", re.I)
MAIL_SERVICE_OFF = ("Verso's mail service is turned off on this server, so no code can be sent. Sign in with a backup "
                    "code or another second step, then choose your own mail server in Sign-in settings.")
NO_RESET = ("This account has no password reset by email (no recovery address, or it is turned off in Sign-in "
            "settings). Whoever runs this server can set a new password: python3 server.py reset-password")
RESET_MAX = 5                       # reset emails per hour, whatever name was typed
MAIL_FAILED = "Could not send the email (the mail server said no, or could not be reached). The details are in the Verso log."


LOCAL_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:|$)")


class AuthRoutes:
    AUTH = None                 # whose sign-in this request is about: the owner's, or a person's (server.py guard)
    PEOPLE = None
    sess = None

    def site(self):
        """(origin, rp_id, https). rp_id is None on an IP address: passkeys need a name (e.g. localhost)."""
        host = (self.headers.get("Host") or "").lower()
        name = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        proxied = name not in ("localhost", "127.0.0.1", "[::1]")
        https = proxied and (self.headers.get("X-Forwarded-Proto") or "").lower() == "https"
        return f"{'https' if https else 'http'}://{host}", (None if IP_RE.match(name) else name), https

    def cookie_token(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                return v
        return None

    def cookie(self, token=None):
        v = f"{COOKIE}={token or ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_MAX if token else 0}"
        return {"Set-Cookie": v + ("; Secure" if self.site()[2] else "")}

    def reply(self, obj, headers=None):
        self.send(200, json.dumps(obj), headers=headers)

    # ------------------------------------------------------------- helpers
    def too_soon(self):
        w = self.AUTH.wait()
        if w:
            self.error(429, f"Too many wrong tries. Try again in {w} seconds.", wait=w)
        return bool(w)

    def password_ok(self, a, req):
        """Answers the request itself when the password is wrong (or tries must wait)."""
        if self.too_soon():
            return False
        if not check_password(str(req.get("password") or "")[:1024], a["pw"]):
            self.AUTH.failed("password")
            self.error(403, "Wrong password.")
            return False
        return True

    def signed_in(self, a, how, more=None):
        A = self.AUTH
        A.succeeded()
        tok = self.cookie_token()
        old, before = sha(tok or ""), self.PEOPLE.by_token(tok) if tok else None      # this browser was signed in before: the new session takes its place
        a["sessions"].pop(old, None)
        A.pending.pop(old, None)
        if before and before is not A:             # someone else was: on its own thread, as A's lock is held here
            threading.Thread(target=before.end_session, args=(old,), daemon=True).start()
        token = A.new_session(a, self.headers.get("User-Agent"))
        A.save(a)
        log(f"signed in ({how})")
        self.reply({"ok": True, **(more or {})}, self.cookie(token))

    def ensure_backup(self, a):
        """New backup codes the first time two-step sign-in goes on (shown once), else None."""
        if a["backup"]:
            return None
        codes, a["backup"] = new_backup_codes()
        return codes

    def state(self, a):
        _, rp, _ = self.site()
        out = {"account": bool(a), "signedIn": bool(self.sess and a)}
        if not out["signedIn"]:
            return out
        smtp, keys = a["email"]["smtp"], a["passkey"]["keys"]
        out.update({
            "user": a["user"],
            "totp": {"on": a["totp"]["on"]},
            "email": {"on": a["email"]["on"], "address": a["email"]["address"],
                      "reset": a["email"].get("reset") is True,
                      "recovery": recovery_address(a) or a.get("recovery") or "", "recoveryOk": bool(recovery_address(a)),
                      "smtp": {**{k: smtp.get(k, "") for k in ("host", "port", "security", "user", "from")},
                               "passwordSet": bool(smtp.get("password"))} if smtp else None,
                      "service": (urlsplit(MAILER).hostname or "") if MAILER else ""},
            "passkey": {"on": a["passkey"]["on"] and bool(keys),
                        "keys": [{"id": k["id"], "name": k.get("name", ""), "added": k.get("added"), "used": k.get("used"),
                                  "rp": k["rp"], "here": k["rp"] == rp} for k in keys]},
            "backupLeft": len(a["backup"]), "sessions": len(a["sessions"]), "lockout": lockout_of(a),
            "lockoutChoices": {"tries": LOCK_TRIES, "wait": LOCK_WAITS, "idle": IDLE_TIMES},
            "passkeysPossible": HAVE_CRYPTO and rp is not None, "rpId": rp, "crypto": HAVE_CRYPTO,
            "owner": self.AUTH is self.PEOPLE.owner, "admin": self.PEOPLE.is_admin(self.uid)})
        if not out["owner"]:                   # the owner's mail server is not theirs to see
            out["email"]["smtp"] = None
        if not out["admin"]:                   # nor, for members, the lockout rules
            del out["lockout"], out["lockoutChoices"]
        return out

    # -------------------------------------------------------------- dispatch
    def auth_get(self, path):
        if path != "/api/auth/state":
            return self.error(404, "not found")
        return self.reply(self.state(self.AUTH.load()))

    def auth_post(self, path):
        req = self.json_body(20_000)
        if req is None:
            return
        name = path[len("/api/auth/"):]
        public = {"login": self.a_login, "verify": self.a_verify, "email-code": self.a_email_code,
                  "passkey-options": self.a_passkey_options, "logout": self.a_logout, "setup": self.a_setup,
                  "forgot": self.a_forgot, "reset": self.a_reset, "invite": self.a_invite, "invite-info": self.a_invite_info}
        private = {"password": self.a_password, "logout-others": self.a_logout_others, "totp": self.a_totp,
                   "email": self.a_email, "passkey": self.a_passkey, "backup": self.a_backup,
                   "lockout": self.a_lockout, "recovery": self.a_recovery}
        if name in ("login", "forgot", "reset"):
            self.AUTH = self.PEOPLE.by_name(req.get("user"))
        elif name in ("verify", "email-code", "passkey-options"):
            self.AUTH = self.PEOPLE.by_token(req.get("ticket")) or self.PEOPLE.owner
        elif name == "setup":
            self.AUTH = self.PEOPLE.owner
        if name in public:
            return public[name](req)
        # The mail server stays the owner's: whoever picks it could read everyone's password reset codes.
        if self.AUTH is not self.PEOPLE.owner and ((name == "email" and req.get("action") == "smtp") or
                                                   (name == "lockout" and not self.PEOPLE.is_admin(self.uid))):
            return self.error(403, "Only the owner of this Verso can change that.")
        if name not in private:
            return self.error(404, "not found")
        with self.AUTH.lock:   # load, change, save as one step; mail goes out after the lock is let go
            a = self.AUTH.load()
            if not a:
                return self.error(400, "Set up sign-in first.")
            if not self.sess:
                return self.error(401, "Sign in first.", signin=True)
            mail = private[name](req, a)
        if mail:
            self.deliver(mail)

    def deliver(self, mail):
        """mail = (smtp, to, kind, code, answer): send it, then answer (or say it failed).
        smtp None = Verso's mail service."""
        smtp, to, kind, code, answer = mail
        if smtp is None and not MAILER:
            log("an email code was asked for, but Verso's mail service is off (VERSO_MAILER) and no mail server is saved")
            return self.error(503, MAIL_SERVICE_OFF)
        try:
            send_mail(smtp, to, kind, code)
        except MailRefused as e:
            log(f"email to {mask_email(to)} refused by Verso's mail service")
            return self.error(429, str(e))
        except (OSError, smtplib.SMTPException, ValueError) as e:
            log(f"email to {mask_email(to)} failed: {type(e).__name__}: {e}")
            return self.error(502, MAIL_FAILED)
        log(f"email sent to {mask_email(to)}")
        self.reply(answer)

    # ------------------------------------------------------ signing in (public)
    def a_setup(self, req):
        """The first account, the owner's (only while there is none)."""
        user, pw = str(req.get("user") or "").strip(), req.get("password")
        email = str(req.get("email") or "").strip()
        if not USER_RE.match(user):
            return self.error(400, "Name: 1 to 64 letters, digits, spaces or . @ + - _")
        if not EMAIL_RE.match(email):
            return self.error(400, "Give an email address for resetting a forgotten password, e.g. you@example.com.")
        if not isinstance(pw, str) or not MIN_PASSWORD <= len(pw) <= 1024:
            return self.error(400, f"The password needs at least {MIN_PASSWORD} characters.")
        with self.AUTH.lock:
            if self.AUTH.load() or self.AUTH.path.exists():      # also a damaged one: nobody may take it over
                return self.error(409, "Sign-in is already set up.")
            if self.PEOPLE.name_taken(self.PEOPLE.load() or {"users": {}}, user):
                return self.error(409, "Someone on the list of people has that name: pick another.")
            self.signed_in(blank_account(user, pw, email), "new account")

    def a_login(self, req):
        A = self.AUTH
        user, pw = req.get("user"), req.get("password")
        if not isinstance(user, str) or not isinstance(pw, str) or len(user) > 64 or len(pw) > 1024:
            return self.error(400, "Fill in your name and password.")
        # One password check at a time, and the wait checked inside the lock: guesses sent all at once would
        # otherwise each pass the wait check before the first wrong one starts the lockout.
        with A.lock:
            if self.too_soon():
                return
            a = A.load()
            if not a:
                return self.error(400, "Sign-in is not set up.")
            good_pw = check_password(pw, a["pw"])          # always the slow check, so a wrong name takes as long
            good_user = hmac.compare_digest(user.strip().casefold().encode(), a["user"].casefold().encode())
            if not (good_pw and good_user):
                A.failed("name or password")
                return self.error(401, "Wrong name or password.")
            if A.paused:                                   # only after the right password: strangers learn nothing
                log("a paused person tried to sign in")
                return self.error(403, "Your access to this Verso is paused. Ask the person who manages it to let you in again.")
            ms = methods_on(a)
            if not ms:
                return self.signed_in(a, "password")
            t = A.new_ticket()
        _, rp, _ = self.site()
        self.reply({"step": "second", "ticket": t, "methods": ms, "backup": bool(a["backup"]),
                    "email": mask_email(a["email"]["address"]) if "email" in ms else "",
                    "passkeyHere": any(k["rp"] == rp for k in a["passkey"]["keys"])})

    def a_email_code(self, req):
        A = self.AUTH
        with A.lock:
            tk, a = A.ticket(req.get("ticket")), A.load()
            if not tk or not a:
                return self.error(401, "Sign-in took too long: start again.", restart=True)
            if "email" not in methods_on(a):
                return self.error(400, "Email codes are off.")
            now = time.time()
            if tk["sends"] >= EMAIL_MAX:
                return self.error(429, "That is enough emails for one sign-in: start again.")
            if now - tk["last"] < EMAIL_GAP:
                return self.error(429, f"Wait {int(EMAIL_GAP - (now - tk['last'])) + 1} seconds before asking for another code.")
            code = f"{secrets.randbelow(10 ** 6):06d}"
            tk.update(code=sha(code), code_t=now, sends=tk["sends"] + 1, last=now)
            to, smtp = a["email"]["address"], a["email"]["smtp"]
        self.deliver((smtp, to, "signin", code, {"ok": True, "to": mask_email(to)}))

    def a_passkey_options(self, req):
        A = self.AUTH
        _, rp, _ = self.site()
        with A.lock:
            tk, a = A.ticket(req.get("ticket")), A.load()
            if not tk or not a:
                return self.error(401, "Sign-in took too long: start again.", restart=True)
            keys = [k for k in a["passkey"]["keys"] if k["rp"] == rp]
            if "passkey" not in methods_on(a) or not keys or not HAVE_CRYPTO:
                return self.error(400, "No passkey works at this address." if "passkey" in methods_on(a) else "Passkeys are off.")
            chal = secrets.token_bytes(32)
            tk.update(chal=chal, chal_t=time.time())
        self.reply({"publicKey": {"challenge": b64u(chal), "rpId": rp, "timeout": 120000, "userVerification": "preferred",
                                  "allowCredentials": [{"type": "public-key", "id": k["id"], "transports": k.get("transports") or []}
                                                       for k in keys]}})

    def a_verify(self, req):
        A = self.AUTH
        origin, rp, _ = self.site()
        with A.lock:                                   # the wait checked inside the lock, as in a_login
            if self.too_soon():
                return
            t, a = req.get("ticket"), A.load()
            tk = A.ticket(t)
            if not tk or not a:
                return self.error(401, "Sign-in took too long: start again.", restart=True)
            method, code = req.get("method"), str(req.get("code") or "").strip().replace(" ", "")[:40]
            ms, ok, why = methods_on(a), False, "That code is not right."
            if method == "totp" and "totp" in ms:
                step = totp_match(a["totp"]["secret"], code, a["totp"]["last"])
                if step is not None:
                    a["totp"]["last"], ok = step, True
            elif method == "email" and "email" in ms:
                if not tk.get("code") or time.time() - tk["code_t"] > CODE_TTL:
                    why = "That code has run out: ask for a new one."
                else:
                    ok = hmac.compare_digest(sha(code), tk["code"])
                    if ok:
                        tk["code"] = None
            elif method == "backup" and ms:
                h = sha(norm_backup(code))
                if h in a["backup"]:
                    a["backup"].remove(h)
                    ok = True
            elif method == "passkey" and "passkey" in ms:
                cred = req.get("credential") if isinstance(req.get("credential"), dict) else {}
                key = next((k for k in a["passkey"]["keys"] if k["id"] == cred.get("id") and k["rp"] == rp), None)
                chal, tk["chal"] = tk.get("chal"), None        # a challenge is good for one answer
                why = "That passkey did not work."
                if key and chal and time.time() - tk["chal_t"] < CHALLENGE_TTL:
                    try:
                        key["count"], key["used"], ok = finish_login(cred, key, chal, origin, rp), int(time.time()), True
                    except PasskeyError as e:
                        log(f"passkey refused: {e}")
            else:
                return self.error(400, "That way of signing in is not on.")
            if not ok:
                tk["tries"] += 1
                A.failed(f"{method} code")
                restart = tk["tries"] >= FREE_TRIES
                if restart:
                    A.drop_ticket(t)
                return self.error(401, why + (" Too many tries: start again." if restart else ""), restart=restart)
            A.drop_ticket(t)
            self.signed_in(a, method)

    def a_logout(self, req):
        tok = self.cookie_token()
        with self.AUTH.lock:
            a = self.AUTH.load()
            if a and tok and a["sessions"].pop(sha(tok), None):
                self.AUTH.save(a)
                log("signed out")
        self.reply({"ok": True}, self.cookie(None))

    # ------------------------------------------------- forgotten password (public)
    def a_forgot(self, req):
        """Email a reset code to the proven address. Whatever the name, the answer is the same and comes at
        once (the email goes out in the background), so this can't be used to find the name. Only the right
        name uses up the send limits, so strangers can't use up the owner's emails; over a limit, no email."""
        A = self.AUTH
        user = req.get("user")
        if not isinstance(user, str) or not user.strip() or len(user) > 64:
            return self.error(400, "Fill in your name.")
        answer = {"ok": True}
        with A.lock:
            a = A.load()
            if not a:
                return self.error(400, "Sign-in is not set up.")
            can, several = reset_by_email(a) and not A.ghost, self.PEOPLE.any()
            if not can and not several:
                return self.error(400, NO_RESET)
            if not hmac.compare_digest(user.strip().casefold().encode(), a["user"].casefold().encode()):
                log("password reset asked for with a wrong name (no email sent)")
                return self.reply(answer)
            now = time.time()
            A.forgot_sends = [t for t in A.forgot_sends if now - t < 3600]
            if now - A.forgot_last < EMAIL_GAP or len(A.forgot_sends) >= RESET_MAX:
                log("password reset asked for again too soon (no email sent)")
                return self.reply(answer)
            A.forgot_last = now
            A.forgot_sends.append(now)
            code = f"{secrets.randbelow(10 ** 6):06d}"
            A.forgot = {"code": sha(code), "t": now, "tries": 0}
            to, smtp = recovery_address(a), a["email"]["smtp"]
        if not can:
            # With several people, "no recovery address" would tell a stranger the name exists. A code nobody
            # gets is set all the same, so wrong codes are counted and answered alike for every name.
            log("password reset asked for a name without one (no email sent)")
            return self.reply(answer)
        log("password reset code asked for")
        threading.Thread(target=send_quietly, args=(smtp, to, "reset", code), daemon=True).start()
        self.reply(answer)

    def a_reset(self, req):
        """Name + emailed code + new password. With an authenticator app or passkeys on as well, the mailbox
        alone is not enough: an app code or a backup code too. Every device is signed out after."""
        A = self.AUTH
        user, code, pw, second = req.get("user"), req.get("code"), req.get("password"), req.get("second")
        if not all(isinstance(x, str) for x in (user, code)) or len(user) > 64:
            return self.error(400, "Fill in your name and the code from the email.")
        if not isinstance(pw, str) or not MIN_PASSWORD <= len(pw) <= 1024:
            return self.error(400, f"The new password needs at least {MIN_PASSWORD} characters.")
        second = str(second or "").strip().replace(" ", "")[:40]
        with A.lock:                                   # the wait checked inside the lock, as in a_login
            if self.too_soon():
                return
            a = A.load()
            if not a:
                return self.error(400, "Sign-in is not set up.")
            can = reset_by_email(a) and not A.ghost
            if not can and not self.PEOPLE.any():
                return self.error(400, NO_RESET)
            f = A.forgot

            def wrong(what, msg, **extra):
                if not f:                              # no code is out: nothing to guess, so no lockout
                    return self.error(401, msg, **extra)
                f["tries"] += 1
                if f["tries"] >= FREE_TRIES:
                    A.forgot = None
                    msg += " Too many tries: ask for a new code."
                A.failed(what)
                return self.error(401, msg, **extra)

            good_user = hmac.compare_digest(user.strip().casefold().encode(), a["user"].casefold().encode())
            good_code = can and bool(f) and time.time() - f["t"] <= CODE_TTL and \
                hmac.compare_digest(sha(code.strip().replace(" ", "")[:40]), f["code"])
            if not (good_user and good_code):
                return wrong("reset code", "That name or code is not right (a code works for 10 minutes).")
            others = [m for m in methods_on(a) if m != "email"]
            # Email codes going to the same mailbox as the reset code: that mailbox alone must not be enough.
            same_box = "email" in methods_on(a) and \
                a["email"]["address"].strip().casefold() == recovery_address(a).strip().casefold()
            if others or same_box:
                ask = ("One more step: the 6-digit code from your authenticator app, or one of your backup codes."
                       if "totp" in others else "One more step: one of your backup codes.")
                if not second:
                    return self.error(401, ask, second=True)
                ok = False
                if "totp" in others:
                    step = totp_match(a["totp"]["secret"], second, a["totp"]["last"])
                    if step is not None:
                        a["totp"]["last"], ok = step, True
                if not ok and sha(norm_backup(second)) in a["backup"]:
                    a["backup"].remove(sha(norm_backup(second)))
                    ok = True
                if not ok:
                    return wrong("reset second step", "That code is not right. " + ask, second=True)
            a["pw"], a["links_end"] = hash_password(pw), time.time()
            A.end_sessions(a)                          # a reset signs every device out
            A.tickets.clear()                          # sign-ins half done with the old password end too
            A.forgot = None
            A.succeeded()
            A.save(a)
            log("password reset by email")
        self.reply({"ok": True})

    # ------------------------------------------- settings (signed in, AUTH.lock held)
    # Each returns None after answering, or a mail to send once the lock is let go (see deliver).
    def a_password(self, req, a):
        new = req.get("new")
        if not self.password_ok(a, {"password": req.get("current")}):
            return
        if not isinstance(new, str) or not MIN_PASSWORD <= len(new) <= 1024:
            return self.error(400, f"The new password needs at least {MIN_PASSWORD} characters.")
        a["pw"], a["links_end"] = hash_password(new), time.time()     # one-time links made before this end (people.py)
        self.AUTH.forgot = None                          # a reset code asked for before this stops working
        ended = len(a["sessions"]) - 1
        self.AUTH.end_sessions(a, keep=self.sess)        # a changed password signs every other device out
        self.AUTH.save(a)
        log("password changed")
        self.reply({"ok": True, "ended": ended})

    def a_lockout(self, req, a):
        """{tries, wait, idle[, password]}: lockout after wrong tries, and how long an unused device stays signed in.
        Anything that makes it easier to get in (more tries, a shorter lockout, a longer idle time) needs the password."""
        cur, new = lockout_of(a), {}
        for k, allowed in (("tries", LOCK_TRIES), ("wait", LOCK_WAITS), ("idle", IDLE_TIMES)):
            v = req.get(k, cur[k])
            if v not in allowed or isinstance(v, bool):
                return self.error(400, f"Pick one of the listed choices for {k}.")
            new[k] = v
        weaker = new["tries"] > cur["tries"] or wait_weaker(new["wait"], cur["wait"]) or new["idle"] > cur["idle"]
        if weaker and not self.password_ok(a, req):
            return
        o = self.PEOPLE.owner
        with o.lock:                       # the rules are the owner's account's, also when an admin changes them
            a = o.load()
            a["lockout"] = new
            o.save(a)
        log(f"lockout settings: {new['tries']} tries, wait {new['wait'] or 'automatic'}, idle {new['idle']} s")
        self.reply({"ok": True, "lockout": new})

    def a_logout_others(self, req, a):
        ended = len(a["sessions"]) - 1
        self.AUTH.end_sessions(a, keep=self.sess)
        self.AUTH.save(a)
        self.reply({"ok": True, "ended": ended})

    def a_backup(self, req, a):
        if not self.password_ok(a, req):
            return
        codes, a["backup"] = new_backup_codes()
        self.AUTH.save(a)
        log("new backup codes")
        self.reply({"ok": True, "backup": codes})

    def a_totp(self, req, a):
        p, act = self.AUTH.pend(self.sess), req.get("action")
        if act == "start":
            secret = base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")
            p["totp"] = {"secret": secret, "t": time.time(), "tries": 0}
            uri = otpauth_uri(a["user"], secret)
            return self.reply({"secret": secret, "uri": uri, "qr": qr_data_uri(uri)})
        if act == "confirm":
            pt = p.get("totp")
            if not pt or time.time() - pt["t"] > CODE_TTL:
                return self.error(400, "Start again: press Set up.")
            if self.too_soon():
                return
            step = totp_match(pt["secret"], str(req.get("code") or "").replace(" ", ""), 0)
            if step is None:
                pt["tries"] += 1
                self.AUTH.failed("app code (setup)")
                return self.error(400, "That code is not right. Check the phone's clock, and use the newest code.")
            del p["totp"]
            a["totp"] = {"on": True, "secret": pt["secret"], "last": step}
            backup = self.ensure_backup(a)
            self.AUTH.save(a)
            log("authenticator app on")
            return self.reply({"ok": True, "backup": backup})
        if act == "off":
            if not self.password_ok(a, req):
                return
            a["totp"] = {"on": False, "secret": "", "last": 0}
            self.AUTH.save(a)
            log("authenticator app off")
            return self.reply({"ok": True})
        self.error(400, "unknown action")

    def a_email(self, req, a):
        p, act, e = self.AUTH.pend(self.sess), req.get("action"), a["email"]
        if act == "smtp":
            # while email codes are on, the codes travel this way: changing it needs the password
            if e["on"] and not self.password_ok(a, req):
                return
            form = req.get("smtp") if isinstance(req.get("smtp"), dict) else {}
            if form.get("service") is True:            # Verso's mail service: no settings to keep
                if not MAILER:
                    return self.error(400, "Verso's mail service is turned off on this server: set up your own mail server.")
                smtp = None
            else:
                smtp, err = check_smtp(form, e["smtp"])
                if err:
                    return self.error(400, err)
            e["smtp"] = smtp
            self.AUTH.save(a)
            return self.reply({"ok": True})
        if act in ("test", "start"):
            if not e["smtp"] and not MAILER:
                return self.error(400, "Save the mail server first.")
            to = str(req.get("address") or "").strip()
            if not EMAIL_RE.match(to):
                return self.error(400, "Give an email address, e.g. you@example.com.")
            pe, now = p.setdefault("email", {"sends": 0, "last": 0}), time.time()
            if now - pe["last"] < EMAIL_GAP:
                return self.error(429, f"Wait {int(EMAIL_GAP - (now - pe['last'])) + 1} seconds before sending another email.")
            if pe["sends"] >= EMAIL_MAX * 2:
                return self.error(429, "That is enough emails for now: sign out and in again to send more.")
            pe["sends"], pe["last"] = pe["sends"] + 1, now
            if act == "test":
                return (e["smtp"], to, "test", "", {"ok": True})
            code = f"{secrets.randbelow(10 ** 6):06d}"
            pe.update(address=to, code=sha(code), t=now, tries=0)
            return (e["smtp"], to, "setup", code, {"ok": True})
        if act == "confirm":
            pe = p.get("email") or {}
            if not pe.get("code") or time.time() - pe["t"] > CODE_TTL:
                return self.error(400, "Send a code first (it works for 10 minutes).")
            if self.too_soon():
                return
            if not hmac.compare_digest(sha(str(req.get("code") or "").strip()), pe["code"]):
                pe["tries"] += 1
                self.AUTH.failed("email code (setup)")
                if pe["tries"] >= FREE_TRIES:
                    pe["code"] = None
                return self.error(400, "That code is not right." + (" Send a new one." if not pe["code"] else ""))
            e.update(on=True, address=pe["address"])
            self.AUTH.forgot = None                      # a reset code sent to the old address stops working
            p.pop("email", None)
            backup = self.ensure_backup(a)
            self.AUTH.save(a)
            log("email codes on")
            return self.reply({"ok": True, "backup": backup})
        if act == "reset":
            # resetting a forgotten password by email: turning it on is a weakening, so it asks the password
            on = req.get("on") is True
            if on and not self.password_ok(a, req):
                return
            e["reset"] = on
            self.AUTH.forgot = None
            self.AUTH.save(a)
            log(f"password reset by email {'on' if on else 'off'}")
            return self.reply({"ok": True})
        if act == "off":
            if not self.password_ok(a, req):
                return
            e["on"] = False
            self.AUTH.forgot = None
            self.AUTH.save(a)
            log("email codes off")
            return self.reply({"ok": True})
        self.error(400, "unknown action")

    def a_recovery(self, req, a):
        """Change the recovery address: the password, then a code sent to the new address."""
        p, act = self.AUTH.pend(self.sess), req.get("action")
        if act == "start":
            if not self.password_ok(a, req):
                return
            if not a["email"]["smtp"] and not MAILER:
                return self.error(400, "Set up a mail server first (Code by email > Send codes through).")
            to = str(req.get("address") or "").strip()
            if not EMAIL_RE.match(to):
                return self.error(400, "Give an email address, e.g. you@example.com.")
            pr, now = p.setdefault("recovery", {"sends": 0, "last": 0}), time.time()
            if now - pr["last"] < EMAIL_GAP:
                return self.error(429, f"Wait {int(EMAIL_GAP - (now - pr['last'])) + 1} seconds before sending another email.")
            if pr["sends"] >= EMAIL_MAX:
                return self.error(429, "That is enough emails for now: sign out and in again to send more.")
            code = f"{secrets.randbelow(10 ** 6):06d}"
            pr.update(sends=pr["sends"] + 1, last=now, address=to, code=sha(code), t=now, tries=0)
            return (a["email"]["smtp"], to, "recovery", code, {"ok": True})
        if act == "confirm":
            pr = p.get("recovery") or {}
            if not pr.get("code") or time.time() - pr["t"] > CODE_TTL:
                return self.error(400, "Send a code first (it works for 10 minutes).")
            if self.too_soon():
                return
            if not hmac.compare_digest(sha(str(req.get("code") or "").strip()), pr["code"]):
                pr["tries"] += 1
                self.AUTH.failed("email code (recovery)")
                if pr["tries"] >= FREE_TRIES:
                    pr["code"] = None
                return self.error(400, "That code is not right." + (" Send a new one." if not pr["code"] else ""))
            a["recovery"], a["recovery_ok"], a["links_end"] = pr["address"], True, time.time()
            a["email"]["reset"] = True                 # the password was given at "start"
            p.pop("recovery", None)
            self.AUTH.forgot = None                    # a reset code sent to the old address stops working
            self.AUTH.save(a)
            log("recovery address changed")
            return self.reply({"ok": True})
        self.error(400, "unknown action")

    def a_passkey(self, req, a):
        p, act, pk = self.AUTH.pend(self.sess), req.get("action"), a["passkey"]
        origin, rp, _ = self.site()
        if act == "options":
            if not HAVE_CRYPTO:
                return self.error(400, "Passkeys need the cryptography package (the Verso container has it).")
            if not rp:
                return self.error(400, "Passkeys need a name, not a number, in the address: open Verso at http://localhost:8470.")
            chal = secrets.token_bytes(32)
            p["pk"] = {"chal": chal, "t": time.time()}
            return self.reply({"publicKey": {
                "challenge": b64u(chal), "rp": {"name": "Verso", "id": rp},
                "user": {"id": a["handle"], "name": a["user"], "displayName": a["user"]},
                "pubKeyCredParams": [{"type": "public-key", "alg": x} for x in ALGS],
                "timeout": 120000, "attestation": "none",
                "authenticatorSelection": {"residentKey": "preferred", "userVerification": "preferred"},
                "excludeCredentials": [{"type": "public-key", "id": k["id"]} for k in pk["keys"] if k["rp"] == rp]}})
        if act == "add":
            pp = p.pop("pk", None)
            if not pp or time.time() - pp["t"] > CHALLENGE_TTL:
                return self.error(400, "That took too long: try again.")
            cred = req.get("credential") if isinstance(req.get("credential"), dict) else {}
            try:
                key = finish_registration(cred, pp["chal"], origin, rp)
            except PasskeyError as err:
                log(f"passkey not added: {err}")
                return self.error(400, f"The passkey could not be added: {err}.")
            if any(k["id"] == key["id"] for k in pk["keys"]):
                return self.error(409, "That passkey is already on the list.")
            if len(pk["keys"]) >= 20:
                return self.error(400, "20 passkeys is the most: remove one first.")
            name = re.sub(r"[\x00-\x1f]", "", str(req.get("name") or "")).strip()[:40] or f"Passkey {len(pk['keys']) + 1}"
            key.update(name=name, added=int(time.time()), used=None)
            pk["keys"].append(key)
            backup = None
            if req.get("on"):
                pk["on"] = True
                backup = self.ensure_backup(a)
            self.AUTH.save(a)
            log("passkey added")
            return self.reply({"ok": True, "backup": backup})
        if act == "on":
            if not pk["keys"]:
                return self.error(400, "Add a passkey first.")
            pk["on"] = True
            backup = self.ensure_backup(a)
            self.AUTH.save(a)
            log("passkeys on")
            return self.reply({"ok": True, "backup": backup})
        if act in ("off", "remove"):
            if not self.password_ok(a, req):
                return
            if act == "remove":
                before = len(pk["keys"])
                pk["keys"] = [k for k in pk["keys"] if k["id"] != req.get("id")]
                if len(pk["keys"]) == before:
                    return self.error(404, "No such passkey.")
                pk["on"] = pk["on"] and bool(pk["keys"])
            else:
                pk["on"] = False
            self.AUTH.save(a)
            log(f"passkey {act}")
            return self.reply({"ok": True})
        self.error(400, "unknown action")
