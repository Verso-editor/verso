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
