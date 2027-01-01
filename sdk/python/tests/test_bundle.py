"""Layout contracts. Actual desktop packages are exercised by test:desktop."""
from pathlib import Path, PurePosixPath, PureWindowsPath
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import unittest

from vibelogisim import SDKError, _display, _transport


class PlatformWheel(unittest.TestCase):
    def test_wheel_precedes_path_and_honors_explicit_binary(self):
        with TemporaryDirectory() as tmp:
            package = Path(tmp) / "安装 目录" / "vibelogisim"
            binary = package / "bin" / ("vibe-sdk.exe" if os.name == "nt" else "vibe-sdk")
            binary.parent.mkdir(parents=True)
            with patch.object(_transport, "__file__", str(package / "_transport.py")), \
                    patch.dict(os.environ, VIBE_SDK_BIN=""), \
                    patch("shutil.which", side_effect=AssertionError("unexpected PATH lookup")):
                with self.assertRaisesRegex(SDKError, "重新安装"):
                    _transport.executable()
                binary.touch()
                self.assertEqual(_transport.executable(), binary.resolve())
                override = str(Path(tmp) / "other")
                with patch.dict(os.environ, VIBE_SDK_BIN=override):
                    self.assertEqual(_transport.executable(), Path(override).resolve())


class DesktopBundle(unittest.TestCase):
    def test_launcher_uses_its_own_installation(self):
        locate = _transport.packaged_app
        with patch("sys.platform", "darwin"):
            root = PurePosixPath("/Applications/电路 'B'.app/Contents")
            self.assertEqual(locate(root / "Resources/workbench"), root / "MacOS/vibe-logisim-app")
        with patch("sys.platform", "linux"):
            root = PurePosixPath("/opt/a space/usr")
            self.assertEqual(locate(root / "lib/Vibe Logisim/workbench"), root / "bin/vibe-logisim-app")
            self.assertEqual(locate(root / "resources/workbench"), root / "vibe-logisim")
        with patch("sys.platform", "win32"), patch.object(
                PureWindowsPath, "is_file", return_value=False, create=True) as installed:
            base = PureWindowsPath(r"D:\应用与工具\Vibe Logisim")
            self.assertEqual(locate(base / "resources/workbench"), base / "vibe-logisim.exe")
            self.assertEqual(locate(base / "workbench"), base / "vibe-logisim-app.exe")
            installed.return_value = True
            self.assertEqual(locate(base / "resources/workbench"), base / "resources/vibe-logisim-app.exe")

    def test_plain_import_uses_own_bundle_for_file_and_desktop(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve() / "sample folder" / "resources" / "workbench"
            package = root / "sdk/python"
            (package / "display").mkdir(parents=True)
            with patch.object(_transport, "__file__", str(package / "vibelogisim/_transport.py")):
                with self.assertRaisesRegex(SDKError, "资源清单"):
                    _transport.bundled_host()
                (root / "product.json").write_text("{}")
                with self.assertRaisesRegex(SDKError, "桌面程序"):
                    _transport.bundled_host()
                app = _transport.packaged_app(root)
                app.parent.mkdir(parents=True, exist_ok=True)
                app.touch()
                for desktop, flag in [(False, "--sdk-stdio"), (True, "--workspace-stdio")]:
                    env = {}
                    self.assertEqual(_transport._backend(env, desktop), [str(app), flag])
                    self.assertEqual(env, {"VIBE_WORKBENCH_RESOURCES": str(root)})

    def test_overrides_do_not_mix_with_local_resources(self):
        with patch.object(_transport, "bundled_host", side_effect=AssertionError("unexpected detection")):
            env = {"VIBE_SDK_APP": "selected", "VIBE_WORKBENCH_RESOURCES": "its-resources"}
            self.assertEqual(_transport._backend(env, False), ["selected", "--sdk-stdio"])
            self.assertEqual(env["VIBE_WORKBENCH_RESOURCES"], "its-resources")
            with patch.dict(os.environ, VIBE_SDK_BIN="selected-bin"):
                env = {"VIBE_SDK_BIN": "selected-bin"}
                self.assertEqual(_transport._backend(env, False), [str(Path("selected-bin").resolve())])
                self.assertNotIn("VIBE_WORKBENCH_RESOURCES", env)

    def test_missing_bundled_node_does_not_start_a_different_runtime(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "sdk/python"
            parser = package / "display/studio/definition.ts"
            parser.parent.mkdir(parents=True)
            parser.touch()
            (root / "product.json").write_text("{}", encoding="utf-8")
            with patch.object(_display, "__file__", str(package / "vibelogisim/_display.py")), \
                    patch("shutil.which", side_effect=AssertionError("unexpected system runtime")):
                with self.assertRaisesRegex(SDKError, "内置 Node"):
                    _display.validate("{}")
