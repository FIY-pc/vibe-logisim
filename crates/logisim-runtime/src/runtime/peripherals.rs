//! Standalone ITA copies use one fixed library. Never search the circuit's
//! libraries, user-selected runtime, working directory or PATH for a JAR.
use super::{Launcher, Policy, Result, RuntimeKind, Value, digest, java_path};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

pub(super) const LIBRARY: &str = "native/vibe-peripherals.jar";
const WHEEL_MANIFEST: &str = "native/peripherals.json";
const INVALID: &str = "原版外设库缺失或不完整，请重新安装应用或对应的兼容包。";
const BUILD_FAILED: &str = "无法构建原版外设库，请检查开发环境的 JDK 和 Logisim 2.16。";
const MANIFEST: &str =
    "Manifest-Version: 1.0\r\nLibrary-Class: vibe.peripherals.PeripheralLibrary\r\n\r\n";

fn read_file(path: &Path) -> Result<Vec<u8>> {
    if !fs::symlink_metadata(path)
        .is_ok_and(|m| m.is_file() && (1..=1024 * 1024).contains(&m.len()))
    {
        return Err(INVALID.into());
    }
    fs::read(path).map_err(|_| INVALID.into())
}

fn installed(root: &Path, manifest: &str) -> Result<Vec<u8>> {
    if root.join("native").is_symlink() {
        return Err(INVALID.into());
    }
    let info: Value =
        serde_json::from_slice(&read_file(&root.join(manifest))?).map_err(|_| INVALID)?;
    if info["schema"] != 1 {
        return Err(INVALID.into());
    }
    let expected = match manifest {
        "compatibility.json" => &info["members"][LIBRARY]["sha256"],
        "product.json" if info["builtinEditor"] != true => return Err(INVALID.into()),
        "product.json" | WHEEL_MANIFEST
            if info["logisim"]["sha256"] == RuntimeKind::Current.sha256() =>
        {
            &info["peripheralsJarSha256"]
        }
        _ => return Err(INVALID.into()),
    };
    let bytes = read_file(&root.join(LIBRARY))?;
    if expected != &digest(&bytes) {
        return Err(INVALID.into());
    }
    Ok(bytes)
}

impl Launcher {
    /// Only legacy mouse pins on a subcircuit need the original reader.
    /// A wheel can use an explicit reader with exactly the pinned digest.
    pub fn peripheral_reader(&self) -> Result<crate::Native> {
        let facts = self.facts();
        if let Some(reason) = facts.disabled() {
            return Err(reason.into());
        }
        let root = facts.root();
        if facts.0.policy == Policy::Compatibility && root.join(WHEEL_MANIFEST).is_file() {
            let reader = facts.runtime()?;
            if super::known_reader(&reader) != Some(RuntimeKind::Current) {
                return Err(
                    "核对旧版鼠标引脚需要原版 Logisim-ITA 2.16，请检查 VIBE_LOGISIM_JAR。".into(),
                );
            }
            return Ok(crate::Native::with_launcher(self.clone()));
        }
        let dir = if facts.0.policy == Policy::Compatibility && !root.join("product.json").exists()
        {
            ".workbench-cache"
        } else {
            "native"
        };
        let reader = root.join(dir).join("Logisim-ITA.jar");
        if super::known_reader(&reader) != Some(RuntimeKind::Current) {
            return Err("需要随附的 Logisim-ITA 2.16 才能核对鼠标引脚".into());
        }
        Ok(if facts.runtime().as_ref() == Ok(&reader) {
            crate::Native::with_launcher(self.clone())
        } else {
            crate::Native::new(root.to_owned(), self.state().to_owned(), Some(reader))
        })
    }

    /// The host can still export the editable project when this is unavailable.
    pub async fn peripherals_jar(&self) -> Result<Vec<u8>> {
        let facts = self.facts();
        let root = facts.root();
        match facts.0.policy {
            Policy::Companion => installed(root, "compatibility.json"),
            Policy::Automatic => installed(root, "product.json"),
            // A runtime override changes reader policy but does not supply a library.
            Policy::Compatibility if root.join("product.json").exists() => {
                installed(root, "product.json")
            }
            Policy::Compatibility
                if root.join(WHEEL_MANIFEST).exists() || root.join(LIBRARY).exists() =>
            {
                installed(root, WHEEL_MANIFEST)
                    .map_err(|_| "原版外设库缺失或不完整，请重新安装 vibelogisim。".into())
            }
            Policy::Compatibility => self.development_library().await,
            _ => Err(INVALID.into()),
        }
    }

