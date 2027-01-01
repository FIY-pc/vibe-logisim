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
                raise SDKError("缺少内置 Java 编译器或 Logisim-ITA.jar，请检查完整安装目录。", code="BACKEND")
            return javac, ita
        ita = root / ".workbench-cache/Logisim-ITA.jar"
        if not ita.is_file():
            raise SDKError("找不到 Logisim-ITA.jar。开发仓请先运行 npm run setup。", code="BACKEND")
    else:
        supplied = os.environ.get("VIBE_LOGISIM_JAR")
        ita = Path(supplied) if supplied else Path(sys.prefix) / "share/vibelogisim/native/Logisim-ITA.jar"
        if not ita.is_absolute() or not ita.is_file():
            raise SDKError(
                "编译自定义元件需要 Logisim-ITA 2.16 和 JDK 17 或更高版本。"
                "请将 VIBE_LOGISIM_JAR 设为可信的 Logisim-ITA.jar 的完整路径。",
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
    raise SDKError("编译自定义元件需要 JDK 17 或更高版本，请设置 JAVA_HOME 或将 javac 加入 PATH。", code="BACKEND")


def _files(root, *, sources):
    """Collect only regular files. A Windows junction can be a directory, too."""
    def visit(path):
        info = path.lstat()
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (stat.S_ISREG(info.st_mode) and info.st_nlink > 1)):
            raise ValueError(f"请移除链接后再构建元件库：{path}")
        if stat.S_ISDIR(info.st_mode):
            for child in sorted(path.iterdir(), key=lambda p: p.name):
                if not child.name.startswith("."):
                    yield from visit(child)
            return
        if path == root or not stat.S_ISREG(info.st_mode):
            raise ValueError(f"请选择只含普通文件的目录：{path}")
        if sources and path.suffix != ".java":
            return
        relative = path.relative_to(root)
        name = relative.as_posix()
        # Archive names must also be safe to quote in javac's argument file.
        if any(ch in '"\\:*?<>|' or ord(ch) < 32 for ch in name):
            raise ValueError(f"请使用可跨平台读取的文件名：{name}")
        if not sources and (relative.parts[0].upper() == "META-INF"
                            or path.suffix.lower() in (".class", ".jar", ".java")):
            raise ValueError(f"请把代码和库移出资源目录：{name}")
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
        raise SDKError("元件库编译超时，请检查 Java 源码。", code="COMPILATION") from exc
    if result.returncode:
        reason = (result.stderr or result.stdout).strip()
        if "Check.java" in reason:
            reason = f"请检查入口 {library_class} 是否为公开的 Library 子类，且有公开无参构造函数。\n" + reason
        raise SDKError(f"元件库编译失败。\n{reason}", code="COMPILATION")
    probe = "vibelogisim/check/EntryCheck.class" if package else "EntryCheck.class"
    (classes / probe).unlink()
    if not (classes / (library_class.replace(".", "/") + ".class")).is_file():
        raise ValueError(f"源码中缺少入口类 {library_class}。")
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
        raise ValueError("请指定完整的库入口类名，例如 demo.MyLibrary。")
    if output.suffix.lower() != ".jar":
        raise ValueError("请为元件库指定 .jar 输出文件。")
    if os.path.lexists(output):
        raise FileExistsError(f"目标已存在，请换一个文件名：{output}")
    sources = _files(source, sources=True)
    if not sources:
        raise ValueError(f"源码目录中没有 .java 文件：{source}")
    assets = []
    if resources is not None:
        root = Path(resources)
        if output.resolve().is_relative_to(root.resolve()):
            raise ValueError("请将 JAR 输出到资源目录以外。")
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
        "components", help="离线编译自定义元件库，不执行元件代码",
        description="编译指定目录中的 Java 源码，生成新的 Logisim-ITA 元件库。示例见 vibelogisim guide components。")
    parser.add_argument("source", help="Java 源码目录")
    parser.add_argument("--library", required=True, help="入口类全名，例如 demo.MyLibrary")
    parser.add_argument("--resources", help="要打包的专用资源目录")
    parser.add_argument("-o", "--output", required=True, help="新建的 .jar 文件")
    parser.add_argument("--json", action="store_true")
    parser.set_defaults(handler=_run)


if __name__ == "__main__":
    from .__main__ import main
    raise SystemExit(main(["components", *sys.argv[1:]]))
