"""Keep the upstream tar records intact except for the two Maven build outputs."""

import gzip
from hashlib import sha256
import io
from pathlib import Path
import sys
import tarfile


def inventory(archive: tarfile.TarFile, members: list):
    for item in members:
        data = sha256(archive.extractfile(item).read()).digest() if item.isfile() else None
        yield item.get_info(), item.pax_headers, data


def bundle(source: Path, runtime: Path, output: Path) -> None:
    # The caller has already checked both downloads against runtime-lock.json.
    # Work on the archive stream, never a filesystem extraction: preserve modes,
    # names, symlinks and the Git commit even on a Windows build host.
    original = gzip.decompress(source.read_bytes())
    with tarfile.open(fileobj=io.BytesIO(original), mode="r:") as archive:
        members = archive.getmembers()
        root = members[0].name
        jar = f"{root}/Compiled/Logisim-ITA.jar"
        omitted = {jar, f"{root}/Compiled/Logisim-ITA.exe"}
        outputs = [m for m in members if m.name in omitted]
        if len(outputs) != 2 or {m.name for m in outputs if m.isfile()} != omitted:
            raise ValueError("Unexpected Logisim build outputs")
        if archive.extractfile(jar).read() != runtime.read_bytes():
            raise ValueError("Source archive does not match the packaged Logisim JAR")
        remaining = [m for m in members if m.name not in omitted]
        expected = list(inventory(archive, remaining))
        # tarfile supplies record boundaries including any extended headers.
        kept = bytearray(original[: members[0].offset])
        for index, member in enumerate(members):
            end = members[index + 1].offset if index + 1 < len(members) else archive.offset
            if member.name not in omitted:
                kept.extend(original[member.offset:end])
        kept.extend(original[archive.offset:])
        kept.extend(bytes(-len(kept) % tarfile.RECORDSIZE))

    output.write_bytes(gzip.compress(kept, compresslevel=9, mtime=0))
    with tarfile.open(output, "r:gz") as packaged:
        if list(inventory(packaged, packaged.getmembers())) != expected:
            raise ValueError("Unexpected contents in packaged Logisim source")


if __name__ == "__main__":
    bundle(*map(Path, sys.argv[1:]))
