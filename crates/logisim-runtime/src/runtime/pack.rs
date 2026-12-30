//! Optional compatibility resources live in one directory under the installed
//! application. Never search projects, working directories or user profiles.
use super::{LEGACY_RUNTIME, display::DISPLAY};
use serde_json::Value;
use std::{fs, path::Path};
use vibe_circuit_document::digest;

pub(super) fn ready(dir: &Path, product: &Value) -> bool {
    let target = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "linux-x64",
        ("windows", "x86_64") => "win32-x64",
        _ => return false,
    };
    if product["platform"] != target || dir.is_symlink() {
        return false;
    }
    let file = dir.join("compatibility.json");
    if file.is_symlink() || !fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() < 1024 * 1024)
    {
        return false;
    }
    let Some(manifest) = fs::read(file)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
    else {
        return false;
    };
    if manifest["schema"] != 1
        || manifest["platform"] != target
        || manifest["version"] != env!("CARGO_PKG_VERSION")
    {
        return false;
    }
    let members = &manifest["members"];
    let Some(lock) =
        serde_json::from_str::<Value>(include_str!("../../../../config/runtime-lock.json")).ok()
    else {
        return false;
    };
    // The pack is installed as application code. Its manifest detects mixed
    // or incomplete installations, not authenticity. Only read fixed names
    // and the JAR hashes pinned in this binary, never a manifest path.
    let check = |name: &str, hash: bool| {
        let mut path = dir.to_owned();
        for part in name.split('/') {
            path.push(part);
            if path.is_symlink() {
                return false;
            }
        }
        let Ok(meta) = fs::metadata(&path) else {
            return false;
        };
        let member = &members[name];
        if !meta.is_file() || meta.len() == 0 || Some(meta.len()) != member["size"].as_u64() {
            return false;
        }
        !hash
            || (meta.len() <= 16 * 1024 * 1024
                && fs::read(path).is_ok_and(|bytes| member["sha256"] == digest(&bytes)))
    };
    for (artifact, file) in [
        ("logisim.jar", "Logisim-ITA.jar"),
        ("logisim-2.15", LEGACY_RUNTIME),
    ] {
        let Some(id) = lock["artifacts"][artifact]["sha256"].as_str() else {
            return false;
        };
        let jar = format!("native/{file}");
        if members[&jar]["sha256"] != id
            || !check(&jar, true)
            || !check(&format!("native/classes/{id}.jar"), true)
            || !check(&format!("native/classes/{id}.catalog.xml"), true)
        {
            return false;
        }
    }
    let (java, libs) = if cfg!(windows) {
        (
            "bin/java.exe",
            ["bin/java.dll", "bin/jli.dll", "bin/server/jvm.dll"],
        )
    } else {
        (
            "bin/java",
            ["lib/libjava.so", "lib/libjli.so", "lib/server/libjvm.so"],
        )
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if !fs::metadata(dir.join("runtimes/java").join(java))
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
        {
            return false;
        }
    }
    // Avoid reading the entire Java module image on every Rust-only start.
    check(DISPLAY, true)
        && check(&format!("runtimes/java/{java}"), true)
        && libs
            .into_iter()
            .chain(["lib/modules", "legal/java.base/LICENSE"])
            .all(|p| check(&format!("runtimes/java/{p}"), false))
        && check("third-party/logisim/source.tar.gz", false)
        && check("THIRD_PARTY.md", false)
        && check("LICENSE", false)
}
