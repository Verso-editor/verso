"""tools/deps.py: which newer version it takes, and that a download which is not what it should be stops it. No network."""
import base64
import datetime
import hashlib
import io
import json
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import deps  # noqa: E402

NOW = datetime.datetime(2026, 12, 22, 12, tzinfo=datetime.timezone.utc)
OLD, FRESH = "2026-12-10T00:00:00.000Z", "2026-12-21T00:00:00.000Z"


def lock(**v):
    return json.dumps({"packages": {"": {}, **{f"node_modules/{k}": {"version": x} for k, x in v.items()}}})


class Deps(unittest.TestCase):
    def test_takes_the_newest_that_is_old_enough_and_the_same_major(self):
        out = {"45.8.2": OLD, "45.9.0": FRESH, "45.10.0-beta.1": OLD, "46.0.0": OLD, "45.7.0": OLD}
        self.assertEqual(deps.newest("45.7.0", out, NOW), "45.8.2")
        self.assertEqual(deps.newest("45.7.0", out, NOW, same_major=False), "46.0.0")
        self.assertEqual(deps.newest("45.9.0", out, NOW), "45.9.0")           # never back to an older one
        self.assertEqual(deps.newest("9.0.0", {"9.10.0": OLD, "9.9.0": OLD}, NOW), "9.10.0")

    def test_a_fix_taken_by_hand_is_not_taken_back(self):
        self.assertTrue(deps.went_back(lock(tar="8.1.12"), lock(tar="8.1.10")))
        self.assertFalse(deps.went_back(lock(tar="8.1.10", gone="1.0.0"), lock(tar="8.1.12", new="1.0.0")))

    def test_the_wheel_the_container_installs(self):
        f = [{"filename": n, "yanked": False} for n in (
            "x-1-cp313-cp313-manylinux_2_28_x86_64.whl", "x-1-cp313-cp313-manylinux_2_34_x86_64.whl", "x-1-cp313-cp313-manylinux_2_99_x86_64.whl",
            "x-1-cp313-cp313-musllinux_1_2_x86_64.whl", "x-1-cp313-cp313-manylinux_2_34_aarch64.whl", "x-1.tar.gz")]
        self.assertEqual(deps.wheel(f)["filename"], "x-1-cp313-cp313-manylinux_2_34_x86_64.whl")
        self.assertIsNone(deps.wheel(f[3:]))
        self.assertEqual(deps.wheel([{"filename": "s-1-py3-none-any.whl", "yanked": False}])["filename"], "s-1-py3-none-any.whl")
        self.assertIsNone(deps.wheel([{"filename": "s-1-py3-none-any.whl", "yanked": True}]))

    def test_a_download_that_was_changed_is_refused(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as t:
            m = tarfile.TarInfo("package/a.txt")
            m.size = 2
            t.addfile(m, io.BytesIO(b"hi"))
        good = "sha512-" + base64.b64encode(hashlib.sha512(buf.getvalue()).digest()).decode()
        for integrity, ok in ((good, True), ("sha512-" + "A" * 86 + "==", False)):
            answers = [json.dumps({"dist": {"integrity": integrity, "tarball": "https://x/y.tgz"}}).encode(), buf.getvalue()]
            with mock.patch.object(deps, "get", side_effect=lambda *a, **k: (answers.pop(0), {})):
                if ok:
                    self.assertEqual(deps.npm_package("x", "1.0.0")[0], {"a.txt": b"hi"})
                else:
                    with self.assertRaises(SystemExit):
                        deps.npm_package("x", "1.0.0")

    def test_pdfjs_keeps_only_its_own_files_and_notices_a_missing_one(self):
        files = {f + ("one.bin" if f.endswith("/") else ""): b"x" for f in deps.PDFJS_FILES.values()}
        self.assertEqual(set(deps.pdfjs_files({**files, "cmaps/../../evil": b"", "web/viewer.js": b""})),
                         {t + ("one.bin" if t.endswith("/") else "") for t in deps.PDFJS_FILES})
        del files["legacy/build/pdf.min.mjs"]
        self.assertIsNone(deps.pdfjs_files(files))

    def test_an_old_speech_engine_is_a_persons_work(self):
        later = NOW + datetime.timedelta(days=200)
        for now, tag, told in ((NOW, "v9.0.0", 0), (later, "v9.0.0", 1), (later, "v1.0.0", 0), (later, "nightly", 0)):
            with mock.patch.object(deps, "get_json", return_value={"tag_name": tag}):
                said = deps.whisper(ROOT, now, True)
            self.assertEqual([x.startswith("BY HAND: ") for x in said], [True] * told, (now, tag))

    def test_no_answer_about_the_speech_engine_does_not_stop_the_rest(self):
        with mock.patch.object(deps, "get_json", side_effect=deps.urllib.error.HTTPError("x", 403, "rate limit", {}, None)):
            said = deps.whisper(ROOT, NOW + datetime.timedelta(days=200), True)
        self.assertTrue(said[0].startswith("BY HAND: "), said)

    def test_the_files_it_edits_still_look_the_way_it_expects(self):
        pins = [x for x in (ROOT / "requirements.txt").read_text().splitlines() if x and not x.startswith("#")]
        self.assertTrue(pins and all(deps.re.fullmatch(r"[\w-]+==\S+ --hash=sha256:[0-9a-f]{64}", x) for x in pins))
        froms = [x for x in (ROOT / "Containerfile").read_text().splitlines() if x.startswith("FROM")]
        self.assertTrue(all(deps.re.search(r"docker\.io/library/[\w-]+:[\w.-]+@sha256:[0-9a-f]{64}", x) for x in froms), froms)
        self.assertRegex((ROOT / deps.PDFJS / "README.txt").read_text(), r"pdfjs-dist \d+\.\d+\.\d+ [\s\S]*sha512 +\S{88}")
        pkg = json.loads((ROOT / "desktop/package.json").read_text())["devDependencies"]
        self.assertTrue(all(deps.number(v) for v in pkg.values()), pkg)
        with tempfile.TemporaryDirectory() as d, self.assertRaises(SystemExit):
            deps.get("http://example.org/" + d)


if __name__ == "__main__":
    unittest.main()


class Release(unittest.TestCase):
    """A version with only newer libraries: made by release(), and proof() lets nothing else through to the public."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.old, self.new = Path(tmp.name) / "old", Path(tmp.name) / "new"
        for name in ("Containerfile", "requirements.txt", "CHANGELOG.md", "static/index.html", "desktop/package.json", "desktop/package-lock.json", "server.py"):
            (self.old / name).parent.mkdir(parents=True, exist_ok=True)
            (self.old / name).write_bytes((ROOT / name).read_bytes())
        deps.shutil.copytree(ROOT / deps.PDFJS, self.old / deps.PDFJS)
        deps.shutil.copytree(self.old, self.new)
        self.was = json.loads((self.old / "desktop/package.json").read_text())["version"]
        self.to = deps.release(self.new, ["Electron 1.0.0 -> 1.0.1", "BY HAND: not this", ""], "2026-12-30")

    def change(self, name, was, now, root=None):
        p = (root or self.new) / name
        text = p.read_text()
        self.assertRegex(text, was)
        p.write_text(deps.re.sub(was, now, text, count=1))

    def refused(self, why):
        with self.assertRaises(SystemExit) as e:
            deps.proof(self.old, self.new)
        self.assertIn(why, str(e.exception))

    def test_the_next_version_stands_everywhere_and_in_the_changelog(self):
        self.assertEqual(deps.number(self.to), (*deps.number(self.was)[:2], deps.number(self.was)[2] + 1))
        lock_file = json.loads((self.new / "desktop/package-lock.json").read_text())
        self.assertEqual([lock_file["version"], lock_file["packages"][""]["version"]], [self.to, self.to])
        self.assertIn(f'<meta name="verso-version" content="{self.to}">', (self.new / "static/index.html").read_text())
        log = (self.new / "CHANGELOG.md").read_text()
        self.assertLess(log.index(f"## {self.to} - 2026-12-30\n"), log.index(f"## {self.was} - "))
        self.assertIn("Electron 1.0.0 to 1.0.1", log)
        self.assertNotIn("BY HAND", log)

    def test_newer_libraries_are_let_through(self):
        self.change("Containerfile", "@sha256:[0-9a-f]{64}", "@sha256:" + "a" * 64)
        self.change("requirements.txt", r"==\S+ --hash=sha256:[0-9a-f]{64}", "==99.1 --hash=sha256:" + "b" * 64)
        with mock.patch.object(deps, "get_json", side_effect=AssertionError("nothing new in the lock file: nothing to ask")):
            self.assertEqual(deps.proof(self.old, self.new), ["Containerfile", "desktop/package-lock.json", "requirements.txt"])

    def test_a_newer_electron_has_the_hash_npm_gives(self):
        have = json.loads((self.new / "desktop/package.json").read_text())["devDependencies"]["electron"]
        to = have.rpartition(".")[0] + ".999"
        for name in ("desktop/package.json", "desktop/package-lock.json"):
            p = self.new / name
            text = p.read_text().replace(f'"electron": "{have}"', f'"electron": "{to}"').replace(f"electron-{have}.tgz", f"electron-{to}.tgz")
            p.write_text(text)
        p = self.new / "desktop/package-lock.json"
        d = json.loads(p.read_text())
        d["packages"]["node_modules/electron"].update(version=to, integrity="sha512-new")
        p.write_text(json.dumps(d))
        with mock.patch.object(deps, "get_json", return_value={"dist": {"integrity": "sha512-new"}}):
            self.assertIn("desktop/package-lock.json", deps.proof(self.old, self.new))
        with mock.patch.object(deps, "get_json", return_value={"dist": {"integrity": "sha512-other"}}):
            self.refused("package-lock.json: more changed")

    def test_without_a_new_version_the_page_and_the_changelog_stay_as_they_are(self):
        for name in ("static/index.html", "desktop/package.json", "desktop/package-lock.json"):
            (self.new / name).write_bytes((self.old / name).read_bytes())
        self.refused("CHANGELOG.md")
        (self.new / "CHANGELOG.md").write_bytes((self.old / "CHANGELOG.md").read_bytes())
        self.change("Containerfile", "@sha256:[0-9a-f]{64}", "@sha256:" + "a" * 64)
        self.assertEqual(deps.proof(self.old, self.new), ["Containerfile"])
        self.change("static/index.html", "</body>", "<script></script></body>")
        self.refused("index.html")

    def test_anything_else_is_refused(self):
        for name, was, now, why in (
                ("server.py", "import", "import  ", "not a library"),
                ("Containerfile", "FROM", "RUN true\nFROM", "more changed"),
                ("requirements.txt", "^", "# a note\n", "more changed"),
                ("desktop/package.json", '"main"', '"mian"', "more changed"),
                ("desktop/package.json", r'"electron": "[0-9]+', '"electron": "99', "more changed"),            # a new major version
                ("desktop/package.json", r'"electron": "([0-9]+)[0-9.]+"', r'"electron": "\1.0.0"', "more changed"),   # back
                ("requirements.txt", "==[0-9]+", "==0", "more changed"),
                ("desktop/package-lock.json", "https://registry.npmjs.org/", "https://example.com/", "more changed"),
                ("desktop/package-lock.json", r"https://registry.npmjs.org/[^\"]+", "https://registry.npmjs.org/other/-/other-1.0.0.tgz", "more changed"),
                ("desktop/package-lock.json", '"integrity": "sha512-[^"]+",', r'\g<0> "note": "private",', "more changed"),
                ("desktop/package-lock.json", '"integrity": "sha512-....', '"integrity": "sha512-AAAA', "more changed"),
                ("static/index.html", "</body>", "<script></script></body>", "more changed"),
                ("CHANGELOG.md", "# Changelog", "# Changes", "more changed")):
            with self.subTest(name):
                kept = (self.new / name).read_bytes()
                self.change(name, was, now)
                self.refused(why)
                (self.new / name).write_bytes(kept)
        (self.new / "notes.txt").write_text("private")
        self.refused("new or gone")

    def test_the_version_goes_up_one_step(self):
        self.change("desktop/package.json", f'"version": "{self.to}"', '"version": "9.0.0"')
        self.refused("not one step up")

    def test_pdfjs_must_be_mozillas(self):
        self.change(deps.PDFJS + "/README.txt", r"pdfjs-dist ([0-9]+)[0-9.]+", r"pdfjs-dist \1.999.0")
        package = {}
        for to, frm in deps.PDFJS_FILES.items():
            for p in (self.new / deps.PDFJS / to).iterdir() if to.endswith("/") else [self.new / deps.PDFJS / to]:
                package[frm + p.name if to.endswith("/") else frm] = p.read_bytes()
        with mock.patch.object(deps, "npm_package", return_value=(package, "")):
            self.assertIn(deps.PDFJS + "/pdf.min.js", deps.proof(self.old, self.new))
            (self.new / deps.PDFJS / "pdf.min.js").write_text("something else")
            self.refused("not the one in Mozilla's package")