    async fn development_library(&self) -> Result<Vec<u8>> {
        let root = self.facts().root();
        let java = root.join("crates/logisim-runtime/java");
        let extensions = java.join("extensions");
        let license = read_file(&root.join("LICENSE")).map_err(|_| BUILD_FAILED)?;
        let guide =
            read_file(&extensions.join("peripherals-build.txt")).map_err(|_| BUILD_FAILED)?;
        let mut sources = Vec::new();
        let mut key = String::from(RuntimeKind::Current.sha256());
        key.push_str(&digest(&license));
        key.push_str(&digest(&guide));
        for name in [
            "Artwork",
            "Formula",
            "InputSurface",
            "Inputs",
            "Panel",
            "Vram",
            "VramPanel",
            "PeripheralLibrary",
        ] {
            let file = format!("{name}.java");
            let dir = if name == "Vram" {
                java.join("native/vibe/peripherals")
            } else {
                extensions.join("peripherals")
            };
            let bytes = read_file(&dir.join(&file)).map_err(|_| BUILD_FAILED)?;
            key.push_str(&digest(&bytes));
            sources.push((format!("META-INF/src/{file}"), bytes));
        }
        // Share concurrent exports, invalidate on source edits, and never
        // distribute a JAR read from a mutable disk cache.
        let mut cache = self.0.peripherals.lock().await;
        if let Some((revision, bytes)) = &*cache
            && revision == &key
        {
            return Ok(bytes.clone());
        }
        let jar = root.join(".workbench-cache/Logisim-ITA.jar");
        if super::known_reader(&jar) != Some(RuntimeKind::Current) {
            return Err(BUILD_FAILED.into());
        }
        let scratch = self
            .state()
            .join("java")
            .join(format!("peripherals-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&scratch).map_err(|_| BUILD_FAILED)?;
        let scratch = Scratch(scratch);
        let meta = scratch.0.join("META-INF");
        fs::create_dir_all(meta.join("src")).map_err(|_| BUILD_FAILED)?;
        fs::write(meta.join("LICENSE"), license).map_err(|_| BUILD_FAILED)?;
        fs::write(meta.join("BUILD.txt"), guide).map_err(|_| BUILD_FAILED)?;
        for (name, bytes) in &sources {
            fs::write(scratch.0.join(name), bytes).map_err(|_| BUILD_FAILED)?;
        }
        fs::write(scratch.0.join("library.mf"), MANIFEST).map_err(|_| BUILD_FAILED)?;
        let mut compile = Command::new(self.java_executable("javac"));
        compile
            .args([
                "-J-Xmx256m",
                "-proc:none",
                "--release",
                "8",
                "-encoding",
                "UTF-8",
                "-cp",
            ])
            .arg(java_path(&jar.canonicalize().map_err(|_| BUILD_FAILED)?))
            .args(["-d", "classes"])
            .args(sources.iter().map(|(name, _)| name));
        scratch.run(compile).await?;
        let mut archive = Command::new(self.java_executable("jar"));
        archive.args([
            "--create",
            "--file",
            "vibe-peripherals.jar",
            "--manifest",
            "library.mf",
            "-C",
            "classes",
            ".",
            "META-INF",
        ]);
        scratch.run(archive).await?;
        let bytes = read_file(&scratch.0.join("vibe-peripherals.jar"))?;
        *cache = Some((key, bytes.clone()));
        Ok(bytes)
    }
}

struct Scratch(PathBuf);

impl Scratch {
    async fn run(&self, mut command: Command) -> Result<()> {
        command.current_dir(&self.0).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(super::CREATE_NO_WINDOW);
        let output = tokio::time::timeout(Duration::from_secs(45), command.output())
            .await
            .map_err(|_| BUILD_FAILED)?
            .map_err(|_| BUILD_FAILED)?;
        if !output.status.success() {
            return Err(BUILD_FAILED.into());
        }
        Ok(())
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RuntimeFacts;
    use serde_json::json;

    #[tokio::test]
    async fn every_export_rechecks_the_installed_library_and_ignores_user_jars() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("native")).unwrap();
        let supplied = root.join("custom.jar");
        fs::write(&supplied, b"custom").unwrap();
        let file = root.join(LIBRARY);
        for policy in [Policy::Automatic, Policy::Compatibility, Policy::Companion] {
            let (name, info) = if policy == Policy::Companion {
                (
                    "compatibility.json",
                    json!({
                        "schema": 1,
                        "members": {(LIBRARY): {"sha256": digest(b"fixed")}}
                    }),
                )
            } else {
                (
                    "product.json",
                    json!({
                        "schema": 1, "builtinEditor": true,
                        "logisim": {"sha256": RuntimeKind::Current.sha256()},
                        "peripheralsJarSha256": digest(b"fixed")
                    }),
                )
            };
            fs::write(root.join(name), info.to_string()).unwrap();
            let selected = (policy == Policy::Compatibility).then(|| supplied.clone());
            let facts = RuntimeFacts::configured(root.to_owned(), selected, policy);
            let launcher = Launcher::new(facts, root.join("state"));
            fs::write(&file, b"fixed").unwrap();
            assert_eq!(launcher.peripherals_jar().await.unwrap(), b"fixed");
            fs::write(&file, b"other").unwrap();
            assert!(launcher.peripherals_jar().await.is_err());
            fs::remove_file(&file).unwrap();
            assert!(launcher.peripherals_jar().await.is_err());
        }
        fs::write(&file, b"fixed").unwrap();
        let light = Launcher::new(
            RuntimeFacts::standalone(root.to_owned()),
            root.join("state"),
        );
        assert!(light.peripherals_jar().await.is_err());
    }

    #[tokio::test]
    async fn wheel_exports_only_the_verified_library_without_a_reader() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("native")).unwrap();
        let jar = root.join(LIBRARY);
        let manifest = root.join(WHEEL_MANIFEST);
        let info = json!({
            "schema": 1, "logisim": {"sha256": RuntimeKind::Current.sha256()},
            "peripheralsJarSha256": digest(b"fixed")
        });
        let supplied = root.join("other.jar");
        fs::write(&supplied, b"not the API").unwrap();
        let launcher = Launcher::new(
            RuntimeFacts::configured(root.to_owned(), Some(supplied), Policy::Compatibility),
            root.join("state"),
        );
        fs::write(&jar, b"fixed").unwrap();
        assert!(launcher.peripherals_jar().await.is_err());
        fs::write(&manifest, info.to_string()).unwrap();
        assert_eq!(launcher.peripherals_jar().await.unwrap(), b"fixed");
        assert!(launcher.peripheral_reader().is_err());
        fs::write(&jar, b"changed").unwrap();
        assert!(launcher.peripherals_jar().await.is_err());
        fs::remove_file(&jar).unwrap();
        assert!(launcher.peripherals_jar().await.is_err());
        #[cfg(unix)]
        {
            let outside = root.join("external.jar");
            fs::write(&outside, b"fixed").unwrap();
            std::os::unix::fs::symlink(&outside, &jar).unwrap();
            assert!(launcher.peripherals_jar().await.is_err());
            fs::remove_file(&jar).unwrap();
        }
        fs::write(&jar, b"fixed").unwrap();
        let mut stale = info;
        stale["logisim"]["sha256"] = json!(digest(b"another API"));
        fs::write(&manifest, stale.to_string()).unwrap();
        assert!(launcher.peripherals_jar().await.is_err());
    }

    #[tokio::test]
    #[ignore = "requires npm run setup and a JDK"]
    async fn development_build_uses_the_pinned_api_and_caches_by_source() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("工作区 A");
        let source = Path::new("crates/logisim-runtime/java/extensions/peripherals");
        fs::create_dir_all(root.join(source)).unwrap();
        let memory = "crates/logisim-runtime/java/native/vibe/peripherals/Vram.java";
        fs::create_dir_all(root.join(memory).parent().unwrap()).unwrap();
        fs::copy(repo.join(memory), root.join(memory)).unwrap();
        let guide = "crates/logisim-runtime/java/extensions/peripherals-build.txt";
        for file in ["LICENSE", guide] {
            fs::copy(repo.join(file), root.join(file)).unwrap();
        }
        fs::write(
            root.join(source).join("Extra.java"),
            "not part of the library",
        )
        .unwrap();
        for entry in fs::read_dir(repo.join(source)).unwrap() {
            let entry = entry.unwrap();
            fs::copy(entry.path(), root.join(source).join(entry.file_name())).unwrap();
        }
        let runtime = Path::new(".workbench-cache/Logisim-ITA.jar");
        fs::create_dir(root.join(".workbench-cache")).unwrap();
        let custom = root.join("custom.jar");
        fs::write(&custom, b"not the Logisim API").unwrap();
        let launch = Launcher::new(
            RuntimeFacts::new(root.clone(), Some(custom)),
            root.join("state"),
        );
        assert!(launch.peripherals_jar().await.is_err());
        assert!(launch.peripheral_reader().is_err());
        fs::copy(repo.join(runtime), root.join(runtime)).unwrap();
        assert_eq!(
            launch
                .peripheral_reader()
                .unwrap()
                .facts()
                .runtime()
                .unwrap(),
            root.join(runtime)
        );
        assert!(
            Launcher::new(RuntimeFacts::standalone(root.clone()), root.join("state"))
                .peripheral_reader()
                .is_err()
        );
        let (first, another) = tokio::join!(launch.peripherals_jar(), launch.peripherals_jar());
        let bytes = first.unwrap();
        assert!(bytes.starts_with(b"PK"));
        assert_eq!(bytes, another.unwrap());
        let contains = |name: &str| bytes.windows(name.len()).any(|n| n == name.as_bytes());
        for name in [
            "vibe/peripherals/PeripheralLibrary.class",
            "META-INF/src/PeripheralLibrary.java",
            "vibe/peripherals/Vram.class",
            "vibe/peripherals/VramPanel.class",
            "META-INF/src/Vram.java",
            "META-INF/src/VramPanel.java",
            "META-INF/BUILD.txt",
            "META-INF/LICENSE",
        ] {
            assert!(contains(name), "{name}");
        }
        assert!(!contains("Extra.java"));
        fs::remove_file(root.join(runtime)).unwrap();
        assert_eq!(bytes, launch.peripherals_jar().await.unwrap());
        fs::write(root.join(guide), b"changed").unwrap();
        assert!(launch.peripherals_jar().await.is_err());
        fs::copy(repo.join(guide), root.join(guide)).unwrap();
        fs::write(root.join(source).join("Panel.java"), b"changed").unwrap();
        assert!(launch.peripherals_jar().await.is_err());
        assert_eq!(
            fs::read_dir(launch.state().join("java")).unwrap().count(),
            0
        );
    }
}
