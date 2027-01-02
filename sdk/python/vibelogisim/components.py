"""Build a Logisim-ITA component library from Java sources without running it."""
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .errors import SDKError


def _toolchain():
    package = Path(__file__).resolve().parents[1]
    compiler = "javac.exe" if os.name == "nt" else "javac"
    if package.name == "python" and package.parent.name == "sdk":
        root = package.parents[1]
        if (root / "product.json").is_file() or (package / "display").is_dir():
            javac = root / "runtimes/java/bin" / compiler
            ita = root / "native/Logisim-ITA.jar"
            if not javac.is_file() or not ita.is_file():
                raise SDKError("Missing bundled Java compiler or Logisim-ITA.jar. Check the desktop installation.", code="BACKEND")
            return javac, ita
        ita = root / ".workbench-cache/Logisim-ITA.jar"
        if not ita.is_file():
            raise SDKError("Logisim-ITA.jar not found. Run npm run setup in the source checkout.", code="BACKEND")
    else:
        supplied = os.environ.get("VIBE_LOGISIM_JAR")
        ita = Path(supplied) if supplied else Path(sys.prefix) / "share/vibelogisim/native/Logisim-ITA.jar"
        if not ita.is_absolute() or not ita.is_file():
            raise SDKError(
                "Building custom components requires Logisim-ITA 2.16 and JDK 17 or later. "
                "Set VIBE_LOGISIM_JAR to the absolute path of a trusted Logisim-ITA.jar.",
                code="BACKEND",
            )
    # The desktop ships its own JDK. Never search the current project for a compiler.
    folders = [Path(p) for p in os.get_exec_path()]
    if home := os.environ.get("JAVA_HOME"):
        folders.insert(0, Path(home) / "bin")
    for folder in folders:
        javac = folder / compiler
        if folder.is_absolute() and javac.is_file() and os.access(javac, os.X_OK):
            return javac, ita
    raise SDKError("Install JDK 17 or later. Set JAVA_HOME or add javac to PATH.", code="BACKEND")


def _files(root, *, sources):
    """Collect only regular files. A Windows junction can be a directory, too."""
    def visit(path):
        info = path.lstat()
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (stat.S_ISREG(info.st_mode) and info.st_nlink > 1)):
            raise ValueError(f"Remove the link at {path} before building the library.")
        if stat.S_ISDIR(info.st_mode):
            for child in sorted(path.iterdir(), key=lambda p: p.name):
                if not child.name.startswith("."):
                    yield from visit(child)
            return
        if path == root or not stat.S_ISREG(info.st_mode):
            raise ValueError(f"Expected a directory of regular files. Check {path}.")
        if sources and path.suffix != ".java":
            return
        relative = path.relative_to(root)
        name = relative.as_posix()
        # Archive names must also be safe to quote in javac's argument file.
        if any(ch in '"\\:*?<>|' or ord(ch) < 32 for ch in name):
            raise ValueError(f"Choose a portable file name for {name}.")
        if not sources and (relative.parts[0].upper() == "META-INF"
                            or path.suffix.lower() in (".class", ".jar", ".java")):
            raise ValueError(f"Move code and libraries out of the resources directory. Check {name}.")
        yield name, path

    return list(visit(root))


