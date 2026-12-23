"""Server tests: python3 -m unittest discover -s tests"""
import http.client
import json
import shutil
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="verso-test-")
os.environ["VERSO_DATA"] = TMP
os.environ["VERSO_QUIET"] = "1"
os.environ["VERSO_RELAY"] = "ws://127.0.0.1:9"   # the sync engine must never reach a real relay from tests
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402
server.DATA = server.AUTH.data = Path(TMP)   # in case another test file imported server first


class tuned:
    """Run the core with shorter History / upload limits (VERSO_TEST_* in core/store.js) for one block."""
    def __init__(self, **kw):
        self.kw = {f"VERSO_TEST_{k}": str(v) for k, v in kw.items()}

    def __enter__(self):
        os.environ.update(self.kw)
        server.CORE_PROC.stop()                   # the next request starts it with these

    def __exit__(self, *exc):
        for k in self.kw:
            os.environ.pop(k, None)
        server.CORE_PROC.stop()


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.dirs()
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        shutil.rmtree(TMP, ignore_errors=True)

    def req(self, method, path, body=None, headers=None, write=True):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"X-Verso": "1"} if write else {}
        h.update(headers or {})
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, data, r

    def test_doc_lifecycle(self):
        name = "My doc (v1)"
        path = "/api/docs/" + name.replace(" ", "%20")
        self.assertEqual(self.req("PUT", path, "title: Hi\n".encode())[0], 200)
        st, body, _ = self.req("GET", path)
        self.assertEqual((st, body), (200, b"title: Hi\n"))
        st, body, _ = self.req("GET", "/api/docs")
        self.assertIn(name, [d["name"] for d in json.loads(body)])
        st, _, _ = self.req("POST", "/api/rename", json.dumps({"from": name, "to": "Renamed"}))
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", path)[0], 404)
        self.assertEqual(self.req("DELETE", "/api/docs/Renamed")[0], 200)
        self.assertEqual(self.req("GET", "/api/docs/Renamed")[0], 404)
        self.assertTrue(any(p.name.startswith("Renamed (") for p in (Path(TMP) / "trash").iterdir()))

    def test_bin_restore_never_uses_a_path_from_the_bin_list(self):
        # trash/index.json can come from another device through Sync: a name with a path is ignored
        (Path(TMP) / "trash" / "media" / "sneaky.png").write_bytes(b"x")
        f = Path(TMP) / "trash" / "index.json"
        idx = json.loads(f.read_text()) if f.exists() else {}
        idx["media/sneaky.png"] = {"name": "../../evil.png"}
        f.write_text(json.dumps(idx))
        item = next(i for i in self.get_json("/api/trash")["items"] if i["id"] == "media/sneaky.png")
        self.assertEqual(item["name"], "sneaky.png")
        st, _, _ = self.req("POST", "/api/trash", json.dumps({"action": "restore", "ids": ["media/sneaky.png"]}))
        self.assertEqual(st, 200)
        self.assertTrue((Path(TMP) / "media" / "sneaky.png").exists())
        self.assertFalse((Path(TMP).parent / "evil.png").exists())

    def test_tags_pins_and_todos(self):
        self.req("PUT", "/api/docs/Tagged", b"title: T\ntags: Work, home lab, #work\n\n[ ] call Ann\n- [x] done\n- [ ] buy milk\n"
                 b"```\n[ ] not a todo\n```\ncode: text\n  [ ] nor this\n[ ] after code\n")
        self.req("PUT", "/api/docs/Spaces", b"tags: a b  #c\n")
        docs = {d["name"]: d for d in self.get_json("/api/docs")}
        self.assertEqual(docs["Tagged"]["tags"], ["Work", "home lab"])
        self.assertEqual(docs["Spaces"]["tags"], ["a", "b", "c"])
        self.assertFalse(docs["Tagged"]["pinned"])
        self.assertEqual(self.post("/api/pin", {"names": ["Tagged"], "pinned": True})[0], 200)
        self.assertTrue({d["name"]: d for d in self.get_json("/api/docs")}["Tagged"]["pinned"])
        self.post("/api/rename", {"from": "Tagged", "to": "Tagged 2"})
        self.assertTrue({d["name"]: d for d in self.get_json("/api/docs")}["Tagged 2"]["pinned"])   # the pin moves with it
        items = [(t["line"], t["text"]) for t in self.get_json("/api/todos")["items"] if t["name"] == "Tagged 2"]
        self.assertEqual(items, [(4, "call Ann"), (6, "buy milk"), (12, "after code")])
        self.assertEqual(self.get_json("/api/todos")["items"][0]["name"], "Tagged 2")   # pinned pages first
        self.assertEqual(self.post("/api/pin", {"names": ["Tagged 2"], "pinned": "yes"})[0], 400)
        self.post("/api/pin", {"names": ["Tagged 2"], "pinned": False})
        self.assertFalse({d["name"]: d for d in self.get_json("/api/docs")}["Tagged 2"]["pinned"])

    def test_backup_and_restore(self):
        import io
        import zipfile
        self.req("PUT", "/api/docs/Keep%20me", b"original")
        self.req("PUT", "/api/docs/Lose%20me", b"will come back")
        (Path(TMP) / "media" / "pic-1.png").write_bytes(b"\x89PNG fake")
        self.post("/api/groups", {"action": "create", "name": "Box/Inner"})
        self.post("/api/move", {"names": ["Lose me"], "group": "Box/Inner"})
        self.post("/api/pin", {"names": ["Lose me"], "pinned": True})
        st, data, r = self.req("POST", "/api/backup", json.dumps({"media": True, "history": False}))
        self.assertEqual((st, r.getheader("Content-Type")), (200, "application/zip"))
        names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        self.assertIn("docs/Keep me.verso", names)
        self.assertIn("media/pic-1.png", names)
        self.assertIn("verso-backup.json", names)
        self.assertFalse(any(n.startswith("auth") or n.startswith("history/") for n in names))
        self.assertEqual(self.req("GET", "/api/backup", write=False)[0], 404)            # POST only (needs X-Verso)
        self.assertEqual(self.req("POST", "/api/backup", b"{}", {"X-Verso": "0"})[0], 403)
        # change one page, lose the other and the picture, then restore
        self.req("PUT", "/api/docs/Keep%20me", b"changed since")
        self.req("DELETE", "/api/docs/Lose%20me")
        (Path(TMP) / "media" / "pic-1.png").unlink()
        st, body, _ = self.req("POST", "/api/backup/restore", data, {"Content-Type": "application/zip"})
        out = json.loads(body)
        self.assertEqual(st, 200, out)
        self.assertIn("Lose me", out["added"])
        self.assertIn("Keep me", out["kept"])
        self.assertEqual(self.req("GET", "/api/docs/Keep%20me")[1], b"changed since")      # never overwritten
        texts = [self.req("GET", "/api/history/Keep%20me/" + v["id"])[1] for v in self.get_json("/api/history/Keep%20me")["versions"]]
        self.assertIn(b"original", texts)               # the backup's text is in History (already there: not twice)
        self.req("PUT", "/api/docs/Keep%20me", b"changed again", {"X-Snapshot": "restore"})
        self.req("POST", "/api/backup/restore", data)
        reasons = [v["reason"] for v in self.get_json("/api/history/Keep%20me")["versions"]]
        self.assertEqual(reasons[0], "backup")
        docs = {d["name"]: d for d in self.get_json("/api/docs")}
        self.assertEqual(docs["Lose me"]["group"], "Box/Inner")
        self.assertTrue(docs["Lose me"]["pinned"])
        self.assertTrue((Path(TMP) / "media" / "pic-1.png").exists())

    def test_restore_brings_back_page_history(self):
        import io
        import zipfile
        self.req("PUT", "/api/docs/Hist", b"v1")
        self.req("PUT", "/api/docs/Hist", b"v2", {"X-Snapshot": "restore"})
        self.req("PUT", "/api/docs/Hist", b"v3", {"X-Snapshot": "restore"})
        before = self.get_json("/api/history/Hist")["versions"]
        self.assertGreaterEqual(len(before), 2)
        st, data, _ = self.req("POST", "/api/backup", json.dumps({"media": False, "history": True}))
        self.assertEqual(st, 200)
        self.assertTrue(any(n.startswith("history/Hist/") for n in zipfile.ZipFile(io.BytesIO(data)).namelist()))
        shutil.rmtree(Path(TMP) / "history" / "Hist")
        self.req("DELETE", "/api/docs/Hist")
        st, body, _ = self.req("POST", "/api/backup/restore", data)
        out = json.loads(body)
        self.assertEqual((st, out["added"], out["history"], out["skipped"]), (200, ["Hist"], len(before), []))
        self.assertEqual([v["id"] for v in self.get_json("/api/history/Hist")["versions"]], [v["id"] for v in before])
        self.assertEqual(json.loads(self.req("POST", "/api/backup/restore", data)[1])["history"], 0)   # already there
        # bad entries are listed as skipped, never written
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("verso-backup.json", "{}")
            z.writestr("history/Hist/not-an-id.verso", "x")
            z.writestr("history/Hist/../../evil.verso", "x")
            z.writestr("history/Gone/1-auto.verso", "x")      # no such page: left out quietly
        out = json.loads(self.req("POST", "/api/backup/restore", buf.getvalue())[1])
        self.assertEqual((out["history"], len(out["skipped"])), (0, 2))
        self.assertFalse((Path(TMP) / "history" / "Gone").exists())

    def test_restore_refuses_bad_zips(self):
        import io
        import zipfile
        st, _, _ = self.req("POST", "/api/backup/restore", b"not a zip")
        self.assertEqual(st, 400)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("docs/x.verso", "no manifest")
        self.assertEqual(self.req("POST", "/api/backup/restore", buf.getvalue())[0], 400)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("verso-backup.json", "{}")
            z.writestr("docs/../../evil.verso", "x")
            z.writestr("docs/sub/deep.verso", "x")
            z.writestr("media/../../evil.png", "x")
            z.writestr("media/evil.sh", "x")
            z.writestr("auth.json", "{}")
            z.writestr("docs/con.verso", "x")
        st, body, _ = self.req("POST", "/api/backup/restore", buf.getvalue())
        out = json.loads(body)
        self.assertEqual((st, out["added"], out["media"]), (200, [], 0))
        self.assertEqual(len(out["skipped"]), 6)
        self.assertFalse((Path(TMP).parent / "evil.verso").exists())
        self.assertFalse((Path(TMP) / "auth.json").exists() and b"{}" == (Path(TMP) / "auth.json").read_bytes())

    def test_restore_damaged_case_and_old_dates(self):
        import io
        import os
        import zipfile
        self.req("PUT", "/api/docs/Lab%20notes", b"mine")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("verso-backup.json", "{}")
            z.writestr("docs/lab notes.verso", "theirs")         # the same page in another case
            z.writestr("docs/Good one.verso", "fine")
            z.writestr("docs/Broken.verso", "the crc of this will be wrong")
        data = bytearray(buf.getvalue())
        at = data.index(b"the crc of this")
        data[at] ^= 1                                             # damage the stored bytes: a bad CRC on read
        st, body, _ = self.req("POST", "/api/backup/restore", bytes(data))
        out = json.loads(body)
        self.assertEqual(st, 200)
        self.assertEqual(out["added"], ["Good one"])
        self.assertEqual(out["kept"], ["Lab notes"])
        self.assertIn("docs/Broken.verso", out["skipped"])
        self.assertFalse((Path(TMP) / "docs" / "lab notes.verso").exists())
        # a picture dated 1970 still goes into a backup
        old = Path(TMP) / "media" / "old.png"
        old.write_bytes(b"\x89PNG old")
        os.utime(old, (0, 0))
        try:
            st, body, _ = self.req("POST", "/api/backup", json.dumps({"media": True}))
            self.assertEqual(st, 200)
            self.assertIn("media/old.png", zipfile.ZipFile(io.BytesIO(body)).namelist())
        finally:
            old.unlink()

    def test_rename_conflict(self):
        self.req("PUT", "/api/docs/A", b"a")
        self.req("PUT", "/api/docs/B", b"b")
        st, _, _ = self.req("POST", "/api/rename", json.dumps({"from": "A", "to": "B"}))
        self.assertEqual(st, 409)

    def test_bad_names_rejected(self):
        for bad in ("..%2F..%2Fetc%2Fpasswd", "%2Fetc", ".hidden", "a%2Fb", "x" * 150):
            self.assertIn(self.req("PUT", "/api/docs/" + bad, b"x")[0], (400, 404), bad)
        self.assertFalse((Path(TMP).parent / "passwd.verso").exists())

    def test_windows_device_names_rejected(self):
        for bad in ("con", "CON", "Nul", "aux.txt", "com1", "LPT9"):
            self.assertEqual(self.req("PUT", "/api/docs/" + bad, b"x")[0], 400, bad)
        for ok in ("Console", "contact", "com10"):
            self.assertEqual(self.req("PUT", "/api/docs/" + ok, b"x")[0], 200, ok)

    def test_case_only_rename_keeps_history(self):
        self.put("casey", "v1")
        self.put("casey", "v2", snap="restore")
        self.post("/api/rename", {"from": "casey", "to": "Casey"})
        self.assertEqual(len(self.get_json("/api/history/Casey")["versions"]), 1)

    def test_writes_need_header(self):
        st, _, _ = self.req("PUT", "/api/docs/Sneaky", b"x", write=False)
        self.assertEqual(st, 403)
        st, _, _ = self.req("POST", "/api/rename", b"{}", {"Content-Type": "text/plain"}, write=False)
        self.assertEqual(st, 403)

    def test_foreign_host_rejected(self):
        st, _, _ = self.req("GET", "/api/docs", headers={"Host": "evil.example:8470"}, write=False)
        self.assertEqual(st, 421)
        st, _, _ = self.req("GET", "/api/docs", headers={"Host": "localhost:8470"}, write=False)
        self.assertEqual(st, 200)

    def test_media_upload_and_serve(self):
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 20
        st, body, _ = self.req("POST", "/api/media", png, {"X-Filename": "my%20cat!.png"})
        self.assertEqual(st, 200)
        name = json.loads(body)["name"]
        self.assertEqual(name, "my-cat.png")
        st, body2, _ = self.req("POST", "/api/media", png, {"X-Filename": "my cat!.png"})
        self.assertEqual(json.loads(body2)["name"], "my-cat-2.png")
        st, data, r = self.req("GET", "/media/" + name, write=False)
        self.assertEqual((st, data), (200, png))
        self.assertIn("sandbox", r.getheader("Content-Security-Policy"))
        self.assertEqual(self.req("POST", "/api/media", b"x", {"X-Filename": "evil.html"})[0], 415)

    def test_static_and_traversal(self):
        st, body, r = self.req("GET", "/", write=False)
        self.assertEqual(st, 200)
        self.assertIn(b"verso.js", body)
        self.assertIn("script-src 'self'", r.getheader("Content-Security-Policy"))
        self.assertEqual(self.req("GET", "/static/guide.verso", write=False)[0], 200)
        self.assertIn(self.req("GET", "/static/../server.py", write=False)[0], (400, 404))
        self.assertIn(self.req("GET", "/static/%2e%2e/server.py", write=False)[0], (400, 404))
        self.assertIn(self.req("GET", "/media/%2e%2e/docs/A.verso", write=False)[0], (400, 404))

    def test_static_etag(self):
        # unchanged static files revalidate to a bodyless 304; a changed ETag gets the file again
        st, body, r = self.req("GET", "/static/verso.js", write=False)
        etag = r.getheader("ETag")
        self.assertEqual((st, r.getheader("Cache-Control")), (200, "no-cache"))
        self.assertTrue(etag and body)
        st, body, r = self.req("GET", "/static/verso.js", headers={"If-None-Match": etag}, write=False)
        self.assertEqual((st, body, r.getheader("ETag")), (304, b"", etag))
        st, body, _ = self.req("GET", "/static/verso.js", headers={"If-None-Match": '"stale"'}, write=False)
        self.assertEqual(st, 200)
        self.assertTrue(body)
        # Safari plays sound and video only from a server that sends a part when asked for one
        full = self.req("GET", "/static/verso.js", write=False)[1]
        st, body, r = self.req("GET", "/static/verso.js", headers={"Range": "bytes=2-5"}, write=False)
        self.assertEqual((st, body, r.getheader("Content-Range"), r.getheader("Accept-Ranges")), (206, full[2:6], f"bytes 2-5/{len(full)}", "bytes"))
        # a 304 repeats the file's security headers (media stays sandboxed)
        (Path(TMP) / "media" / "e.png").write_bytes(b"\x89PNG")
        _, _, r = self.req("GET", "/media/e.png", write=False)
        st, _, r = self.req("GET", "/media/e.png", headers={"If-None-Match": r.getheader("ETag")}, write=False)
        self.assertEqual(st, 304)
        self.assertIn("sandbox", r.getheader("Content-Security-Policy"))
        self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")
        # the path checks still come first
        self.assertIn(self.req("GET", "/static/../server.py", headers={"If-None-Match": etag}, write=False)[0], (400, 404))

    def test_groups(self):
        post = lambda path, obj: self.req("POST", path, json.dumps(obj))
        docs = lambda: {d["name"]: d["group"] for d in json.loads(self.req("GET", "/api/docs", write=False)[1])}
        groups = lambda: json.loads(self.req("GET", "/api/groups", write=False)[1])["groups"]
        for n in ("G1", "G2", "G3"):
            self.req("PUT", "/api/docs/" + n, b"x")
        # moving into a new group creates it; case-insensitive match reuses an existing one
        self.assertEqual(post("/api/move", {"names": ["G1", "G2"], "group": "Work"})[0], 200)
        self.assertEqual(post("/api/move", {"names": ["G3"], "group": "work"})[0], 200)
        self.assertEqual((docs()["G1"], docs()["G3"]), ("Work", "Work"))
        self.assertEqual(groups().count("Work"), 1)
        # empty groups can exist; rename carries pages; clash refused
        self.assertEqual(post("/api/groups", {"action": "create", "name": "Later"})[0], 200)
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Work", "to": "Later"})[0], 409)
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Work", "to": "Job"})[0], 200)
        self.assertEqual(docs()["G2"], "Job")
        # renaming or deleting a page updates its group entry
        post("/api/rename", {"from": "G1", "to": "G1 renamed"})
        self.assertEqual(docs()["G1 renamed"], "Job")
        self.req("DELETE", "/api/docs/G2")
        g = json.loads((Path(TMP) / "groups.json").read_text())
        self.assertNotIn("G2", g["docs"])
        # move to "" ungroups; deleting a group keeps its pages
        post("/api/move", {"names": ["G3"], "group": ""})
        self.assertEqual(docs()["G3"], "")
        self.assertEqual(post("/api/groups", {"action": "delete", "name": "Job"})[0], 200)
        self.assertEqual(docs()["G1 renamed"], "")
        self.assertIn("Later", groups())        # (other tests share the data folder, so no exact list)
        self.assertNotIn("Job", groups())
        # bad input
        self.assertEqual(post("/api/move", {"names": ["nope"], "group": "X"})[0], 404)
        self.assertEqual(post("/api/move", {"names": ["G3"], "group": "../x"})[0], 400)
        self.assertEqual(post("/api/move", {"names": "G3"})[0], 400)
        self.assertEqual(post("/api/groups", {"action": "explode", "name": "Later"})[0], 400)
        self.assertEqual(self.req("POST", "/api/move", b"[1]")[0], 400)
        self.assertEqual(self.req("POST", "/api/move", json.dumps({"names": ["G3"]}), write=False)[0], 403)

    def test_nested_groups(self):
        post = lambda path, obj: self.req("POST", path, json.dumps(obj))
        docs = lambda: {d["name"]: d["group"] for d in json.loads(self.req("GET", "/api/docs", write=False)[1])}
        groups = lambda: json.loads(self.req("GET", "/api/groups", write=False)[1])["groups"]
        for n in ("N1", "N2", "N3"):
            self.req("PUT", "/api/docs/" + n, b"x")
        # a page moved into a nested path creates the parents; existing parents keep their spelling
        post("/api/groups", {"action": "create", "name": "Nest"})
        self.assertEqual(json.loads(post("/api/move", {"names": ["N1"], "group": "nest/Inner/Deep"})[1])["group"], "Nest/Inner/Deep")
        self.assertTrue({"Nest", "Nest/Inner", "Nest/Inner/Deep"} <= set(groups()))
        post("/api/move", {"names": ["N2"], "group": "Nest/Inner"})
        # moving a folder (rename to a new path) carries its subfolders and pages
        self.assertEqual(post("/api/groups", {"action": "create", "name": "Other"})[0], 200)
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Nest/Inner", "to": "other/Inner"})[0], 200)
        self.assertEqual((docs()["N1"], docs()["N2"]), ("Other/Inner/Deep", "Other/Inner"))
        self.assertFalse([g for g in groups() if g.startswith("Nest/")])
        # not into itself; not onto a sibling's name; not too deep
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Other", "to": "Other/Inner/Other"})[0], 400)
        post("/api/groups", {"action": "create", "name": "Other/Taken"})
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Other/Inner", "to": "Other/taken"})[0], 409)
        self.assertEqual(post("/api/groups", {"action": "create", "name": "/".join("D" * 9)})[0], 400)
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Other", "to": "/".join("E" * 7)})[0], 400)
        self.assertEqual(post("/api/move", {"names": ["N3"], "group": "A//B"})[0], 400)
        self.assertEqual(post("/api/move", {"names": ["N3"], "group": "A/../B"})[0], 400)
        # a folder moved to the top level
        self.assertEqual(post("/api/groups", {"action": "rename", "name": "Other/Inner", "to": "Inner"})[0], 200)
        self.assertEqual(docs()["N1"], "Inner/Deep")
        # removing a folder moves its pages and folders up one level
        st, body, _ = post("/api/groups", {"action": "delete", "name": "Inner"})
        self.assertEqual((st, json.loads(body)["group"]), (200, ""))
        self.assertEqual((docs()["N1"], docs()["N2"]), ("Deep", ""))
        post("/api/move", {"names": ["N3"], "group": "Other/Taken/Sub"})
        post("/api/move", {"names": ["N2"], "group": "Other/Taken"})
        post("/api/groups", {"action": "delete", "name": "Other/Taken"})
        self.assertEqual((docs()["N3"], docs()["N2"]), ("Other/Sub", "Other"))
        # a page binned from a nested folder comes back to it, parents and all
        self.req("DELETE", "/api/docs/N3")
        post("/api/groups", {"action": "delete", "name": "Other/Sub"})
        post("/api/groups", {"action": "delete", "name": "Other"})
        item = next(i for i in self.get_json("/api/trash")["items"] if i["name"] == "N3")
        self.assertEqual(post("/api/trash", {"action": "restore", "ids": [item["id"]]})[0], 200)
        self.assertEqual(docs()["N3"], "Other/Sub")
        self.assertIn("Other", groups())
        # a hand-edited groups.json with a missing parent still loads whole
        gj = Path(TMP) / "groups.json"
        g = json.loads(gj.read_text())
        g["groups"].append("Lost/Child")
        g["docs"]["N1"] = "Lost/Child"
        gj.write_text(json.dumps(g))
        self.assertTrue({"Lost", "Lost/Child"} <= set(groups()))
        self.assertEqual(docs()["N1"], "Lost/Child")

    def test_copy(self):
        post = lambda obj: self.req("POST", "/api/copy", json.dumps(obj))
        self.req("PUT", "/api/docs/Recipe", "title: Soup\n\nHot.".encode())
        self.req("POST", "/api/move", json.dumps({"names": ["Recipe"], "group": "Food"}))
        st, body, _ = post({"names": ["Recipe"]})
        self.assertEqual((st, json.loads(body)["names"]), (200, ["Recipe (copy)"]))
        self.assertEqual(json.loads(post({"names": ["Recipe", "Recipe"]})[1])["names"], ["Recipe (copy 2)", "Recipe (copy 3)"])
        self.assertEqual(self.req("GET", "/api/docs/Recipe%20(copy)", write=False)[1], "title: Soup\n\nHot.".encode())
        docs = {d["name"]: d["group"] for d in json.loads(self.req("GET", "/api/docs", write=False)[1])}
        self.assertEqual(docs["Recipe (copy 3)"], "Food")                      # copies stay in the folder
        self.req("PUT", "/api/docs/" + "L" * 100, b"x")                          # longest allowed name still copies
        self.assertEqual(post({"names": ["L" * 100]})[0], 200)
        self.assertEqual(post({"names": ["Nope"]})[0], 404)
        self.assertEqual(post({"names": "Recipe"})[0], 400)
        self.assertEqual(self.req("POST", "/api/copy", json.dumps({"names": ["Recipe"]}), write=False)[0], 403)

    def test_non_utf8_rejected(self):
        self.assertEqual(self.req("PUT", "/api/docs/Bin", b"\xff\xfe\xfa")[0], 400)

    # ------------------------------------------------------------ helpers for the newer APIs
    def get_json(self, path):
        st, body, _ = self.req("GET", path, write=False)
        self.assertEqual(st, 200, body)
        return json.loads(body)

    def post(self, path, obj):
        st, body, _ = self.req("POST", path, json.dumps(obj))
        return st, json.loads(body)

    def put(self, name, text, base=None, snap=None):
        h = {}
        if base is not None:
            h["X-Base-Version"] = base
        if snap:
            h["X-Snapshot"] = snap
        st, body, _ = self.req("PUT", "/api/docs/" + name.replace(" ", "%20"), text.encode(), h)
        return st, json.loads(body)

    def test_version_conflict(self):
        st, body, r = self.req("PUT", "/api/docs/Shared", b"one")
        _, _, r = self.req("GET", "/api/docs/Shared", write=False)
        v1 = r.getheader("X-Version")
        self.assertTrue(v1 and v1.isdigit())
        st, b = self.put("Shared", "two", base=v1)                   # tab A saves on top of v1
        self.assertEqual(st, 200)
        v2 = b["version"]
        self.assertNotEqual(v1, v2)
        st, b = self.put("Shared", "three (tab B)", base=v1)         # tab B still thinks v1: refused
        self.assertEqual(st, 409)
        self.assertEqual(b["version"], v2)
        self.assertEqual(self.req("GET", "/api/docs/Shared", write=False)[1], b"two")
        # the refused text is not lost: it is a "conflict" version
        kept = self.req("GET", f"/api/history/Shared/{b['kept']}", write=False)[1]
        self.assertEqual(kept, b"three (tab B)")
        self.assertEqual(self.put("Shared", "two", base=v1)[0], 200)  # same text as on disk: no conflict
        self.assertEqual(self.put("Shared", "forced")[0], 200)        # no base header: always wins
        self.assertEqual(self.put("Shared", "x", base="0")[0], 409)   # 0 = must be a new page
        st, b = self.put("Brand new", "x", base="0")
        self.assertEqual(st, 200)
        self.req("DELETE", "/api/docs/Brand%20new")
        st, b = self.put("Brand new", "late save", base=b["version"])  # deleted in another tab
        self.assertEqual((st, b["error"]), (409, "deleted in another window"))

    def test_history(self):
        self.put("Hist", "v1")
        self.put("Hist", "v2")                       # first edit: the old text (v1) is kept
        self.put("Hist", "v3")                       # same session (< SNAP_GAP): not kept again
        vs = self.get_json("/api/history/Hist")["versions"]
        self.assertEqual([v["reason"] for v in vs], ["auto"])
        self.assertEqual(self.req("GET", f"/api/history/Hist/{vs[0]['id']}", write=False)[1], b"v1")
        self.put("Hist", "v4", snap="restore")       # forced (before a restore)
        vs = self.get_json("/api/history/Hist")["versions"]
        self.assertEqual([v["reason"] for v in vs], ["restore", "auto"])
        self.assertEqual(self.req("GET", f"/api/history/Hist/{vs[0]['id']}", write=False)[1], b"v3")
        with tuned(SNAP_GAP=0):
            self.put("Hist", "v5")
            self.put("Hist", "v5 again")
        self.assertEqual(len(self.get_json("/api/history/Hist")["versions"]), 4)
        # renaming carries the history along
        self.post("/api/rename", {"from": "Hist", "to": "Hist moved"})
        self.assertEqual(self.get_json("/api/history/Hist")["versions"], [])
        self.assertEqual(len(self.get_json("/api/history/Hist%20moved")["versions"]), 4)
        self.assertEqual(self.req("GET", "/api/history/Hist%20moved/123-bogus", write=False)[0], 404)
        self.assertIn(self.req("GET", "/api/history/Hist%20moved/..%2F..%2Fgroups", write=False)[0], (400, 404))
        self.assertEqual(self.req("GET", "/api/history/..%2Fdocs", write=False)[0], 400)

    def test_history_is_capped(self):
        with tuned(MAX_VERSIONS=3, SNAP_GAP=0):
            for k in range(6):
                self.put("Capped", f"text {k}")
        vs = self.get_json("/api/history/Capped")["versions"]
        self.assertEqual(len(vs), 3)
        self.assertEqual(self.req("GET", f"/api/history/Capped/{vs[0]['id']}", write=False)[1], b"text 4")

    def test_bin_restore_and_purge(self):
        self.put("Binned", "keep me")
        self.post("/api/move", {"names": ["Binned"], "group": "Binfolder"})
        self.put("Binned", "keep me too")            # gives it some history
        self.req("DELETE", "/api/docs/Binned")
        items = [i for i in self.get_json("/api/trash")["items"] if i["name"] == "Binned"]
        self.assertEqual(len(items), 1)
        self.assertEqual((items[0]["kind"], items[0]["group"]), ("page", "Binfolder"))
        # the folder was removed meanwhile, and a new page took the name
        self.post("/api/groups", {"action": "delete", "name": "Binfolder"})
        self.put("Binned", "a new page")
        st, b = self.post("/api/trash", {"action": "restore", "ids": [items[0]["id"]]})
        self.assertEqual(st, 200)
        self.assertEqual(b["restored"], [{"kind": "page", "name": "Binned (restored)", "group": "Binfolder"}])
        self.assertEqual(self.req("GET", "/api/docs/Binned%20(restored)", write=False)[1], b"keep me too")
        docs = {d["name"]: d["group"] for d in self.get_json("/api/docs")}
        self.assertEqual((docs["Binned (restored)"], docs["Binned"]), ("Binfolder", ""))
        self.assertEqual(self.post("/api/trash", {"action": "restore", "ids": [items[0]["id"]]})[0], 404)
        # delete forever: gone, and its history with it (no live page of that name)
        self.put("Purge me", "a")
        self.put("Purge me", "b")
        self.assertTrue((Path(TMP) / "history" / "Purge me").is_dir())
        self.req("DELETE", "/api/docs/Purge%20me")
        pid = next(i["id"] for i in self.get_json("/api/trash")["items"] if i["name"] == "Purge me")
        self.assertEqual(self.post("/api/trash", {"action": "purge", "ids": [pid]}), (200, {"ok": True, "purged": 1}))
        self.assertFalse((Path(TMP) / "trash" / pid).exists())
        self.assertFalse((Path(TMP) / "history" / "Purge me").exists())
        self.assertEqual(self.post("/api/trash", {"action": "purge", "ids": ["../docs/Binned.verso"]})[0], 404)
        self.assertEqual(self.post("/api/trash", {"action": "melt", "ids": []})[0], 400)

    def test_old_bin_files_without_index(self):
        # files binned by the earlier version of the server have no index entry
        (Path(TMP) / "trash" / "Old page (copy) (20261209-222524).verso").write_text("old")
        it = next(i for i in self.get_json("/api/trash")["items"] if i["id"].startswith("Old page (copy) ("))
        self.assertEqual((it["name"], it["group"]), ("Old page (copy)", ""))
        st, b = self.post("/api/trash", {"action": "restore", "ids": [it["id"]]})
        self.assertEqual(b["restored"][0]["name"], "Old page (copy)")

    def test_search(self):
        self.put("Router notes", "The gateway is 192.0.2.1\nDNS on the Pi")
        self.put("Pi setup", "Install pihole.\nThe GATEWAY setting matters\nmore gateway text")
        self.put("Unrelated", "nothing here")
        res = self.get_json("/api/search?q=gateway")["results"]
        names = [r["name"] for r in res]
        self.assertIn("Router notes", names)
        self.assertIn("Pi setup", names)
        self.assertNotIn("Unrelated", names)
        pi = next(r for r in res if r["name"] == "Pi setup")
        self.assertEqual((pi["count"], [l["line"] for l in pi["lines"]]), (2, [2, 3]))
        # all words must appear (in the text or the name); name hits come first
        res = self.get_json("/api/search?q=pi%20gateway")["results"]
        self.assertEqual(res[0]["name"], "Pi setup")
        self.assertEqual(self.get_json("/api/search?q=")["results"], [])
        self.assertEqual(self.get_json("/api/search?q=zzzqqq")["results"], [])

    def test_backlinks(self):
        self.put("Target page", "x")
        self.put("Links A", "see [[Target page]] for more")
        self.put("Links B", "intro\nand [[target page|the target]] too")
        self.put("Links C", "[[Other]] only")
        links = self.get_json("/api/backlinks/Target%20page")["links"]
        self.assertEqual(sorted((l["name"], l["line"]) for l in links), [("Links A", 1), ("Links B", 2)])
        self.assertEqual(self.req("GET", "/api/backlinks/..%2Fx", write=False)[0], 400)

    def test_replace_all_pages(self):
        self.put("Rep 1", "host 192.0.2.5 and 192.0.2.50")
        self.put("Rep 2", "HOST 192.0.2.5")
        st, b = self.post("/api/replace", {"find": "192.0.2.5", "replace": "192.0.2.9", "word": True, "dry": True})
        counts = {p["name"]: p["count"] for p in b["pages"]}
        self.assertEqual((counts.get("Rep 1"), counts.get("Rep 2")), (1, 1))   # whole word: not 192.0.2.50
        self.assertEqual(self.req("GET", "/api/docs/Rep%201", write=False)[1], b"host 192.0.2.5 and 192.0.2.50")
        st, b = self.post("/api/replace", {"find": "host", "replace": "server $1 \\g<0>", "case": True,
                                           "names": ["Rep 1", "Rep 2"]})
        self.assertEqual(b["total"], 1)                                         # case-sensitive: only "host"
        self.assertEqual(self.req("GET", "/api/docs/Rep%201", write=False)[1], b"server $1 \\g<0> 192.0.2.5 and 192.0.2.50")
        vs = self.get_json("/api/history/Rep%201")["versions"]
        self.assertEqual(vs[0]["reason"], "replace")                            # undo path: the version before
        st, b = self.post("/api/replace", {"find": "HOST", "replace": "x", "skip": ["Rep 2"], "names": ["Rep 2"]})
        self.assertEqual(b["total"], 0)
        self.assertEqual(self.post("/api/replace", {"find": "", "replace": "x"})[0], 400)

    def test_unused_media_cleanup(self):
        with tuned(MEDIA_GRACE=0):
            for n in ("used.png", "unused.png", "my-used.png", "oldref.png"):
                (Path(TMP) / "media" / n).write_bytes(b"\x89PNG")
            self.put("Media page", "image: used.png | medium\nEnd of story with oldref.png.")
            self.put("Media page", "image: used.png | medium")      # oldref.png now only in history
            files = {f["name"]: f for f in self.get_json("/api/media/unused")["files"]}
            self.assertNotIn("used.png", files)
            self.assertIn("my-used.png", files)                        # "used.png" inside it is not a reference
            self.assertFalse(files["unused.png"]["old"])
            self.assertTrue(files["oldref.png"]["old"])
            st, b = self.post("/api/media/clean", {"names": ["unused.png", "used.png", "../docs/x"]})
            self.assertEqual(b["moved"], ["unused.png"])                # still-used and odd names are skipped
            self.assertFalse((Path(TMP) / "media" / "unused.png").exists())
            item = next(i for i in self.get_json("/api/trash")["items"] if i["id"] == "media/unused.png")
            self.assertEqual(self.req("GET", "/trash-media/unused.png", write=False)[0], 200)
            # restore puts it back; a clash is refused without moving anything
            (Path(TMP) / "media" / "unused.png").write_bytes(b"new")
            self.assertEqual(self.post("/api/trash", {"action": "restore", "ids": [item["id"]]})[0], 409)
            (Path(TMP) / "media" / "unused.png").unlink()
            self.assertEqual(self.post("/api/trash", {"action": "restore", "ids": [item["id"]]})[0], 200)
            self.assertEqual((Path(TMP) / "media" / "unused.png").read_bytes(), b"\x89PNG")

    def test_empty_bin(self):
        self.put("Empty me", "x")
        self.req("DELETE", "/api/docs/Empty%20me")
        self.assertEqual(self.post("/api/trash", {"action": "empty"})[0], 200)
        self.assertEqual(self.get_json("/api/trash")["items"], [])


