"""More than one person in the Verso web app (part of signing in; see auth.py for signing in itself).

The account made at set-up is the owner. Everyone else is a member or an admin. Members manage only their own
pages and sign-in; admins also add people and groups, set what they may do, pick the add-ons and the lockout rules.
Only the owner changes, pauses or removes an admin, picks the mail server (it carries everyone's reset codes) and
removes Sign in. Everyone but the owner gets their own library and their own sign-in (password, second steps, sessions) in DATA/users/<id>/:
the same auth.json as the owner's, next to their own docs/, media/, history/ and trash/.

DATA/users.json (mode 600; written only here, the core reads it to know who may do what):
  {"owner": name, "users": {id: {name, email, role, perms, groups, disabled, created, invite}}, "groups": {id: {name, perms}}}
A person may do what their own ticks and those of their groups allow together. New people get a one-time link
(7 days) by email and pick their own password with it, so nobody else knows it. If the email can't be sent, the
one who added them gets the link to pass on. For someone who already has pages, only the owner ever sees such a link:
an admin can have it emailed, but not open somebody's account with it.

Nobody can use the sign-in page to find out who has an account: a name that does not exist gets a stand-in
account (GhostAuth) that waits, locks and answers exactly like a real one, with a password nobody has.
"""
import json
import os
import re
import secrets
import shutil
import smtplib
import threading
import time
from collections import OrderedDict

import auth

OWNER = "owner"
ROLES = ("member", "admin")
ONLY_HERE = ("You opened Verso with an address that only works on this computer, so a link made here would not open for them. "
             "Open Verso at the address the others use and send it from there.")
PERMS = ("write", "upload", "share_users", "share_links")
UID_RE = re.compile(r"^u[0-9a-f]{12}$")
GID_RE = re.compile(r"^g[0-9a-f]{12}$")
INVITE_TTL = 7 * 86400
MAX_USERS = 200
MAX_GROUPS = 100
MAX_GHOSTS = 2000


class MemberAuth(auth.Auth):
    """One person's sign-in. The lockout rules and the mail server are the owner's (never copied into the
    person's own file), and the name is the one in users.json."""

    def __init__(self, people, uid):
        super().__init__(people.home(uid))
        self.people, self.uid, self.prefix = people, uid, uid + "."

    def load(self):
        u = self.people.user(self.uid)
        a = super().load() if u and not u["disabled"] else None
        if a is None:
            return None
        a["user"] = u["name"]
        self.people.lend(a)
        return a

    def save(self, a):
        mine = {**a, "email": {**a["email"], "smtp": None}}
        mine.pop("lockout", None)
        super().save(mine)
        a["gen"] = mine["gen"]


class PausedAuth(MemberAuth):
    """The sign-in page's view of a paused person: their password is checked, so they (and only someone who knows
    it) can be told they are paused. It never signs anyone in (auth.py a_login), and like a
    stand-in (ghost) it gets no password reset. Tries count here for every way in, or the difference would show."""
    paused = ghost = True

    def load(self):
        u, a = self.people.user(self.uid), auth.Auth.load(self)
        if not u or not u["disabled"] or a is None:
            return None
        a["user"] = u["name"]
        self.people.lend(a)
        return a


class GhostAuth(auth.Auth):
    """A stand-in for a name without an account (see above). Lives in memory only."""
    ghost = True

    def __init__(self, people, name):
        super().__init__(people.data)
        self.people, self.lock = people, threading.RLock()
        self.account = auth.blank_account(name, None, "")
        self.account["pw"] = people.nobody()

    def load(self):
        self.people.lend(self.account)
        return self.account

    def save(self, a):
        pass


