"""Discover optional native readers through the SDK used by the tests."""
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

from vibelogisim import Project, SDKError


@lru_cache(maxsize=1)
def _legacy_available():
    with TemporaryDirectory() as temp:
        path = Path(temp) / "probe.circ"
        path.write_text("""<project source="2.15.0.2.exe" version="1.0">
            <lib desc="#Wiring" name="0"/><main name="main"/>
            <circuit name="main"><comp lib="0" name="Pin" loc="(100,100)">
            <a name="label" val="A"/></comp></circuit></project>""", encoding="utf-8")
        try:
            with Project.open(path) as p, p.simulate(engine="compatibility"):
                return True
        except SDKError as error:
            if "VIBE_LOGISIM_LEGACY_JAR" in str(error):
                return False
            raise


def installed(version):
    return not version.startswith("2.15.") or _legacy_available()


def readers(*versions):
    return [version for version in versions if installed(version)]