class ExtensionsTest(unittest.TestCase):
    """The Store: catalog from extensions/, installed list in DATA/extensions.json."""
    setUpClass = classmethod(ServerTest.setUpClass.__func__)
    tearDownClass = classmethod(ServerTest.tearDownClass.__func__)
    req = ServerTest.req
    def setUp(self):
        (Path(TMP) / "extensions.json").unlink(missing_ok=True)

    def ext(self, action, ext, write=True):
        st, body, _ = self.req("POST", "/api/extensions", json.dumps({"action": action, "id": ext}), write=write)
        return st, json.loads(body or b"{}")

    def page(self):
        return self.req("GET", "/", write=False)[1].decode()

    def test_catalog_lists_looks_and_ai(self):
        st, body, _ = self.req("GET", "/api/extensions", write=False)
        self.assertEqual(st, 200)
        exts = {x["id"]: x for x in json.loads(body)["extensions"]}
        self.assertEqual(set(exts), {"ai", "draw", "letterpress", "manuscript", "sync", "voice"})
        self.assertEqual(exts["manuscript"]["kind"], "look")
        self.assertEqual(exts["ai"]["kind"], "tool")
        self.assertFalse(any(x["installed"] for x in exts.values()))

    def test_install_and_remove(self):
        self.assertNotIn("/ext/manuscript/", self.page())
        self.assertEqual(self.req("GET", "/ext/manuscript/doc.css", write=False)[0], 404)
        st, body = self.ext("install", "manuscript")
        self.assertEqual(st, 200)
        self.assertEqual(body["extension"]["id"], "manuscript")
        self.assertTrue(next(x for x in body["extensions"] if x["id"] == "manuscript")["installed"])
        saved = json.loads((Path(TMP) / "extensions.json").read_text())
        self.assertEqual(saved["installed"]["manuscript"]["version"], "1.0.0")
        html = self.page()
        self.assertNotIn("/ext/manuscript/fonts/", html)        # typefaces are in the core now
        self.assertIn('href="/ext/manuscript/app.css"', html)
        self.assertNotIn("<!-- verso:extensions -->", html)
        data = html.split('id="versoExtensions">', 1)[1].split("</script>", 1)[0]
        self.assertEqual([m["id"] for m in json.loads(data)], ["manuscript"])
        for f in ("doc.css", "app.css"):
            st, _, headers = self.req("GET", "/ext/manuscript/" + f, write=False)
            self.assertEqual(st, 200, f)
            # a worker an add-on starts lives by the rules of its own file: nothing from elsewhere, nothing sent elsewhere
            self.assertEqual(headers.getheader("Content-Security-Policy"), "default-src 'none'; script-src 'self'; connect-src 'self'")
        self.assertEqual(self.req("GET", "/ext/letterpress/doc.css", write=False)[0], 404)
        self.assertEqual(self.ext("remove", "manuscript")[0], 200)
        self.assertNotIn("/ext/manuscript/", self.page())
        self.assertEqual(self.req("GET", "/ext/manuscript/doc.css", write=False)[0], 404)

    def test_tool_scripts_go_after_app_js(self):
        self.ext("install", "ai")
        html = self.page()
        self.assertIn('<script src="/ext/ai/ai.js" data-ext="ai"></script>', html)
        self.assertLess(html.index("/static/app.js"), html.index("/ext/ai/ai.js"))
        self.assertLess(html.index('id="versoExtensions"'), html.index("/static/theme-boot.js"))

    def test_refusals(self):
        self.assertEqual(self.ext("install", "manuscript", write=False)[0], 403)
        self.assertEqual(self.ext("install", "nope")[0], 404)
        for bad in ("../ai", "AI", "", 5):
            self.assertEqual(self.ext("install", bad)[0], 400, bad)
        self.assertEqual(self.ext("upgrade", "ai")[0], 400)
        self.ext("install", "manuscript")
        for bad in ("/ext/manuscript/../../server.py", "/ext/manuscript/%2E%2E/%2E%2E/server.py",
                    "/ext/..%2Fai/ai.js", "/ext/manuscript/missing.css"):
            self.assertIn(self.req("GET", bad, write=False)[0], (400, 404), bad)   # 400: dotted paths refused up front

    def test_corrupt_state_file(self):
        (Path(TMP) / "extensions.json").write_text("[1, 2]")
        self.assertEqual(server.load_installed(), {"installed": {}})
        self.assertEqual(self.ext("install", "letterpress")[0], 200)
        self.assertIn("letterpress", server.load_installed()["installed"])

    def test_removed_from_catalog_is_ignored(self):
        (Path(TMP) / "extensions.json").write_text(json.dumps({"installed": {"gone": {"version": "1"}}}))
        self.assertNotIn(b"/ext/gone/", self.req("GET", "/", write=False)[1])
        self.assertEqual(self.req("GET", "/ext/gone/x.css", write=False)[0], 404)


