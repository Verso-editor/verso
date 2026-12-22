#!/usr/bin/env python3
"""Verso mail service (https://smtp.versoeditor.co.za): sends sign-in code emails for Verso apps that have no
mail server of their own.

It does one job. POST /send with {"to": address, "kind": "signin" | "setup" | "reset" | "recovery" | "invite" | "test", "code": "123456"} sends
one email with Verso's own fixed wording. For "invite" the code is a one-time link, and only links to the Verso addresses
in MAILER_INVITE_HOSTS are sent, so nobody can mail people a link to a site of their own. Callers can't choose the sender, subject or text, so nobody can use
it to send anything else. Limits per address, per caller and per day stop it being used to flood someone.
It logs counts only, never addresses or codes. Mail goes to the Postfix next to it (MAILER_SMTP_HOST), which
signs it (DKIM) and delivers it.

Settings (environment; a bad value stops the service at start):
  MAILER_PORT 8495, MAILER_HOST 0.0.0.0, MAILER_SMTP_HOST postfix, MAILER_SMTP_PORT 25
  MAILER_FROM "Verso <no-reply@versoeditor.co.za>"     the From: line (DKIM signs this domain)
  MAILER_ENVELOPE bounces@mail.versoeditor.co.za        where delivery failures go (dropped there)
  MAILER_TRUST_PROXY 0    1 = take the caller from X-Forwarded-For (only behind a proxy that overwrites it)
  MAILER_INVITE_HOSTS ""   e.g. "verso.example.com, notes.example.org": Verso web apps whose invitation links it sends (empty = none)
  Limits, 0 = none: MAILER_PER_ADDRESS_DAY 10, MAILER_ADDRESS_GAP 20 (seconds), MAILER_PER_CALLER_DAY 30 (IPv6: per /48),
  MAILER_DAY_TOTAL 1000. Days are UTC. Counts live in memory: a restart starts them again.
"""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import signal
import smtplib
import sys
import threading
import time
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.1.0"
MAX_BODY = 1024
# same rule as Verso's auth.py, so anything Verso accepts is accepted here
EMAIL_RE = re.compile(r"^[^@\s<>\"',;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")
CODE_RE = re.compile(r"^\d{6}$")
# exactly what people.py makes; the host is checked against MAILER_INVITE_HOSTS
LINK_RE = re.compile(r"^https://([a-z0-9.-]{1,253}(?::\d{1,5})?)/#invite=u[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$", re.ASCII)
FOOTER = ("\n-- \nSent by the Verso mail service for a Verso app that sends its codes this way. Verso never asks "
          "for this code by phone or by email. If you did not ask for it, you can ignore this email.\n"
          "https://versoeditor.co.za\n")
