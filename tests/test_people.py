"""More than one person in the web app: people.py (accounts, permissions, one-time links) and core/people.js
(each person's own library, pages shared between people). A real server and core on temp folders."""
import email
import json
import re
import sys
import time
import unittest
import unittest.mock
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_auth  # noqa: E402
from test_auth import PW, auth, server  # noqa: E402

PW2 = "purple ladder window"
PNG = b"\x89PNG\r\n\x1a\nnot really"


class PeopleTest(unittest.TestCase):
    setUpClass = classmethod(test_auth.AuthTest.setUpClass.__func__)
    tearDownClass = classmethod(test_auth.AuthTest.tearDownClass.__func__)
    req, post, token = test_auth.AuthTest.req, test_auth.AuthTest.post, test_auth.AuthTest.token
    setup_account, login = test_auth.AuthTest.setup_account, test_auth.AuthTest.login

    HOST = {"Host": "notes.example.com", "X-Forwarded-Proto": "https"}      # emailed links need an address others can open

    def setUp(self):
        p = unittest.mock.patch.object(server, "ALLOWED_HOSTS", server.ALLOWED_HOSTS | {"notes.example.com"})
        p.start()
        self.addCleanup(p.stop)
        self.wipe()
        self.owner = self.setup_account()

    def tearDown(self):
        self.wipe()

    def wipe(self):
        server.AUTH.reset()
        for f in ("users.json", "shared.json", "shares.json"):
            (server.DATA / f).unlink(missing_ok=True)
        for f in (server.DATA / "docs").glob("*.verso"):
            f.unlink()
        server.PEOPLE.ghosts.clear()

    # ------------------------------------------------------------ helpers
    def people(self, action, cookie=None, headers=None, **kw):
        return self.post("/api/people", {"action": action, **kw}, cookie or self.owner, headers=headers or self.HOST)[:2]

    def use(self, token, pw=PW2, **kw):
        """Open a one-time link: (status, answer)."""
        return self.post("/api/auth/invite", {"token": token, "password": pw, **kw})[:2]

    def info(self, token):
        return self.post("/api/auth/invite-info", {"token": token})[:2]

    def add(self, name, perms=("write", "upload", "share_users"), groups=(), **kw):
        """(user id, session cookie) of a new person who used their link."""
        st, d = self.people("add-user", name=name, email=f"{name.lower()}@example.com", copy=True, perms=list(perms), groups=list(groups), **kw)
        self.assertEqual(st, 200, d)
        st, r, res = self.post("/api/auth/invite", {"token": d["invite"], "password": PW2, "email": f"{name.lower()}@example.com"})
        self.assertEqual((st, r), (200, {"ok": True, "confirm": True}))
        return d["id"], self.token(res)

    def put(self, name, text, cookie, **h):
        return self.req("PUT", "/api/docs/" + quote(name, safe=""), text.encode(), cookie=cookie, headers=h)[0]

    def get(self, name, cookie):
        return self.req("GET", "/api/docs/" + quote(name, safe=""), cookie=cookie)[:2]

    def share(self, name, cookie, users=None, groups=None):
        return self.post("/api/shared", {"action": "set", "name": name, "users": users or {}, "groups": groups or {}}, cookie)[:2]

    def with_me(self, cookie):
        return [(s["id"], s["can"]) for s in self.req("GET", "/api/shared", cookie=cookie)[1]["withMe"]]

    # -------------------------------------------------------------- tests
    def test_everyone_has_their_own_library(self):
        self.put("Plan", "the owner's", self.owner)
        ann, a = self.add("Ann")
        self.assertEqual(self.req("GET", "/api/docs", cookie=a)[1], [])
        self.assertEqual(self.get("Plan", a)[0], 404)
        self.assertEqual(self.put("Plan", "Ann's", a), 200)
        self.assertEqual(self.get("Plan", self.owner)[1], b"the owner's")
        self.assertEqual(self.get("Plan", a)[1], b"Ann's")
        self.assertEqual((server.DATA / "users" / ann / "docs" / "Plan.verso").read_text(), "Ann's")
        self.assertIn(f'content="{ann}"'.encode(), self.req("GET", "/", cookie=a)[1])
        # not even the owner reads them through Verso; signed out, nobody does
        self.assertEqual(self.get(f"@{ann}/Plan", self.owner)[0], 404)
        self.assertEqual(self.get(f"@{ann}/Plan", None)[0], 401)
        self.assertEqual(self.req("GET", "/", cookie=ann + ".nonsense")[1].count(b"signin-card"), 1)

    def test_only_the_owner_manages(self):
        ann, a = self.add("Ann")
        for action, kw in (("add-user", {"name": "Eve"}), ("user", {"id": ann, "perms": ["share_links"]}), ("remove-user", {"id": ann, "password": PW2})):
            self.assertEqual(self.people(action, a, **kw)[0], 403, action)
        self.assertEqual(self.post("/api/people", {"action": "add-user", "name": "Eve"})[0], 401)
        for body in ({"action": "install", "id": "ai"}, {"action": "remove", "id": "ai"}):
            self.assertEqual(self.post("/api/extensions", body, a)[0], 403)
        for path, body in (("lockout", {"tries": 3}), ("email", {"action": "smtp", "smtp": {"host": "192.0.2.1"}})):
            self.assertEqual(self.post("/api/auth/" + path, body, a)[0], 403, path)
        self.assertIn(self.req("GET", "/api/sync", cookie=a)[0], (403, 404))
        self.assertNotIn("admin", self.req("GET", "/api/people", cookie=a)[1])
        state = self.req("GET", "/api/auth/state", cookie=a)[1]
        self.assertEqual((state["user"], state["owner"], "lockout" in state), ("Ann", False, False))

    def test_permissions_from_the_person_and_their_groups(self):
        gid = self.people("add-group", name="Editors", perms=["write"])[1]["id"]
        bob, b = self.add("Bob", perms=[])
        self.assertEqual(self.put("Mine", "x", b), 403)
        self.assertEqual(self.post("/api/groups", {"action": "create", "name": "F"}, b)[0], 403)
        self.assertEqual(self.post("/api/replace", {"find": "x", "dry": True}, b)[0], 200)
        self.assertEqual(self.post("/api/replace", {"find": "x", "replace": "y"}, b)[0], 403)
        self.assertEqual(self.people("user", id=bob, groups=[gid])[0], 200)
        self.assertEqual(self.put("Mine", "x", b), 200)
        self.assertEqual(self.req("POST", "/api/media", PNG, cookie=b, headers={"X-Filename": "a.png"})[0], 403)
        self.assertEqual(self.post("/api/shares", {"action": "create", "name": "Mine"}, b)[0], 403)
        self.assertEqual(self.share("Mine", b, {"owner": "read"})[0], 403)
        self.assertEqual(self.people("group", id=gid, perms=["write", "upload", "share_links", "share_users"])[0], 200)
        self.assertEqual(self.req("POST", "/api/media", PNG, cookie=b, headers={"X-Filename": "a.png"})[0], 200)
        st, link, _ = self.post("/api/shares", {"action": "create", "name": "Mine"}, b)
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", "/s/" + link["token"])[0], 200)
        self.assertEqual(self.share("Mine", b, {"owner": "read"})[0], 200)
        # taking the group away takes all of it away, the public link and the share included
        self.assertEqual(self.people("remove-group", id=gid)[0], 200)
        self.assertEqual(self.put("Mine", "y", b), 403)
        self.assertEqual(self.req("GET", "/s/" + link["token"])[0], 404)
        self.assertEqual(self.with_me(self.owner), [])
        self.assertEqual(self.people("user", id=bob, perms=["root"])[0], 400)

    def test_sharing_pages(self):
        ann, a = self.add("Ann")
        bob, b = self.add("Bob")
        _, c = self.add("Cy")
        self.put("Trip", "title: Trip", a)
        self.put("Diary", "secret", a)
        self.assertEqual(self.share("Trip", a, {bob: "read", "owner": "edit"})[0], 200)
        page = f"@{ann}/Trip"
        self.assertEqual((self.with_me(b), self.with_me(self.owner), self.with_me(c)), ([(page, "read")], [(page, "edit")], []))
        self.assertEqual(self.get(page, b)[1], b"title: Trip")
        self.assertEqual(self.put(page, "x", b), 403)
        self.assertEqual(self.get(page, c)[0], 404)
        self.assertEqual(self.get(f"@{ann}/Diary", b)[0], 404)
        self.assertEqual(self.put(page, "changed", self.owner), 200)
        self.assertEqual(self.get("Trip", a)[1], b"changed")
        self.assertEqual(self.put(page, "again", self.owner, **{"X-Base-Version": "1"}), 409)
        self.assertEqual(self.put(page, "locked: verso 1\ndata: x\n", self.owner), 400)
        self.assertEqual(self.put(f"@{ann}/New", "x", self.owner), 404)
        self.assertEqual(self.req("DELETE", "/api/docs/" + quote(page, safe=""), cookie=self.owner)[0], 403)
        # an editor who may not write at all only reads
        self.assertEqual(self.share("Trip", a, {bob: "edit"})[0], 200)
        self.people("user", id=bob, perms=[])
        self.assertEqual((self.with_me(b), self.put(page, "x", b)), ([(page, "read")], 403))
        # renamed: still shared; deleted and made again: not
        self.post("/api/rename", {"from": "Trip", "to": "Journey"}, a)
        self.assertEqual(self.with_me(b), [(f"@{ann}/Journey", "read")])
        self.req("DELETE", "/api/docs/Journey", cookie=a)
        self.put("Journey", "new", a)
        self.assertEqual(self.with_me(b), [])
        self.assertEqual(self.share("Journey", a, {"u000000000000": "read"})[0], 400)
        self.assertEqual(self.share("Journey", a, {bob: "own"})[0], 400)

    def test_sharing_with_a_group(self):
        gid = self.people("add-group", name="Family")[1]["id"]
        bob, b = self.add("Bob", groups=[gid])
        _, c = self.add("Cy")
        self.put("List", "milk", self.owner)
        self.assertEqual(self.share("List", self.owner, groups={gid: "edit"})[0], 200)
        self.assertEqual((self.with_me(b), self.with_me(c)), ([("@owner/List", "edit")], []))
        self.assertEqual(self.put("@owner/List", "milk, eggs", b), 200)
        self.people("user", id=bob, groups=[])
        self.assertEqual(self.get("@owner/List", b)[0], 404)

    def test_pictures_of_a_shared_page(self):
        bob, b = self.add("Bob")
        up = lambda name, cookie, **h: self.req("POST", "/api/media", PNG, cookie=cookie, headers={"X-Filename": name, **h})
        for n in ("shown.png", "private.png"):
            self.assertEqual(up(n, self.owner)[0], 200)
        self.put("Pics", "image: shown.png\n", self.owner)
        link = self.post("/api/shares", {"action": "create", "name": "Pics"}, self.owner)[1]["token"]
        self.share("Pics", self.owner, {bob: "edit"})
        pic = lambda n: self.req("GET", f"/shared-media/owner/Pics/{n}", cookie=b)[0]
        self.assertEqual((pic("shown.png"), pic("private.png")), (200, 404))
        # naming another picture of the owner in the text does not show it, in the page or by its public link
        self.assertEqual(self.put("@owner/Pics", "image: shown.png\n\nimage: private.png\n", b), 200)
        self.assertEqual((pic("shown.png"), pic("private.png")), (200, 404))
        self.assertEqual([self.req("GET", f"/s/{link}/media/{n}")[0] for n in ("shown.png", "private.png")], [200, 404])
        # and neither does sharing the page anew
        self.share("Pics", self.owner)
        self.share("Pics", self.owner, {bob: "edit"})
        self.assertEqual(pic("private.png"), 404)
        # a picture the editor adds goes to the owner's library, and shows
        st, d, _ = up("bobs.png", b, **{"X-Shared-Page": quote("@owner/Pics", safe="")})
        self.assertEqual(st, 200)
        self.assertEqual(pic(d["name"]), 200, "shown while the page is not saved yet")
        self.assertEqual(self.put("@owner/Pics", f"image: {d['name']}\n", b), 200)
        self.assertEqual(pic(d["name"]), 200)
        self.assertTrue((server.DATA / "media" / d["name"]).exists())
        # undo brings back a picture the page showed before; one the owner puts in counts
        self.put("@owner/Pics", "image: shown.png\n", b)
        self.assertEqual(pic("shown.png"), 200)
        self.put("Pics", "nothing", self.owner)
        self.put("Pics", "image: private.png\n", self.owner)
        self.assertEqual(pic("private.png"), 200)

    # regression (review 2026-12-22): ways round the picture rule, and what must not trip it
    def test_pictures_cannot_be_reached_by_a_typed_address_or_a_reused_name(self):
        bob, b = self.add("Bob")
        up = lambda name, cookie, **h: self.req("POST", "/api/media", PNG, cookie=cookie, headers={"X-Filename": name, **h})[1]["name"]
        pic = lambda n: self.req("GET", f"/shared-media/owner/Pics/{n}", cookie=b)[0]
        secret, shown = up("hidden.png", self.owner), up("bar.png", self.owner)
        self.put("Pics", "hello", self.owner)
        link = self.post("/api/shares", {"action": "create", "name": "Pics"}, self.owner)[1]["token"]
        self.share("Pics", self.owner, {bob: "edit"})
        self.put("@owner/Pics", f'html:\n  <img src="/s/{link}/media/{secret}">\n', b)
        self.assertEqual(self.req("GET", f"/s/{link}/media/{secret}")[0], 404)
        # an upload removed by the owner, its name used again for something private
        mine = up("again.png", b, **{"X-Shared-Page": quote("@owner/Pics", safe="")})
        self.assertEqual(pic(mine), 200)
        (server.DATA / "media" / mine).unlink()
        self.assertEqual(up("again.png", self.owner), mine)
        self.assertEqual(pic(mine), 404)
        # a refused save blocks nothing; a picture an editor has seen stays allowed
        self.put("Pics", f"image: {shown}\n", self.owner)
        self.get("@owner/Pics", b)
        self.put("Pics", "none now", self.owner)
        self.assertEqual(self.put("@owner/Pics", f"image: {secret}\n", b, **{"X-Base-Version": "1"}), 409)
        self.put("Pics", f"image: {secret}\n\nimage: {shown}\n", self.owner)
        self.assertEqual((pic(secret), pic(shown)), (200, 200))

    def test_oversized_and_damaged(self):
        bob, b = self.add("Bob")
        self.put("P", "x", self.owner)
        self.share("P", self.owner, {bob: "edit"})
        started = __import__("time").time()
        self.assertEqual(self.put("@owner/P", "[ ] a *b* c\n" * 1_500_000, b), 413)
        self.assertLess(__import__("time").time() - started, 3)
        self.assertEqual(self.req("PUT", "/api/docs/%40owner%2FP", b"\xff\xfe", cookie=b)[0], 400)
        (server.DATA / "shared.json").write_text("{oops")
        self.assertEqual(self.put("P", "still saves", self.owner), 200)
        self.assertEqual(self.post("/api/rename", {"from": "P", "to": "Q"}, self.owner)[0], 200)
        self.assertEqual(self.share("Q", self.owner, {bob: "read"})[0], 500)
        self.assertEqual((server.DATA / "shared.json").read_text(), "{oops")

    def test_a_tab_of_someone_else_is_refused(self):
        ann, a = self.add("Ann")
        self.put("Plan", "Ann's", a)
        for method, body in (("GET", None), ("PUT", b"x")):
            st, d, _ = self.req(method, "/api/docs/Plan", body, cookie=a, headers={"X-Verso-Who": "owner"})
            self.assertEqual((st, d.get("signin")), (401, True))
        self.assertEqual(self.req("GET", "/api/docs/Plan", cookie=a, headers={"X-Verso-Who": ann})[0], 200)

    def test_one_time_link(self):
        st, d = self.people("add-user", name="Ann", email="ann@example.com", copy=True, perms=["write"])
        info = lambda t: self.post("/api/auth/invite-info", {"token": t})[:2]
        self.assertEqual(info(d["invite"]), (200, {"name": "Ann", "ask": True}))
        self.assertNotIn(d["invite"].split(".")[1], (server.DATA / "users.json").read_text())
        self.assertEqual((server.DATA / "users.json").stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.login("Ann", PW2)[0], 401)
        self.assertEqual(self.post("/api/auth/invite", {"token": d["invite"], "password": "short"})[0], 400)
        for bad in ("", "x", d["id"] + ".", d["id"] + ".wrong", "owner.x", None, 5):
            self.assertEqual(info(bad)[0], 400, bad)
        self.assertEqual(self.post("/api/auth/invite", {"token": d["invite"], "password": PW2})[0], 400, "no address given")
        self.assertEqual(self.use(d["invite"], email="ann@example.com")[0], 200)
        self.assertEqual(self.use(d["invite"], email="ann@example.com")[0], 400, "works once")
        self.assertEqual(self.login("ann", PW2)[0], 200)
        # a new link for someone with a password: the owner's password, and their second step stays
        self.assertEqual(self.people("invite", id=d["id"])[0], 403)
        A = server.PEOPLE.auth_of(d["id"])
        a = A.load()
        a["totp"] = {"on": True, "secret": "A" * 32, "last": 0}
        A.save(a)
        new = self.people("invite", id=d["id"], copy=True, password=PW)[1]["invite"]
        st, r, res = self.post("/api/auth/invite", {"token": new, "password": PW2 + "!", "email": "ann@example.com"})
        self.assertEqual((st, r["signin"], res.getheader("Set-Cookie")), (200, True, None))
        self.assertEqual(self.login("Ann", PW2 + "!")[1]["step"], "second")
        new = self.people("invite", id=d["id"], copy=True, password=PW, fresh=True)[1]["invite"]
        self.assertEqual(self.use(new, email="ann@example.com")[0], 200)
        self.assertEqual(self.login("Ann", PW2)[1], {"ok": True})
        old = self.people("invite", id=d["id"], copy=True, password=PW)[1]["invite"]
        with unittest.mock.patch("people.time.time", return_value=__import__("time").time() + 8 * 86400):
            self.assertEqual(info(old)[0], 400, "a week later")

    # ------------------------------------------------- email and roles (roadmap 2026-12-22)
    LINK = re.compile(r"(https?://\S+)/#invite=(u[0-9a-f]{12}\.[\w-]{43})")

    def own_mail(self):
        """The owner's own mail server: the test sink."""
        a = server.AUTH.load()
        a["email"]["smtp"] = {"host": "127.0.0.1", "port": self.sink.server_address[1], "security": "none", "user": "", "password": "", "from": "verso@example.com"}
        server.AUTH.save(a)
        test_auth.Sink.mails.clear()

    def mailed(self):
        m = email.message_from_string(test_auth.Sink.mails[-1])
        return m["To"], self.LINK.search(m.get_payload(decode=True).decode())

    def test_the_link_goes_to_their_email_address(self):
        self.own_mail()
        for bad in ("", "x", None, "a@example.com\r\nBcc: c@example.com"):
            self.assertEqual(self.people("add-user", name="Ann", email=bad)[0], 400, bad)
        st, d = self.people("add-user", name="Ann", email="ann@example.com", perms=["write"])
        self.assertEqual((st, d["sent"], "invite" in d), (200, "ann@example.com", False))
        to, link = self.mailed()
        self.assertEqual(to, "ann@example.com")
        # a wrong address put right: the link sent to the old one is dead
        self.assertEqual(self.people("user", id=d["id"], email="ann2@example.com")[0], 200)
        self.assertEqual(self.post("/api/auth/invite-info", {"token": link[2]})[0], 400)
        self.assertEqual(self.people("invite", id=d["id"])[1]["sent"], "ann2@example.com")
        self.assertEqual(self.post("/api/auth/invite", {"token": self.mailed()[1][2], "password": PW2, "email": "Ann2@example.com"})[1], {"ok": True})
        a = server.PEOPLE.auth_of(d["id"]).load()
        self.assertEqual((a["recovery"], a["recovery_ok"], a["email"]["reset"]), ("ann2@example.com", True, True), "the emailed link + the same address typed")
        self.assertEqual(self.people("user", id=d["id"], email="other@example.com")[0], 400, "theirs to change now")
        # a link that was handed over by hand proves nothing about the address
        bob, _ = self.add("Bob")
        self.assertFalse(server.PEOPLE.auth_of(bob).load()["recovery_ok"])

    def test_when_the_email_cannot_go_out(self):
        self.own_mail()
        with unittest.mock.patch.object(auth, "send_mail", side_effect=OSError("down")):
            st, d = self.people("add-user", name="Ann", email="ann@example.com")
        self.assertEqual((st, "sent" in d, bool(d["mail_error"])), (200, False, True))
        self.assertEqual(self.use(d["invite"], email="ann@example.com")[1], {"ok": True, "confirm": True})
        self.assertFalse(server.PEOPLE.auth_of(d["id"]).load()["recovery_ok"])
        # Verso's mail service sends links only for the addresses it was told about
        a = server.AUTH.load()
        a["email"]["smtp"] = None
        server.AUTH.save(a)
        d = self.people("add-user", name="Bob", email="bob@example.com")[1]
        self.assertIn("does not send links", d["mail_error"])

    def test_admins_and_members(self):
        self.own_mail()
        kw = {"name": "Ada", "email": "ada@example.com", "role": "admin", "copy": True}
        self.assertEqual(self.people("add-user", **kw)[0], 403, "asks the password")
        self.assertEqual(self.people("add-user", **{**kw, "role": "king"}, password=PW)[0], 400)
        ada, a = self.add("Ada", perms=[], role="admin", password=PW)
        zoe, _ = self.add("Zoe", role="admin", password=PW)
        bob, b = self.add("Bob", perms=[])
        me = self.req("GET", "/api/people", cookie=a)[1]
        self.assertEqual((me["me"]["admin"], me["me"]["owner"], len(me["me"]["perms"]), len(me["admin"]["users"])), (True, False, 4, 3))
        self.assertEqual(self.put("Mine", "x", a), 200)
        # what an admin does: people, groups, add-ons, lockout
        gid = self.people("add-group", a, name="G", perms=["write"])[1]["id"]
        self.assertEqual(self.people("user", a, id=bob, groups=[gid])[0], 200)
        self.assertEqual(self.put("Bobs", "x", b), 200)
        self.assertEqual(self.post("/api/extensions", {"action": "install", "id": "manuscript"}, a)[0], 200)
        self.assertEqual(self.post("/api/extensions", {"action": "remove", "id": "manuscript"}, a)[0], 200)
        # the Voice add-on's speech model: everyone uses it, only the owner and admins say whether it is here
        for who in (a, b):
            self.assertEqual(self.req("GET", "/api/voice", cookie=who)[0], 404, "not without the add-on")
        self.assertEqual(self.post("/api/extensions", {"action": "install", "id": "voice"}, a)[0], 200)
        self.assertEqual(self.req("GET", "/api/voice")[0], 401)
        self.assertEqual([self.req("GET", "/api/voice", cookie=who)[1]["may"] for who in (self.owner, a, b)], [True, True, False])
        self.assertEqual(self.post("/api/voice", {"action": "remove", "model": "basic"}, b)[0], 403)
        self.assertEqual(self.post("/api/voice", {"action": "remove", "model": "basic"}, a)[0], 200)
        self.assertEqual(self.post("/api/extensions", {"action": "remove", "id": "voice"}, a)[0], 200)
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 3}, a)[0], 200)
        self.assertEqual(auth.lockout_of(server.AUTH.load())["tries"], 3)
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 10}, a)[0], 403, "weaker: the password")
        # what stays the owner's
        self.assertEqual(self.post("/api/extensions", {"action": "remove", "id": "sync"}, a)[0], 403)
        self.assertEqual(self.post("/api/auth/email", {"action": "smtp", "smtp": {"service": True}}, a)[0], 403)
        for do, more in (("user", {"disabled": True}), ("user", {"role": "member"}), ("invite", {"password": PW2}), ("remove-user", {"password": PW2})):
            for who in (zoe, ada):
                self.assertEqual(self.people(do, a, id=who, **more)[0], 403, (do, who))
        # an admin can't open somebody's account with a link
        self.assertEqual(self.people("invite", a, id=bob, copy=True, password=PW2)[0], 403)
        self.assertEqual(self.people("invite", a, id=bob, password=PW2)[0], 403, "Bob never confirmed that address")
        self.assertEqual(self.people("user", a, id=bob, email="ada@example.com")[0], 403)
        A = server.PEOPLE.auth_of(bob)
        acc = A.load()
        acc["recovery"], acc["recovery_ok"] = "bob@example.com", True
        A.save(acc)
        st, d = self.people("invite", a, id=bob, password=PW2)
        self.assertEqual((st, d["sent"], "invite" in d), (200, "bob@example.com", False))
        with unittest.mock.patch.object(auth, "send_mail", side_effect=OSError("down")):
            st, d = self.people("invite", a, id=bob, password=PW2)
        self.assertEqual((st, "invite" in d), (502, False))
        self.assertEqual(self.info(self.mailed()[1][2])[0], 200, "the one that did arrive still works")
        # back to member, or paused: no more managing
        self.assertEqual(self.people("user", id=ada, role="member")[0], 200)
        self.assertEqual(self.people("add-group", a, name="H")[0], 403)
        self.assertEqual(self.post("/api/extensions", {"action": "install", "id": "manuscript"}, a)[0], 403)
        self.assertEqual(self.post("/api/auth/lockout", {"tries": 3}, a)[0], 403)
        self.people("user", id=bob, role="member")
        self.assertEqual(self.people("user", b, id=bob, role="admin", password=PW2)[0], 403)

    def join_by_mail(self, name="Ann"):
        """(id, address) of someone who joined with an emailed link and so has a confirmed address."""
        to = f"{name.lower()}@example.com"
        d = self.people("add-user", name=name, email=to)[1]
        self.assertEqual(self.use(self.mailed()[1][2], email=to), (200, {"ok": True}))
        return d["id"], to

    def test_signing_in_as_someone_else_ends_the_session_this_browser_had(self):
        cookie = self.add("Ann")[1]                               # Ann is signed in with this browser...
        self.assertEqual(self.req("GET", "/api/docs", cookie=cookie)[0], 200)
        self.assertEqual(self.post("/api/auth/login", {"user": "owner", "password": PW}, cookie)[0], 200)      # ...and now the owner
        for _ in range(50):
            if self.req("GET", "/api/docs", cookie=cookie)[0] == 401:
                return
            time.sleep(0.05)
        self.fail("the old session still works")

    # regressions: found by the review of 2026-12-22, before release
    def test_a_link_made_on_localhost_is_not_emailed(self):
        self.own_mail()
        for host in ("localhost:8470", "127.0.0.1", "[::1]:8470"):
            st, d = self.people("add-user", name="Ann" + str(len(host)), email="ann@example.com", headers={"Host": host})
            self.assertEqual((st, "sent" in d, "address" in d.get("mail_error", ""), bool(d["invite"])), (200, False, True, True))
        self.assertEqual(test_auth.Sink.mails, [])

    def test_an_address_typed_by_someone_else_does_not_become_the_reset_address(self):
        self.own_mail()
        d = self.people("add-user", name="Bob", email="admin@example.com")[1]
        self.assertEqual(self.use(self.mailed()[1][2], email="bob@example.com")[1], {"ok": True, "confirm": True})
        a = server.PEOPLE.auth_of(d["id"]).load()
        self.assertEqual((a["recovery"], a["recovery_ok"], auth.reset_by_email(a)), ("bob@example.com", False, False))
        self.assertEqual(server.PEOPLE.user(d["id"])["email"], "bob@example.com")

    def test_a_fresh_link_keeps_the_confirmed_address(self):
        self.own_mail()
        ann, to = self.join_by_mail()
        new = self.people("invite", id=ann, copy=True, password=PW, fresh=True)[1]["invite"]
        self.assertEqual(self.info(new)[1], {"name": "Ann", "ask": False})
        self.assertEqual(self.use(new), (200, {"ok": True}))
        self.assertEqual(server.PEOPLE.confirmed(ann), to)
        self.assertTrue(auth.reset_by_email(server.PEOPLE.auth_of(ann).load()))

    def test_no_link_for_a_paused_person(self):
        self.own_mail()
        ann, _ = self.join_by_mail()
        self.people("user", id=ann, disabled=True)
        n = len(test_auth.Sink.mails)
        for kw in ({}, {"copy": True}):
            st, d = self.people("invite", id=ann, password=PW, **kw)
            self.assertEqual((st, "paused" in d["error"]), (400, True))
        self.assertEqual(len(test_auth.Sink.mails), n)

    def test_a_link_ends_when_they_change_password_or_address(self):
        self.own_mail()
        ann, to = self.join_by_mail()
        cookie = self.token(self.login("Ann", PW2)[2])
        link = lambda: self.people("invite", id=ann, copy=True, password=PW)[1]["invite"]
        code = lambda: re.search(r"\b\d{6}\b", email.message_from_string(test_auth.Sink.mails[-1]).get_payload(decode=True).decode())[0]
        old = link()
        self.assertEqual(self.info(old)[0], 200)
        self.assertEqual(self.post("/api/auth/password", {"current": PW2, "new": PW2 + "1"}, cookie)[0], 200)
        self.assertEqual(self.info(old)[0], 400, "after a new password")
        old = link()
        self.assertEqual(self.info(old)[0], 200, "one made later works")
        self.assertEqual(self.post("/api/auth/recovery", {"action": "start", "address": "new@example.com", "password": PW2 + "1"}, cookie)[0], 200)
        self.assertEqual(self.post("/api/auth/recovery", {"action": "confirm", "code": code()}, cookie)[0], 200)
        self.assertEqual(self.info(old)[0], 400, "after a new address")
        old = link()
        n = len(test_auth.Sink.mails)
        self.assertEqual(self.post("/api/auth/forgot", {"user": "Ann"})[0], 200)
        for _ in range(50):
            if len(test_auth.Sink.mails) > n:
                break
            __import__("time").sleep(.1)
        self.assertEqual(self.post("/api/auth/reset", {"user": "Ann", "code": code(), "password": PW2 + "2"})[0], 200)
        self.assertEqual(self.info(old)[0], 400, "after a reset by email")

    def test_a_link_that_did_not_go_out_leaves_the_one_before(self):
        self.own_mail()
        ann, _ = self.join_by_mail()
        d = self.people("add-user", name="Ada", email="ada@example.com", role="admin", password=PW)[1]
        self.use(self.mailed()[1][2], email="ada@example.com")
        ada = self.token(self.login("Ada", PW2)[2])
        self.assertEqual(self.people("invite", ada, id=ann, password=PW2)[1]["sent"], "ann@example.com", d)
        first = self.mailed()[1][2]
        with unittest.mock.patch.object(auth, "send_mail", side_effect=auth.MailRefused("Wait a moment.")):
            st, d = self.people("invite", ada, id=ann, password=PW2)
        self.assertEqual((st, "invite" in d), (502, False))
        self.assertEqual(self.info(first)[0], 200, "the link in their mailbox still works")

    def test_pausing_and_removing(self):
        ann, a = self.add("Ann")
        bob, b = self.add("Bob")
        self.put("Hers", "keep me", a)
        self.share("Hers", a, {bob: "read"})
        self.people("user", id=ann, disabled=True)
        self.assertEqual((self.get("Hers", a)[0], self.login("Ann", PW2)[0], self.with_me(b)), (401, 403, []))
        st, d, res = self.login("Ann", PW2)
        self.assertIn("paused", d["error"])
        self.assertIsNone(res.getheader("Set-Cookie"))
        self.assertEqual(self.login("Ann", "wrong wrong wrong")[:2], self.login("Nobody", "wrong wrong wrong")[:2], "only with the password")
        self.put("Mine", "x", self.owner)
        self.share("Mine", self.owner, {bob: "read"})
        self.people("user", id=bob, disabled=True)
        self.assertEqual(self.share("Mine", self.owner, {bob: "read"})[1]["mine"][0]["users"], {bob: "read"}, "paused: stays on the list")
        self.people("user", id=bob, disabled=False)
        self.people("user", id=ann, disabled=False)
        self.assertEqual((self.get("Hers", a)[0], len(self.with_me(b))), (200, 2))
        self.share("Mine", self.owner)
        self.assertEqual(self.people("remove-user", id=ann, password="wrong wrong")[0], 403)
        st, d = self.people("remove-user", id=ann, password=PW)
        self.assertEqual(st, 200)
        kept = server.DATA / d["kept"]
        self.assertEqual((kept / "docs" / "Hers.verso").read_text(), "keep me")
        self.assertFalse((kept / "auth.json").exists())
        self.assertEqual((self.get("Hers", a)[0], self.with_me(b)), (401, []))

    def test_names(self):
        self.add("Ann")
        for n in ("ann", "OWNER", "", "a/b", "x" * 65):
            self.assertIn(self.people("add-user", name=n, email="n@example.com", copy=True)[0], (400, 409), n)

    def test_the_sign_in_page_never_says_who_has_an_account(self):
        self.add("Ann")
        self.people("user", id=self.add("Paused")[0], disabled=True)
        self.people("add-user", name="Invited", email="i@example.com", copy=True)
        seen = {}
        for name in ("Ann", "Owner", "Nobody", "Invited", "Paused"):
            out = []
            with unittest.mock.patch.object(auth, "send_quietly"):
                out.append(self.post("/api/auth/forgot", {"user": name})[:2])
            for _ in range(3):
                out.append(self.post("/api/auth/reset", {"user": name, "code": "000000x", "password": PW2})[:2])
            for _ in range(3):
                out.append(self.login(name, "wrong wrong wrong")[:2])
            seen[name] = json.dumps(out).replace("29 sec", "30 sec")
        self.assertEqual(len(set(seen.values())), 1, seen)
        self.assertIn("429", seen["Nobody"], "guessing a made-up name makes you wait too")

    def test_a_damaged_list_locks_people_out_and_is_not_overwritten(self):
        _, a = self.add("Ann")
        (server.DATA / "users.json").write_text("{oops")
        self.assertEqual(self.req("GET", "/api/docs", cookie=a)[0], 401)
        self.assertEqual(self.req("GET", "/api/docs", cookie=self.owner)[0], 200)
        self.assertEqual(self.people("add-user", name="Bob")[0], 500)
        self.assertEqual((server.DATA / "users.json").read_text(), "{oops")

    def test_the_core_header_cannot_be_sent_by_a_browser(self):
        ann, a = self.add("Ann")
        self.put("Plan", "the owner's", self.owner)
        self.assertEqual(self.req("GET", "/api/docs/Plan", cookie=a, headers={"X-Verso-User": "owner"})[0], 404)


if __name__ == "__main__":
    unittest.main()