class SyncApiTest(unittest.TestCase):
    """The Sync add-on's server side: /api/sync talks to sync/agent.js (needs node on the host)."""
    setUpClass = classmethod(ServerTest.setUpClass.__func__)
    req = ServerTest.req

    @classmethod
    def tearDownClass(cls):
        (Path(TMP) / "extensions.json").unlink(missing_ok=True)
        server.CORE_PROC.stop()                   # stops the agent with the core
        ServerTest.tearDownClass.__func__(cls)

    def ext(self, action):
        return self.req("POST", "/api/extensions", json.dumps({"action": action, "id": "sync"}))[0]

    def sync(self, body=None, write=True):
        if body is None:
            st, data, _ = self.req("GET", "/api/sync", write=False)
        else:
            st, data, _ = self.req("POST", "/api/sync", json.dumps(body), headers={"Content-Type": "application/json"}, write=write)
        return st, json.loads(data or b"{}")

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_lifecycle(self):
        self.assertEqual(self.sync()[0], 404, "not installed yet")
        other = "A" * 52                 # a paired device, as pairing would have saved it
        (Path(TMP) / "sync").mkdir(exist_ok=True)
        (Path(TMP) / "sync" / "config.json").write_text(json.dumps({"devices": [{"id": other, "name": "Old name"}]}))
        self.assertEqual(self.ext("install"), 200)
        st, s = self.sync()
        self.assertEqual(st, 200)
        self.assertTrue(s["available"])
        self.assertEqual(len(s["me"]["id"]), 52)
        self.assertEqual(s["relay"]["url"], "ws://127.0.0.1:9")
        self.assertEqual([d["name"] for d in s["devices"]], ["Old name"])
        st, r = self.sync({"action": "setName", "name": "Test box <b>"})
        self.assertEqual(st, 200)
        self.assertEqual(r["result"]["me"]["name"], "Test box b", "markup characters are dropped")
        st, r = self.sync({"action": "renameDevice", "id": other, "name": "Work laptop"})
        self.assertEqual(st, 200, r)
        self.assertEqual([d["name"] for d in r["result"]["devices"]], ["Work laptop"])
        st, r = self.sync({"action": "remove", "id": other})
        self.assertEqual(st, 200, r)
        self.assertEqual(r["result"]["devices"], [])
        self.assertEqual(self.sync({"action": "rm -rf"})[0], 400)
        self.assertEqual(self.sync({"action": "join", "code": "nope"})[0], 400)
        self.assertNotEqual(self.sync({"action": "pause"}, write=False)[0], 200, "writes need X-Verso")
        key = Path(TMP) / "sync" / "device.key"
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        # the sync folder never goes into a backup
        st, data, _ = self.req("POST", "/api/backup", json.dumps({"media": True, "history": True}), headers={"Content-Type": "application/json"})
        self.assertEqual(st, 200)
        import io, zipfile
        self.assertFalse([n for n in zipfile.ZipFile(io.BytesIO(data)).namelist() if n.startswith("sync/")])
        self.assertEqual(self.ext("remove"), 200)
        self.assertEqual(self.sync()[0], 404)
        owner = Path(TMP) / "sync" / "owner.json"     # the engine stopped: it gave the library up
        for _ in range(50):
            if not owner.exists():
                break
            time.sleep(0.1)
        self.assertFalse(owner.exists())