class People:
    def __init__(self, owner):
        self.owner = owner                    # the owner's Auth; its data folder is the library's
        self.lock = threading.RLock()
        self.auths, self.paused, self.ghosts, self._nobody = {}, {}, OrderedDict(), None

    @property
    def data(self):
        return self.owner.data

    @property
    def path(self):
        return self.data / "users.json"

    def home(self, uid):
        return self.data / "users" / uid

    # ------------------------------------------------------------ users.json
    def load(self):
        """The list, or None when the file is there but can't be read (then nobody but the owner gets in,
        and nothing is written over it)."""
        try:
            x = json.loads(self.path.read_text("utf-8"))
        except FileNotFoundError:
            return {"owner": "", "users": {}, "groups": {}}
        except (OSError, ValueError):
            return None
        return x if isinstance(x, dict) and isinstance(x.get("users"), dict) and isinstance(x.get("groups"), dict) else None

    def save(self, x):
        x["owner"] = (self.owner.load() or {}).get("user") or x.get("owner") or ""
        tmp = self.path.with_name("users.json.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(x, f, indent=1)
        os.replace(tmp, self.path)

    def user(self, uid):
        x = self.load()
        return x["users"].get(uid) if x and UID_RE.match(uid or "") else None

    def is_admin(self, uid):
        """May this person manage the app? The owner, and those the owner or an admin made admin."""
        if uid == OWNER:
            return True
        u = self.user(uid)
        return bool(u) and not u["disabled"] and u.get("role") == "admin"

    def joined(self, uid):
        return (self.home(uid) / "auth.json").exists()

    def confirmed(self, uid):
        """The address this person proved is theirs, or ""."""
        a = auth.Auth(self.home(uid)).load() if self.joined(uid) else None
        return auth.recovery_address(a) if a else ""

    def email_of(self, uid, u):
        """Where their links go: the address they confirmed themselves, else the one they were added with."""
        return self.confirmed(uid) or u.get("email") or ""

    def outdated(self, uid, u, inv):
        """A link made before the person chose another password or address (auth.py links_end), or sent to an address
        that is not theirs any more: whoever reads that old mailbox must not get in with it."""
        a = auth.Auth(self.home(uid)).load() if self.joined(uid) else None
        return bool(a) and inv["t"] <= a.get("links_end", 0) or inv.get("mailed", self.email_of(uid, u)) != self.email_of(uid, u)

    def any(self):
        x = self.load()
        return x is None or bool(x["users"])  # an unreadable list counts as "there are people"

    @staticmethod
    def perms(x, u):
        if u.get("role") == "admin":
            return list(PERMS)
        got = set(u["perms"])
        for g in u["groups"]:
            got |= set(x["groups"].get(g, {}).get("perms", []))
        return [p for p in PERMS if p in got]

    def lend(self, a):
        """What everyone takes from the owner: the lockout rules and the mail server."""
        o = self.owner.load() or {}
        a["lockout"] = auth.lockout_of(o)
        a["email"]["smtp"] = (o.get("email") or {}).get("smtp")

    # ------------------------------------------------- whose sign-in is this?
    def auth_of(self, uid):
        u = self.user(uid)
        if not u or u["disabled"]:
            return None
        with self.lock:
            A = self.auths.get(uid)
            if A is None or A.data != self.home(uid):
                A = self.auths[uid] = MemberAuth(self, uid)
            return A

    def by_token(self, token):
        """The Auth a session cookie or sign-in ticket belongs to: "<user id>.<secret>", the owner's has no dot."""
        uid, dot, _ = token.partition(".") if isinstance(token, str) else ("", "", "")
        return self.auth_of(uid) if dot else self.owner

    def by_name(self, name):
        name = name.strip() if isinstance(name, str) else ""
        key, o = name.casefold(), self.owner.load()
        if not self.any() or (o and o["user"].casefold() == key):
            return self.owner
        for uid, u in (self.load() or {"users": {}})["users"].items():
            if u["name"].casefold() == key:
                A = self.auth_of(uid)
                if A and A.has_account():
                    return A
                if u["disabled"] and self.joined(uid):
                    with self.lock:
                        A = self.paused.get(uid)
                        if A is None or A.data != self.home(uid):
                            A = self.paused[uid] = PausedAuth(self, uid)
                    if A.has_account():
                        return A
        with self.lock:
            g = self.ghosts.pop(key[:64], None) or GhostAuth(self, name[:64])
            self.ghosts[key[:64]] = g
            while len(self.ghosts) > MAX_GHOSTS:
                self.ghosts.popitem(last=False)
            return g

    def nobody(self):
        with self.lock:
            self._nobody = self._nobody or auth.hash_password(secrets.token_urlsafe(32))
            return self._nobody

    def name_taken(self, x, name, but=None):
        o = self.owner.load()
        return bool(o and o["user"].casefold() == name.casefold()) or \
            any(u["name"].casefold() == name.casefold() for i, u in x["users"].items() if i != but)


# ---------------------------------------------------------------------- routes
def ticks(v, allowed):
    """A list of ticked choices, each once, all allowed; None if it is anything else."""
    if not isinstance(v, list) or not all(isinstance(p, str) and p in allowed for p in v):
        return None
    return [p for p in allowed if p in v]


class PeopleRoutes:
    """GET/POST /api/people, mixed into server.Handler (after auth.AuthRoutes)."""
    PEOPLE = None

    def people_get(self):
        """Who am I and what may I do; the names to share pages with, for those who may; everything for the owner."""
        if not self.sess:
            return self.reply({"me": None})
        P = self.PEOPLE
        x = P.load()
        if x is None:
            return self.error(500, "The list of people (users.json) can't be read.")
        o = P.owner.load() or {}
        if x["users"] and x.get("owner") != o.get("user"):      # the core shows this name on shared pages
            with P.lock:
                x = P.load() or x
                P.save(x)
        me = x["users"].get(self.uid)
        perms = list(PERMS) if self.uid == OWNER else P.perms(x, me)
        out = {"me": {"id": self.uid, "owner": self.uid == OWNER, "admin": P.is_admin(self.uid), "name": o.get("user") if self.uid == OWNER else me["name"], "perms": perms}}
        if "share_users" in perms:
            people = [{"id": i, "name": u["name"]} for i, u in x["users"].items() if i != self.uid and not u["disabled"]]
            if self.uid != OWNER:
                people.insert(0, {"id": OWNER, "name": o.get("user", "")})
            out["people"] = people
            out["groups"] = [{"id": i, "name": g["name"]} for i, g in x["groups"].items()]
        if out["me"]["admin"]:
            out["admin"] = self.people_admin(x)
        self.reply(out)

    def people_admin(self, x):
        P, now, users = self.PEOPLE, time.time(), []
        for i, u in x["users"].items():
            inv = u.get("invite")
            users.append({"id": i, "name": u["name"], "email": P.email_of(i, u), "confirmed": bool(P.confirmed(i)),
                          "role": u.get("role", "member"), "perms": u["perms"], "groups": u["groups"], "disabled": u["disabled"],
                          "allowed": P.perms(x, u), "joined": P.joined(i),
                          "invited": bool(inv and now - inv["t"] < INVITE_TTL)})
        return {"users": users, "groups": [{"id": i, **g} for i, g in x["groups"].items()], "perms": PERMS}

    def people_post(self):
        """The owner and admins manage people and groups: {action, ...}. Answers with the new list."""
        req = self.json_body(20_000)
        if req is None:
            return
        if not self.sess:
            return self.error(400, "Set up sign-in first: Extensions > Sign in.")
        if not self.PEOPLE.is_admin(self.uid):
            return self.error(403, "Only the owner and the admins of this Verso can do that.")
        do = {"add-user": self.p_add_user, "user": self.p_user, "invite": self.p_invite, "remove-user": self.p_remove_user,
              "add-group": self.p_add_group, "group": self.p_group, "remove-group": self.p_remove_group}.get(req.get("action"))
        if not do:
            return self.error(400, "unknown action")
        P = self.PEOPLE
        with P.lock:
            x = P.load()
            if x is None:
                return self.error(500, "The list of people (users.json) can't be read.")
            extra = do(x, req)
            if extra is None:                 # it answered (an error)
                return
            P.save(x)
        link = extra.pop("link", None)
        if link:                              # sent after the lock is let go: a mail server can take its time
            why = self.mail_link(link["to"], link["token"])
            if why:
                self.not_mailed(extra["id"], link)
                if not link["show"]:
                    return self.error(502, f"{why} No new link was sent. One sent earlier still works until its 7 days are over.")
                extra.update(invite=link["token"], mail_error=why)
            else:
                extra["sent"] = link["to"]
        self.reply({"ok": True, **extra, "admin": self.people_admin(P.load() or x)})

    def mail_link(self, to, token):
        """Email a one-time link. None when it went out, else why not."""
        smtp = ((self.PEOPLE.owner.load() or {}).get("email") or {}).get("smtp")
        if smtp is None and not auth.MAILER:
            return "This Verso can't send email: no mail server is set up."
        try:
            auth.send_mail(smtp, to, "invite", f"{self.site()[0]}/#invite={token}")
        except auth.MailRefused as e:
            auth.log(f"link to {auth.mask_email(to)} refused by Verso's mail service")
            return str(e)
        except (OSError, smtplib.SMTPException, ValueError) as e:
            auth.log(f"link to {auth.mask_email(to)} failed: {type(e).__name__}: {e}")
            return auth.MAIL_FAILED
        auth.log(f"link sent to {auth.mask_email(to)}")
        return None

    def not_mailed(self, uid, link):
        """The link never reached its address: using it proves nothing about that address (a_invite). When the
        link may not be shown either, it ends, and the one before it (perhaps in their mailbox) counts again."""
        P = self.PEOPLE
        with P.lock:
            x = P.load()
            inv = x["users"].get(uid, {}).get("invite") if x else None
            if inv and inv["h"] == auth.sha(link["token"].partition(".")[2]):
                inv.pop("mailed", None)
                if not link["show"]:
                    x["users"][uid]["invite"] = link["before"]
                P.save(x)

    def p_name(self, req, taken):
        name = str(req.get("name") or "").strip()
        if not auth.USER_RE.match(name):
            return self.error(400, "Name: 1 to 64 letters, digits, spaces or . @ + - _")
        if taken(name):
            return self.error(409, f"The name {name} is already used.")
        return name

    def p_fields(self, x, req, u):
        """Put the request's ticks (what they may do, groups) into u. False after answering an error."""
        for k, allowed in (("perms", PERMS), ("groups", tuple(x["groups"]))):
            if k in req:
                v = ticks(req[k], allowed)
                if v is None:
                    self.error(400, f"bad {k}")
                    return False
                u[k] = v
        return True

    @staticmethod
    def new_invite(uid, u, fresh=False):
        secret = secrets.token_urlsafe(32)
        u["invite"] = {"h": auth.sha(secret), "t": time.time(), "fresh": fresh}
        return f"{uid}.{secret}"

    def p_email(self, req):
        email = str(req.get("email") or "").strip()
        return email if auth.EMAIL_RE.match(email) else self.error(400, "Give their email address, e.g. sam@example.com.")

    def p_role(self, req, u):
        """Set member or admin. An admin can do a lot, so making one asks the password. False after an error."""
        role = req.get("role", u["role"])
        if role not in ROLES:
            self.error(400, "bad role")
            return False
        if role == "admin" and u["role"] != "admin" and not self.password_ok(self.AUTH.load(), req):
            return False
        u["role"] = role
        return True

    def p_link(self, uid, u, req, fresh=False, show=True):
        """A new one-time link: by email, or with {copy: true} in the answer."""
        here = req.get("copy") is not True and auth.LOCAL_RE.match(self.site()[0])
        if here and not show:
            return self.error(400, ONLY_HERE)
        before = u.get("invite")
        token = self.new_invite(uid, u, fresh)
        if req.get("copy") is True:
            return {"id": uid, "invite": token}
        if here:                              # the email would carry an address that only opens on this computer
            return {"id": uid, "invite": token, "mail_error": ONLY_HERE}
        to = self.PEOPLE.email_of(uid, u)
        u["invite"]["mailed"] = to
        return {"id": uid, "link": {"to": to, "token": token, "show": show, "before": before}}

    def p_add_user(self, x, req):
        if len(x["users"]) >= MAX_USERS:
            return self.error(400, f"{MAX_USERS} people is the most.")
        name = self.p_name(req, lambda n: self.PEOPLE.name_taken(x, n))
        if not name:
            return None
        email = self.p_email(req)
        if not email:
            return None
        uid = "u" + secrets.token_hex(6)
        u = {"name": name, "email": email, "role": "member", "perms": [], "groups": [], "disabled": False, "created": int(time.time()), "invite": None}
        if not self.p_fields(x, req, u) or not self.p_role(req, u):
            return None
        x["users"][uid] = u
        auth.log(f"person added ({u['role']})")
        return self.p_link(uid, u, req)

    def p_find(self, x, req):
        u = x["users"].get(req.get("id")) if isinstance(req.get("id"), str) else None
        if u and u.get("role") == "admin" and self.uid != OWNER:
            return self.error(403, "Only the owner of this Verso can change an admin.")
        if u:
            u.setdefault("role", "member")         # added before there were admins
        return u or self.error(404, "No such person.")

    def p_user(self, x, req):
        u = self.p_find(x, req)
        if not u:
            return None
        if "name" in req:
            name = self.p_name(req, lambda n: self.PEOPLE.name_taken(x, n, but=req["id"]))
            if not name:
                return None
            u["name"] = name
        if "email" in req:
            email = self.p_email(req)
            if not email:
                return None
            if self.PEOPLE.confirmed(req["id"]):
                return self.error(400, f"{u['name']} confirmed an address: only they can change it, in their Sign-in settings.")
            if self.PEOPLE.joined(req["id"]) and self.uid != OWNER:
                return self.error(403, "They already have pages here: only the owner of this Verso can change where their links go.")
            if email != u.get("email"):
                u["email"], u["invite"] = email, None       # a link sent to the old address ends
        if not self.p_role(req, u):
            return None
        if "disabled" in req:
            if not isinstance(req["disabled"], bool):
                return self.error(400, "bad disabled")
            u["disabled"] = req["disabled"]
        return {} if self.p_fields(x, req, u) else None

    def p_invite(self, x, req):
        """A new one-time link. For someone who already has a password it is a way into their account, so it
        asks the password; `fresh` also turns their second steps off (lost phone). Only the owner may see that link."""
        u = self.p_find(x, req)
        if not u:
            return None
        if u["disabled"]:
            return self.error(400, f"{u['name']} is paused, so a link would not work. Let them in again first.")
        joined, show = self.PEOPLE.joined(req["id"]), True
        if joined and self.uid != OWNER:
            show = False
            # an address somebody else typed is not enough: the link would open an account with pages in it
            if req.get("copy") is True or not self.PEOPLE.confirmed(req["id"]):
                return self.error(403, "They already have pages here: an admin can only email a link to an address they confirmed themselves. "
                                       "The owner of this Verso can make one.")
        if req.get("copy") is not True and not self.PEOPLE.email_of(req["id"], u):
            return self.error(400, f"Fill in an email address for {u['name']} first.")
        if joined and not self.password_ok(self.AUTH.load(), req):
            return None
        auth.log("new link made for a person")
        return self.p_link(req["id"], u, req, req.get("fresh") is True, show)

    def p_remove_user(self, x, req):
        """Their sign-in goes; their pages are moved to DATA/removed-users/, never deleted."""
        u = self.p_find(x, req)
        if not u or not self.password_ok(self.AUTH.load(), req):
            return None
        P, uid = self.PEOPLE, req["id"]
        home, kept = P.home(uid), ""
        if home.is_dir():
            kept = f"{re.sub(r'[^A-Za-z0-9_-]+', '_', u['name'])[:40]}-{uid}"
            (P.data / "removed-users").mkdir(exist_ok=True)
            shutil.move(home, P.data / "removed-users" / kept)
            for f in ("auth.json", "auth.json.lock"):
                (P.data / "removed-users" / kept / f).unlink(missing_ok=True)
        del x["users"][uid]
        P.auths.pop(uid, None)
        P.paused.pop(uid, None)
        auth.log("person removed")
        return {"kept": f"removed-users/{kept}" if kept else ""}

    def p_add_group(self, x, req):
        if len(x["groups"]) >= MAX_GROUPS:
            return self.error(400, f"{MAX_GROUPS} groups is the most.")
        name = self.p_name(req, lambda n: any(g["name"].casefold() == n.casefold() for g in x["groups"].values()))
        g = {"name": name, "perms": []}
        if not name or not self.p_fields({"groups": {}}, {"perms": req.get("perms", [])}, g):
            return None
        gid = "g" + secrets.token_hex(6)
        x["groups"][gid] = g
        return {"id": gid}

    def p_group(self, x, req):
        gid = req.get("id")
        g = x["groups"].get(gid) if isinstance(gid, str) else None
        if not g:
            return self.error(404, "No such group.")
        if "name" in req:
            name = self.p_name(req, lambda n: any(o["name"].casefold() == n.casefold() for i, o in x["groups"].items() if i != gid))
            if not name:
                return None
            g["name"] = name
        if "perms" in req and not self.p_fields(x, {"perms": req["perms"]}, g):
            return None
        return {}

    def p_remove_group(self, x, req):
        if not isinstance(req.get("id"), str) or not x["groups"].pop(req["id"], None):
            return self.error(404, "No such group.")
        for u in x["users"].values():
            u["groups"] = [g for g in u["groups"] if g != req["id"]]
        return {}

    # ------------------------------------------------- the one-time link (public)
    def invited(self, x, req):
        """(user id, person) for a link that still works, or (None, None) after answering."""
        uid, _, secret = str(req.get("token") or "")[:200].partition(".")
        u = (x or {"users": {}})["users"].get(uid)
        inv = u.get("invite") if u and not u["disabled"] else None
        if not inv or not self.PEOPLE.owner.has_account() or \
                time.time() - inv["t"] > INVITE_TTL or not secrets.compare_digest(auth.sha(secret), inv["h"]) or self.PEOPLE.outdated(uid, u, inv):
            self.error(400, "This link does not work (any more). Ask the person who sent it for a new one.")
            return None, None
        return uid, u

    def a_invite_info(self, req):
        uid, u = self.invited(self.PEOPLE.load(), req)
        if uid:
            self.reply({"name": u["name"], "ask": not self.PEOPLE.confirmed(uid)})

    def a_invite(self, req):
        """{token, password, email}: the person picks their password and is signed in. They type their own email address
        (unless they confirmed one before): only when the link was emailed to that same address is it proven. Showing
        them the address someone else filled in is not enough: that could be the mailbox of who added them. With a second step on
        (a new link for someone who forgot the password) they sign in the normal way after it."""
        P, pw = self.PEOPLE, req.get("password")
        with P.lock:
            x = P.load()
            uid, u = self.invited(x, req)
            if not uid:
                return
            if not isinstance(pw, str) or not auth.MIN_PASSWORD <= len(pw) <= 1024:
                return self.error(400, f"The password needs at least {auth.MIN_PASSWORD} characters.")
            known, mail, more = P.confirmed(uid), "", {}
            if not known:
                mail = str(req.get("email") or "").strip()
                if not auth.EMAIL_RE.match(mail):
                    return self.error(400, "Type your email address, e.g. sam@example.com.")
            P.home(uid).mkdir(parents=True, exist_ok=True)
            A = self.AUTH = P.auth_of(uid)
            with A.lock:
                a = A.load()
                if a and not u["invite"]["fresh"]:
                    a["pw"] = auth.hash_password(pw)
                else:
                    reset = bool(a) and a["email"].get("reset") is True
                    a = auth.blank_account(u["name"], pw, known)
                    if known:                 # a lost second step does not make a confirmed address unknown
                        a["recovery_ok"], a["email"]["reset"] = True, reset
                    P.lend(a)
                if mail:
                    ok = (u["invite"].get("mailed") or "").casefold() == mail.casefold()
                    a["recovery"], a["recovery_ok"], a["email"]["reset"] = (u["invite"]["mailed"] if ok else mail), ok, ok
                    u["email"] = a["recovery"]
                    more = {} if ok else {"confirm": True}
                A.end_sessions(a)
                A.tickets.clear()
                A.forgot = None
                u["invite"] = None
                P.save(x)
                if auth.methods_on(a):
                    A.save(a)
                    A.succeeded()
                    return self.reply({"ok": True, "signin": True, **more})
                self.signed_in(a, "one-time link", more)
