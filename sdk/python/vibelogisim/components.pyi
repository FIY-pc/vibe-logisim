import argparse
from os import PathLike
from pathlib import Path

def build_jar(
    source: str | PathLike[str],
    library_class: str,
    output: str | PathLike[str],
    *,
    resources: str | PathLike[str] | None = None,
) -> Path: ...
def add_command(commands: argparse._SubParsersAction[argparse.ArgumentParser]) -> None: ...