if __name__ == "__main__":
    unittest.main()


class LegacyMigrationTest(unittest.TestCase):
    """Verso was Plume: an old ~/Appdata/plume library with *.plume files must carry over."""

    def test_moves_library_and_renames_files(self):
        import subprocess  # nosec B404 - runs Verso's own core
        from unittest import mock
        home = Path(tempfile.mkdtemp())
        old = home / "Appdata" / "plume"
        for rel, text in (("docs/Note.plume", "title: Note"), ("trash/Gone (20261201-101010).plume", "x"),
                          ("history/Note/123-auto.plume", "old"), ("media/pic.png", "png")):
            (old / rel).parent.mkdir(parents=True, exist_ok=True)
            (old / rel).write_text(text)
        new = home / "Appdata" / "verso"
        env = {k: v for k, v in os.environ.items() if k != "VERSO_DATA"}
        try:
            with mock.patch.object(server, "DATA", new), mock.patch.object(server.Path, "home", return_value=home), \
                    mock.patch.dict(os.environ, env, clear=True):
                server.move_legacy_library()
                self.assertFalse(old.exists())
                self.assertTrue((new / "media" / "pic.png").exists())
                server.move_legacy_library()                 # running again changes nothing
                self.assertTrue(new.is_dir())
            # the core (started with --data, as server.py does) renames the old files
            store = str(Path(server.HERE) / "core" / "store.js")
            subprocess.run(["node", "-e", "const {Store}=require(process.argv[1]); new Store(process.argv[2])", store, str(new)], check=True)  # nosec B603 B607
            self.assertEqual((new / "docs" / "Note.verso").read_text(), "title: Note")
            self.assertTrue((new / "trash" / "Gone (20261201-101010).verso").exists())
            self.assertTrue((new / "history" / "Note" / "123-auto.verso").exists())
        finally:
            shutil.rmtree(home, ignore_errors=True)