def _compile(work, sources, library_class):
    javac, ita = _toolchain()
    # Work with an explicit source list and a single classpath entry. This also
    # handles installation paths containing spaces or a classpath separator.
    shutil.copyfile(ita, work / "ita.jar")
    names = []
    for name, file in sources:
        dest = work / "src" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, dest)
        names.append('"src/' + name + '"')
    (work / "sources.txt").write_text("\n".join(names), encoding="utf-8")
    # Type-check the construction that ITA will perform. Never load the new
    # classes or invoke their constructors here, and leave this probe out of the JAR.
    package = "package vibelogisim.check; " if "." in library_class else ""
    (work / "Check.java").write_text(
        package + "final class EntryCheck { com.cburch.logisim.tools.Library make() throws Throwable { "
        + f"return new {library_class}(); }} }}\n", encoding="utf-8")
    classes = work / "classes"
    classes.mkdir()
    env = os.environ.copy()
    for key in ("JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "JDK_JAVAC_OPTIONS", "CLASSPATH"):
        env.pop(key, None)
    # The offline JDK omits ct.sym. Match ITA's Java 8 bytecode without --release.
    command = [javac, "-J-Dfile.encoding=UTF-8", "-encoding", "UTF-8", "-proc:none", "-implicit:none",
               "-source", "8", "-target", "8", "-Xlint:-options", "-classpath", "ita.jar",
               "-sourcepath", "classes", "-d", "classes", "@sources.txt", "Check.java"]
    try:
        result = subprocess.run(command, cwd=work, env=env, capture_output=True, timeout=90,
                                text=True, encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired as exc:
        raise SDKError("Compilation timed out. Check the Java sources.", code="COMPILATION") from exc
    if result.returncode:
        reason = (result.stderr or result.stdout).strip()
        if "Check.java" in reason:
            reason = f"Check that {library_class} is a public Library subclass with a public no-argument constructor.\n" + reason
        raise SDKError(f"The component library did not compile.\n{reason}", code="COMPILATION")
    probe = "vibelogisim/check/EntryCheck.class" if package else "EntryCheck.class"
    (classes / probe).unlink()
    if not (classes / (library_class.replace(".", "/") + ".class")).is_file():
        raise ValueError(f"The source tree is missing the entry class {library_class}.")
    return [(p.relative_to(classes).as_posix(), p) for p in classes.rglob("*.class")]


def _manifest(library_class):
    # Manifest attributes fold on bytes. Continuation lines begin with a space.
    line = ("Library-Class: " + library_class).encode("utf-8")
    wrapped = b"\r\n ".join(line[i:i + 70] for i in range(0, len(line), 70))
    return b"Manifest-Version: 1.0\r\n" + wrapped + b"\r\n\r\n"


def _entry(name):
    # ZipInfo defaults to a fixed timestamp. Fix the creator and mode across OSes too.
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    entry.compress_type = ZIP_DEFLATED
    return entry


def build_jar(source, library_class: str, output, *, resources=None) -> Path:
    """Compile a Java source directory and optional resource tree into a new ITA JAR."""
    source, output = Path(source), Path(output)
    if not all(part.replace("$", "_").isidentifier() for part in library_class.split(".")):
        raise ValueError("Specify the fully qualified entry class, such as demo.MyLibrary.")
    if output.suffix.lower() != ".jar":
        raise ValueError("Choose a .jar file for the component library.")
    if os.path.lexists(output):
        raise FileExistsError(f"{output} already exists. Choose another file name.")
    sources = _files(source, sources=True)
    if not sources:
        raise ValueError(f"No .java files found in {source}.")
    assets = []
    if resources is not None:
        root = Path(resources)
        if output.resolve().is_relative_to(root.resolve()):
            raise ValueError("Save the JAR outside the resources directory.")
        assets = _files(root, sources=False)
    with TemporaryDirectory(prefix="vibe-components-") as folder:
        work = Path(folder)
        classes = _compile(work, sources, library_class)
        with ZipFile(work / "library.jar", "x") as jar:
            jar.writestr(_entry("META-INF/MANIFEST.MF"), _manifest(library_class))
            for name, path in sorted(classes + assets):
                with path.open("rb") as src, jar.open(_entry(name), "w") as dest:
                    shutil.copyfileobj(src, dest)
        output.parent.mkdir(parents=True, exist_ok=True)
        with (work / "library.jar").open("rb") as src, output.open("xb") as dest:
            try:
                shutil.copyfileobj(src, dest)
                dest.flush()
            except BaseException:
                dest.close()
                output.unlink()
                raise
    return output


def _run(args):
    output = build_jar(args.source, args.library, args.output, resources=args.resources)
    if args.json:
        print(json.dumps({"path": str(output), "libraryClass": args.library}, ensure_ascii=False))
    else:
        print(f"{output}  {args.library}")


def add_command(commands):
    parser = commands.add_parser(
        "components", help="Build a Logisim-ITA library from Java sources",
        description="Compile a library offline without running its code. See vibelogisim guide components.")
    parser.add_argument("source", help="Directory containing Java source files")
    parser.add_argument("--library", required=True, help="Fully qualified entry class, such as demo.MyLibrary")
    parser.add_argument("--resources", help="Directory of resources to include in the library")
    parser.add_argument("-o", "--output", required=True, help="Path for a new .jar file")
    parser.add_argument("--json", action="store_true", help="Print the output path and library class as JSON")
    parser.set_defaults(handler=_run)


if __name__ == "__main__":
    from .__main__ import main
    raise SystemExit(main(["components", *sys.argv[1:]]))
