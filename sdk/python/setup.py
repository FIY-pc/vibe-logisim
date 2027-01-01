"""Add the native service to platform wheels. Editable installs use the checkout."""
import os
from pathlib import Path
import platform
import shutil
import sys

from setuptools import Distribution, setup
from setuptools.command.bdist_wheel import bdist_wheel
from setuptools.command.build_py import build_py


class PlatformDistribution(Distribution):
    def has_ext_modules(self):
        # An executable belongs in platlib, even though it doesn't link libpython.
        return True


class SDKWheel(bdist_wheel):
    def get_tag(self):
        # A universal Python interpreter can build a single-architecture binary.
        if sys.platform == "darwin":
            target = os.environ["MACOSX_DEPLOYMENT_TARGET"].replace(".", "_")
            return "py3", "none", f"macosx_{target}_{platform.machine()}"
        return "py3", "none", super().get_tag()[2]


class SDKFiles(build_py):
    def run(self):
        super().run()
        root = Path(__file__).resolve().parents[2]
        package = Path(self.build_lib) / "vibelogisim"

        def include(source, destination):
            path = package / destination
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, path)
            return path

        name = "vibe-sdk.exe" if sys.platform == "win32" else "vibe-sdk"
        include(binary, Path("bin") / name).chmod(0o755)
        # Optional features use the same sources as a development install.
        # No JRE, Logisim JAR, Node installation or desktop resources are required.
        java = root / "crates/logisim-runtime/java"
        for directory in (java / "native", java / "observer/src"):
            for file in sorted(directory.rglob("*.java")):
                include(file, Path("native/src") / file.relative_to(directory))
        for name in ("screenLayout.ts", "studio/definition.ts", "studio/formula.ts", "studio/text.ts"):
            include(root / "apps/workbench/src/display" / name, Path("display") / name)
        # Mirror the relative links between the guides and their specifications.
        # Package-relative resources also work under pip --user and --target.
        docs = Path("_docs")
        for directory, files in self.distribution.data_files:
            target = Path(directory).relative_to("share/vibelogisim")
            for file in files:
                include(file, docs / target / Path(file).name)
        self.distribution.data_files = []
        for file in ("apps/workbench/src/display/studio/README.md",
                     "apps/workbench/src-tauri/src/external/protocol.md"):
            include(root / file, docs / file)


if binary := os.environ.get("VIBE_SDK_WHEEL_BINARY"):
    setup(distclass=PlatformDistribution, cmdclass={"bdist_wheel": SDKWheel, "build_py": SDKFiles})
else:
    # sdk/python/install.py installs its chosen debug/release service separately.
    setup()
