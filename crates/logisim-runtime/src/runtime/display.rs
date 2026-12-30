//! Only the plugin is fixed. The exporting host still builds every circuit
//! and dependency in the recipient's copy from the current draft.
use super::{Launcher, Policy, Result, RuntimeKind, Value, digest, java_path};
use std::{fs, path::Path, time::Duration};
use tokio::process::Command;

pub(super) const DISPLAY: &str = "native/vibe-display.jar";
const INVALID: &str = "图片扩展缺失或不完整，请重新安装应用或配套的兼容包。";

impl Launcher {
    /// None selects the development/custom-runtime compiler. A damaged
    /// packaged extension must never be copied into another user's project.
    pub fn precompiled_display(&self, version: Option<&str>) -> Result<Option<Vec<u8>>> {
        let facts = self.facts();
        let (runtime, kind) = facts.runtime_for_version(version)?;
        let root = facts.root();
        let companion = facts.0.policy == Policy::Companion;
        if !companion && facts.0.policy != Policy::Automatic {
            return Ok(None);
        }
        let manifest = if companion {
            "compatibility.json"
        } else {
            "product.json"
        };
        let info: Value =
            serde_json::from_slice(&fs::read(root.join(manifest)).map_err(|_| INVALID)?)
                .map_err(|_| INVALID)?;
        let expected = if companion {
            &info["members"][DISPLAY]["sha256"]
        } else {
            // An in-place replacement is a custom runtime too. Older resource
            // trees have no display entry and include the full compiler data.
            let member = match kind {
                RuntimeKind::Current => "logisim",
                RuntimeKind::Legacy => "logisimLegacy",
            };
            if info[member]["sha256"] != digest(&fs::read(runtime).map_err(|_| INVALID)?)
                || (info["displayJarSha256"].is_null()
                    && root.join("runtimes/java/lib/ct.sym").is_file())
            {
                return Ok(None);
            }
            &info["displayJarSha256"]
        };
        let path = root.join(DISPLAY);
        if !fs::symlink_metadata(&path)
            .is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= 1024 * 1024)
        {
            return Err(INVALID.into());
        }
        let bytes = fs::read(path).map_err(|_| INVALID)?;
        if expected != &digest(&bytes) {
            return Err(INVALID.into());
        }
        Ok(Some(bytes))
    }

    /// Resolve availability without starting a JVM when the information dialog opens.
    pub fn can_export_display(&self, version: Option<&str>) -> bool {
        match self.precompiled_display(version) {
            Ok(Some(_)) => return true,
            Err(_) => return false,
            Ok(None) => {}
        }
        let javac = self.java_executable("javac");
        if javac.is_absolute() {
            return javac.is_file();
        }
        std::env::var_os("PATH")
            .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(&javac).is_file()))
    }

    fn display_compiler(&self, version: Option<&str>, scratch: &Path) -> Result<Command> {
        let (runtime, _) = self.facts().runtime_for_version(version)?;
        let javac = self.java_executable("javac");
        let mut compiler = Command::new(&javac);
        // Only the linked compiler lacks historical API signatures. Packaging
        // checks this exact source with --release 8 against both pinned JARs.
        // A custom runtime can expose a different Logisim API, so compile
        // against that runtime instead of handing out the pinned classes.
        if javac.is_absolute()
            && !self
                .facts()
                .root()
                .join("runtimes/java/lib/ct.sym")
                .is_file()
        {
            compiler.args(["-source", "8", "-target", "8"]);
        } else {
            compiler.args(["--release", "8"]);
        }
        compiler
            .args(["-J-Xmx256m", "-proc:none", "-encoding", "UTF-8", "-cp"])
            .arg(java_path(&runtime))
            .arg("-d")
            .arg(java_path(scratch))
            .arg(java_path(&scratch.join("PictureLibrary.java")))
            .kill_on_drop(true);
        #[cfg(windows)]
        compiler.creation_flags(super::CREATE_NO_WINDOW);
        Ok(compiler)
    }

    /// Build only the standalone display, never project code or the editor
    /// bridge. The caller owns an empty scratch directory for this export.
    pub async fn compile_display(&self, version: Option<&str>, scratch: &Path) -> Result<()> {
        let mut compiler = self.display_compiler(version, scratch)?;
        fs::write(
            scratch.join("PictureLibrary.java"),
            include_bytes!("../../java/extensions/PictureLibrary.java"),
        )
        .map_err(|e| e.to_string())?;
        let output = tokio::time::timeout(Duration::from_secs(45), compiler.output())
            .await
            .map_err(|_| "图片扩展编译超时")?
            .map_err(|e| format!("无法启动图片扩展编译器：{e}"))?;
        if !output.status.success() {
            return Err("无法编译图片扩展，请检查 Java 编译器和 Logisim 运行时。".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RuntimeFacts;
    use serde_json::json;

    #[test]
    fn packaged_display_works_without_javac_and_rechecks_bytes_before_export() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let runtime = root.join("native/Logisim-ITA.jar");
        let legacy = root.join("native").join(crate::LEGACY_RUNTIME);
        fs::create_dir(root.join("native")).unwrap();
        fs::write(&runtime, b"runtime").unwrap();
        fs::write(&legacy, b"legacy").unwrap();
        let display = root.join(DISPLAY);
        fs::write(&display, b"display").unwrap();
        for policy in [Policy::Automatic, Policy::Companion] {
            let (manifest, value) = match policy {
                Policy::Automatic => (
                    "product.json",
                    json!({
                        "logisim": {"sha256":digest(b"runtime")},
                        "logisimLegacy": {"sha256":digest(b"legacy")},
                        "displayJarSha256":digest(b"display")
                    }),
                ),
                _ => (
                    "compatibility.json",
                    json!({
                        "members": {(DISPLAY): {"sha256":digest(b"display")}}
                    }),
                ),
            };
            fs::write(root.join(manifest), value.to_string()).unwrap();
            let launch = Launcher::new(
                RuntimeFacts::configured(root.to_owned(), None, policy),
                root.join("state"),
            );
            assert!(launch.can_export_display(None));
            assert_eq!(
                launch.precompiled_display(None).unwrap().unwrap(),
                b"display"
            );
            if policy == Policy::Automatic {
                let old = Some("2.15.0.2.exe");
                let current = Some("2.16.2.2.jar");
                for (version, expected) in [(old, &legacy), (current, &runtime)] {
                    let command = launch.display_compiler(version, root).unwrap();
                    let mut args = command.as_std().get_args();
                    assert!(args.any(|arg| arg == "-cp"));
                    assert_eq!(args.next(), Some(java_path(expected).as_os_str()));
                }
                assert!(launch.precompiled_display(old).unwrap().is_some());
                fs::write(&legacy, b"custom").unwrap();
                assert!(launch.precompiled_display(old).unwrap().is_none());
                assert!(launch.precompiled_display(current).unwrap().is_some());
                fs::write(&legacy, b"legacy").unwrap();
                fs::write(&runtime, b"custom").unwrap();
                assert!(launch.precompiled_display(old).unwrap().is_some());
                assert!(launch.precompiled_display(current).unwrap().is_none());
                fs::write(&runtime, b"runtime").unwrap();
            }
            fs::write(&display, b"changed").unwrap();
            assert!(!launch.can_export_display(None));
            assert!(launch.precompiled_display(None).is_err());
            fs::remove_file(&display).unwrap();
            assert!(launch.precompiled_display(None).is_err());
            fs::write(&display, b"display").unwrap();
        }
        fs::write(&runtime, b"custom").unwrap();
        for facts in [
            RuntimeFacts::configured(root.to_owned(), None, Policy::Automatic),
            RuntimeFacts::new(root.to_owned(), Some(runtime)),
        ] {
            let launch = Launcher::new(facts, root.join("state"));
            assert!(launch.precompiled_display(None).unwrap().is_none());
        }
        let launch = Launcher::new(
            RuntimeFacts::standalone(root.to_owned()),
            root.join("state"),
        );
        assert!(!launch.can_export_display(None));
    }
}