KINDS = {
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


def log(msg):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


def env_int(name, default):
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    if not raw.isdigit():
        sys.exit(f"mailer: {name} must be a whole number, not {raw!r}")
    return int(raw)


def env_addr(name, default, display=False):
    raw = os.environ.get(name, "").strip() or default
    bare = re.sub(r"^[^<>\r\n]*<([^<>\r\n]+)>$", r"\1", raw) if display else raw
    if any(c in raw for c in "\r\n") or not EMAIL_RE.match(bare):
        sys.exit(f"mailer: {name} is not an email address: {raw!r}")
    return raw


def env_hosts(name):
    hosts = [h.strip().lower() for h in os.environ.get(name, "").split(",") if h.strip()]
    for h in hosts:
        if not re.fullmatch(r"[a-z0-9.-]{1,253}(:\d{1,5})?", h):
            sys.exit(f"mailer: {name}: {h!r} is not a host name")
    return frozenset(hosts)


def code_ok(kind, code):
    if kind == "test":
        return True
    return isinstance(code, str) and bool((LINK_RE if kind == "invite" else CODE_RE).fullmatch(code))


def compose(frm, to, kind, code):
    """The one email this service sends, or ValueError."""
    if kind not in KINDS:
        raise ValueError("kind")
    if not code_ok(kind, code):
        raise ValueError("code")
    subject, text = KINDS[kind]
    msg = EmailMessage()
    msg["From"], msg["To"] = frm, to
    msg["Subject"] = subject.format(code=code)
    msg["Date"] = formatdate(localtime=False, usegmt=True)
    msg["Message-ID"] = make_msgid(domain=frm.rsplit("@", 1)[1].rstrip(">"))
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    msg.set_content(text.format(code=code) + FOOTER)
    return msg


def caller_key(ip):
    """IPv6 callers count per /48: a home or a hosting customer can hold a whole /48 (65,536 /64s), and
    counting per /64 would let one of them use up the day's total for everyone."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "?"
    if a.version == 6:
        if a.ipv4_mapped:
            return str(a.ipv4_mapped)
        return str(ipaddress.ip_network(f"{a}/48", strict=False))
    return str(a)


class Limits:
    """Counts per UTC day. Addresses are kept only as keyed hashes (the key is new at every start)."""

    def __init__(self, per_address, gap, per_caller, total, clock=time.time):
        self.per_address, self.gap, self.per_caller, self.total = per_address, gap, per_caller, total
        self.clock, self.key, self.lock = clock, secrets.token_bytes(32), threading.Lock()
        self.day, self.addresses, self.callers, self.sent, self.refused = None, {}, {}, 0, 0

    def take(self, address, caller):
        """None if this email may go (and counts it), else which limit stops it."""
        now = self.clock()
        a = hmac.new(self.key, address.lower().encode(), hashlib.sha256).digest()
        with self.lock:
            day = int(now // 86400)
            if day != self.day:
                if self.day is not None:
                    log(f"day {self.day}: {self.sent} sent, {self.refused} refused by limits")
                self.day, self.addresses, self.callers, self.sent, self.refused = day, {}, {}, 0, 0
            count, last = self.addresses.get(a, (0, 0.0))
            why = ("day" if self.total and self.sent >= self.total else
                   "caller" if self.per_caller and self.callers.get(caller, 0) >= self.per_caller else
                   "address" if self.per_address and count >= self.per_address else
                   "gap" if self.gap and now - last < self.gap else None)
            if why:
                self.refused += 1
                return why
            self.addresses[a] = (count + 1, now)
            self.callers[caller] = self.callers.get(caller, 0) + 1
            self.sent += 1
            return None


REFUSED = {
    "day": "Verso's mail service has sent all the emails it can for today. Try again tomorrow, or set up your own mail server in Verso's sign-in settings.",
    "caller": "This Verso has asked for a lot of emails today. Try again tomorrow, or set up your own mail server in Verso's sign-in settings.",
    "address": "This address has had enough Verso emails for today. Try again tomorrow, or use a backup code.",
    "gap": "An email just went to this address. Wait a little before asking for another.",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "verso-mailer"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    timeout = 15
    config = None       # set by serve()
    limits = None

    def log_message(self, *args):     # no addresses or paths in the log
        pass

    def answer(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def caller(self):
        ip = self.client_address[0]
        if self.config["trust_proxy"]:
            ip = (self.headers.get("X-Forwarded-For") or "").split(",")[-1].strip() or ip
        return caller_key(ip)

    def do_GET(self):
        if self.path == "/health":
            return self.answer(200, {"ok": True, "version": VERSION})
        if self.path == "/":
            return self.answer(200, {"service": "Verso mail service", "about": "https://versoeditor.co.za"})
        self.answer(404, {"error": "not found"})

    def do_POST(self):
        self.close_connection = True      # one request per connection: an unread body can't become the next request
        if self.path != "/send":
            return self.answer(404, {"error": "not found"})
        # application/json only: a web page can't send that to another site without asking first (CORS), and we
        # never say yes, so nobody can make visitors' browsers send codes for them
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self.answer(415, {"error": "Send JSON."})
        try:
            n = int(self.headers.get("Content-Length") or "-1")
        except ValueError:
            n = -1
        if not 0 < n <= MAX_BODY:
            self.close_connection = True
            return self.answer(413, {"error": "Too big."})
        try:
            req = json.loads(self.rfile.read(n))
        except (ValueError, OSError):
            return self.answer(400, {"error": "Send JSON."})
        if not isinstance(req, dict):
            return self.answer(400, {"error": "Send JSON."})
        to, kind, code = req.get("to"), req.get("kind"), req.get("code")
        if not isinstance(to, str) or len(to) > 254 or not EMAIL_RE.match(to):
            return self.answer(400, {"error": "That is not an email address."})
        host, own = to.lower().rsplit("@", 1)[1].rstrip("."), self.config["own_domain"]
        if host == own or host.endswith("." + own):       # its own domains take no mail: it would only bounce
            return self.answer(400, {"error": "That is not an email address."})
        link = kind == "invite" and isinstance(code, str) and LINK_RE.fullmatch(code)
        if not isinstance(kind, str) or kind not in KINDS or (kind != "invite" and not code_ok(kind, code)):
            return self.answer(400, {"error": "Unknown email."})
        if kind == "invite" and not (link and link[1] in self.config["invite_hosts"]):
            return self.answer(400, {"error": "Verso's mail service does not send links for this address."})
        why = self.limits.take(to, self.caller())
        if why:
            return self.answer(429, {"error": REFUSED[why], "limit": why})
        c = self.config
        try:
            msg = compose(c["from"], to, kind, code if kind != "test" else "")
            with smtplib.SMTP(c["smtp_host"], c["smtp_port"], local_hostname="verso-mailer", timeout=15) as s:
                s.sendmail(c["envelope"], [to], msg.as_bytes())
        except (OSError, smtplib.SMTPException, ValueError) as e:
            log(f"send failed: {type(e).__name__}")
            return self.answer(502, {"error": "The mail service could not send it just now. Try again in a minute."})
        log(f"sent ({kind})")
        self.answer(200, {"ok": True})


def settings():
    frm = env_addr("MAILER_FROM", "Verso <no-reply@versoeditor.co.za>", display=True)
    domain = re.sub(r".*@", "", frm).rstrip(">").lower()
    return {
        "host": os.environ.get("MAILER_HOST", "0.0.0.0"),
        "port": env_int("MAILER_PORT", 8495),
        "smtp_host": os.environ.get("MAILER_SMTP_HOST", "postfix"),
        "smtp_port": env_int("MAILER_SMTP_PORT", 25),
        "from": frm,
        "envelope": env_addr("MAILER_ENVELOPE", "bounces@mail.versoeditor.co.za"),
        "own_domain": domain,
        "invite_hosts": env_hosts("MAILER_INVITE_HOSTS"),
        "trust_proxy": os.environ.get("MAILER_TRUST_PROXY", "0") == "1",
    }


def serve(config, limits):
    Handler.config, Handler.limits = config, limits
    httpd = ThreadingHTTPServer((config["host"], config["port"]), Handler)
    httpd.daemon_threads = True
    return httpd


def main():
    config = settings()
    limits = Limits(env_int("MAILER_PER_ADDRESS_DAY", 10), env_int("MAILER_ADDRESS_GAP", 20),
                    env_int("MAILER_PER_CALLER_DAY", 30), env_int("MAILER_DAY_TOTAL", 1000))
    httpd = serve(config, limits)
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=httpd.shutdown).start())
    log(f"Verso mail service {VERSION} on {config['host']}:{config['port']}, mail via "
        f"{config['smtp_host']}:{config['smtp_port']}")
    httpd.serve_forever()


if __name__ == "__main__":
    main()
