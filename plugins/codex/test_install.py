"""Exercise the installer in temporary user and application directories."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class LocalSkill(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.home = self.root / "工作 区"
        self.home.mkdir()
        self.env = {**os.environ, "HOME": str(self.home), "USERPROFILE": str(self.home),
                    "CODEX_HOME": str(self.home / "客户端")}
        self.skill = Path(self.env["CODEX_HOME"]) / "skills/vibe-logisim"
        self.launcher = self.skill / "scripts/vibe.py"
        self.package = self.root / "本机's 安装"
        self.package.mkdir()
        self.plugin = self.package / "plugins/codex"
        source = Path(__file__).resolve().parent
        shutil.copytree(source / "skills", self.plugin / "skills")
        shutil.copyfile(source / "install.py", self.plugin / "install.py")
        sdk = self.package / "sdk/python"
        sdk.mkdir(parents=True)
        library = source.parents[1] / "sdk/python"
        for pattern in ("*.md", "vibe.py", "vibelogisim/*.py", "examples/*.py"):
            for path in library.glob(pattern):
                dest = sdk / path.relative_to(library)
                dest.parent.mkdir(exist_ok=True)
                shutil.copyfile(path, dest)

    def call(self, script, *args, code=0):
        proc = subprocess.run([sys.executable, "-I", "-B", "-S", script, *args], cwd=self.home,
                              env=self.env, capture_output=True, timeout=15)
        self.assertEqual(proc.returncode, code, proc.stderr)
        return proc.stdout

    def installer(self, *args, code=0):
        self.call(self.plugin / "install.py", *args, code=code)

    def test_desktop_check_is_read_only(self):
        def check(*args, code=0):
            return self.call(self.plugin / "install.py", "--machine", *args, code=code).strip()

        self.assertEqual(check("--status"), b"missing")
        self.assertFalse(self.skill.parent.exists())
        self.assertEqual(check(), b"installed")
        self.assertEqual(check("--status"), b"installed")
        moved = self.package.rename(self.root / "moved")
        self.plugin = moved / "plugins/codex"
        self.assertEqual(check("--status"), b"update")
        self.call(self.launcher, "guide", code=2)
        self.assertEqual(check(), b"installed")
        self.call(self.launcher, "guide")
        self.assertEqual(check("--remove"), b"missing")
        self.assertFalse(self.skill.exists())
        self.skill.mkdir()
        self.assertEqual(check("--status", code=2), b"conflict")
        self.assertEqual(check(code=2), b"conflict")

    def test_connect_disconnect_and_new_installation(self):
        self.installer()
        marker = self.skill / ".vibe-connection"
        self.assertFalse(marker.exists())
        self.installer("--connect")
        first = marker.read_bytes()
        self.installer("--connect")
        self.assertEqual(marker.read_bytes(), first)
        self.installer("--disconnect")
        self.assertFalse(self.skill.exists())
        self.installer("--connect")
        self.assertNotEqual(marker.read_bytes(), first)
        moved = self.package.rename(self.root / "new")
        self.plugin = moved / "plugins/codex"
        self.installer("--disconnect", code=2)
        self.assertTrue(marker.exists())
        self.installer("--connect", code=2)
        self.installer("--connect", "--switch-installation")
        self.assertIn(str(moved), json.loads((self.skill / ".vibe-logisim.json").read_text())["entry"])
        self.launcher.write_text("mine")
        self.installer("--disconnect", code=2)
        self.assertEqual(self.launcher.read_text(), "mine")

    def test_in_place_update_preserves_grant_and_local_edits(self):
        self.installer("--connect")
        marker = self.skill / ".vibe-connection"
        first = marker.read_bytes()
        installed = self.skill / "SKILL.md"
        old = installed.read_bytes()
        source = self.plugin / "skills/vibe-logisim/SKILL.md"
        source.write_bytes(old + b"\nnew features\n")
        status = self.call(self.plugin / "install.py", "--machine", "--status")
        self.assertEqual(status.strip(), b"update")
        self.assertEqual(installed.read_bytes(), old)
        self.installer("--connect")
        self.assertEqual(installed.read_bytes(), source.read_bytes())
        self.assertEqual(marker.read_bytes(), first)
        self.installer("--connect")
        self.assertEqual(marker.read_bytes(), first)
        installed.write_text("mine", encoding="utf-8")
        self.installer("--connect", code=2)
        self.assertEqual(marker.read_bytes(), first)
        self.assertEqual(installed.read_text(encoding="utf-8"), "mine")
        # Desktop revokes before asking the installer to clean up.
        marker.unlink()
        self.installer("--disconnect", code=2)
        self.assertFalse(marker.exists())
        self.assertEqual(installed.read_text(encoding="utf-8"), "mine")

    def test_switch_requires_explicit_consent_and_revokes_old_grant(self):
        other = shutil.copytree(self.package, self.root / "另一份安装") / "plugins/codex/install.py"
        self.assertEqual(self.call(other, "--machine", "--status").strip(), b"missing")
        self.installer("--connect")
        marker = self.skill / ".vibe-connection"
        first = marker.read_bytes()
        record = self.skill / ".vibe-logisim.json"
        original = record.read_bytes()
        for args in ((), ("--connect",), ("--disconnect",), ("--remove",)):
            self.assertEqual(self.call(other, "--machine", *args, code=2).strip(), b"elsewhere")
            self.assertEqual(marker.read_bytes(), first)
            self.assertEqual(record.read_bytes(), original)
        self.call(other, "--connect", "--switch-installation")
        second = marker.read_bytes()
        self.assertNotEqual(first, second)
        self.assertNotEqual(record.read_bytes(), original)
        self.installer("--disconnect", code=2)
        self.assertEqual(marker.read_bytes(), second)
        self.installer("--connect", "--switch-installation")
        self.assertNotIn(marker.read_bytes(), (first, second))
        self.assertEqual(record.read_bytes(), original)
        self.launcher.write_text("private changes", encoding="utf-8")
        self.call(other, "--connect", "--switch-installation", code=2)
        self.assertEqual(self.launcher.read_text(encoding="utf-8"), "private changes")
        self.assertEqual(record.read_bytes(), original)

    def test_relocate_update_and_remove(self):
        self.installer()
        self.installer()
        self.assertIn("ACCESS_DENIED", (self.skill / "SKILL.md").read_text(encoding="utf-8"))
        # A local module in the assignment must not shadow the bundled SDK.
        (self.home / "vibelogisim.py").write_text("raise RuntimeError()")
        self.assertIn("README", json.loads(self.call(self.launcher, "guide", "--json"))["guides"])
        script = self.home / "读取 设计.py"
        script.write_text("import sys\nfrom vibelogisim import Client, Project\n"
                          "with Client() as client: print(sys.argv[1])\n")
        guide = self.call(self.launcher, "guide", "desktop").decode("utf-8")
        self.assertIn("ACCESS_DENIED", guide)
        self.assertIn("client.location(", guide)
        self.assertIn("client.show(", guide)
        self.assertEqual(self.call(self.launcher, "run", script.name, "hello world").strip(), b"hello world")
        moved = self.package.rename(self.root / "new")
        self.call(self.launcher, "guide", code=2)
        self.plugin = moved / "plugins/codex"
        self.installer()
        self.call(self.launcher, "guide")
        self.installer("--remove")
        self.installer("--remove")
        self.assertFalse(self.skill.exists())

    def test_preserve_foreign_skill_and_user_changes(self):
        self.skill.mkdir(parents=True)
        user = self.skill / "SKILL.md"
        user.write_text("mine")
        self.installer(code=2)
        self.installer("--remove", code=2)
        self.assertEqual(user.read_text(), "mine")
        user.unlink()
        self.skill.rmdir()
        self.installer()
        self.launcher.write_text("mine")
        self.installer(code=2)
        self.installer("--remove", code=2)
        self.assertEqual(self.launcher.read_text(), "mine")

    def test_invalid_owner_cannot_be_replaced_by_switch(self):
        self.installer("--connect")
        record = self.skill / ".vibe-logisim.json"
        marker = self.skill / ".vibe-connection"
        grant = marker.read_bytes()
        data = json.loads(record.read_text(encoding="utf-8"))
        for owner in (None, "relative/path"):
            data["entry"] = owner
            record.write_text(json.dumps(data), encoding="utf-8")
            result = self.call(self.plugin / "install.py", "--machine", "--connect",
                               "--switch-installation", code=2)
            self.assertEqual(result.strip(), b"conflict")
            self.assertEqual(marker.read_bytes(), grant)
            self.assertEqual(json.loads(record.read_text(encoding="utf-8")), data)

    @unittest.skipIf(os.name == "nt", "Creating symlinks can require elevated access.")
    def test_do_not_follow_a_skill_link(self):
        self.installer()
        original = self.skill.rename(self.home / "other")
        self.skill.symlink_to(original, target_is_directory=True)
        self.installer("--remove", code=2)
        self.assertTrue((original / "SKILL.md").is_file())

    def test_custom_directory(self):
        base = self.home / "skills"
        self.installer("--dest", base)
        self.assertFalse(self.skill.exists())
        self.assertTrue((base / "vibe-logisim/SKILL.md").is_file())
        self.installer("--dest", base, "--remove")
        self.assertEqual(list(base.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
