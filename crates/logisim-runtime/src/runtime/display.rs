//! Only the plugin is fixed. The exporting host still builds every circuit
//! and dependency in the recipient's copy from the current draft.
use super::{Launcher, Policy, Result, Value, digest, java_path};
use std::{fs, path::Path, time::Duration};
use tokio::process::Command;

pub(super) const DISPLAY: &str = "native/vibe-display.jar";
const INVALID: &str = "图片扩展缺失或不完整，请重新安装应用或配套的兼容包。";

impl Launcher {
    /// None selects the development/custom-runtime compiler. A damaged
    /// packaged extension must never be copied into another user's project.
    pub fn precompiled_display(&self) -> Result<Option<Vec<u8>>> {
        let facts = self.facts();
        let runtime = facts.runtime()?;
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
            if info["logisim"]["sha256"] != digest(&fs::read(runtime).map_err(|_| INVALID)?)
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
    pub fn can_export_display(&self) -> bool {
        match self.precompiled_display() {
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

    /// Build only the standalone display, never project code or the editor
    /// bridge. The caller owns an empty scratch directory for this export.
    pub async fn compile_display(&self, scratch: &Path) -> Result<()> {
        let source = scratch.join("PictureLibrary.java");
        std::fs::write(
            &source,
            include_bytes!("../../java/extensions/PictureLibrary.java"),
        )
        .map_err(|e| e.to_string())?;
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
            .arg(java_path(&self.facts().runtime()?))
            .arg("-d")
            .arg(java_path(scratch))
            .arg(java_path(&source))
            .kill_on_drop(true);
        #[cfg(windows)]
        compiler.creation_flags(super::CREATE_NO_WINDOW);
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
        fs::create_dir(root.join("native")).unwrap();
        fs::write(&runtime, b"runtime").unwrap();
        let display = root.join(DISPLAY);
        fs::write(&display, b"display").unwrap();
        for policy in [Policy::Automatic, Policy::Companion] {
            let (manifest, value) = match policy {
                Policy::Automatic => (
                    "product.json",
                    json!({
                        "logisim": {"sha256":digest(b"runtime")},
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
            assert!(launch.can_export_display());
            assert_eq!(launch.precompiled_display().unwrap().unwrap(), b"display");
            fs::write(&display, b"changed").unwrap();
            assert!(!launch.can_export_display());
            assert!(launch.precompiled_display().is_err());
            fs::remove_file(&display).unwrap();
            assert!(launch.precompiled_display().is_err());
            fs::write(&display, b"display").unwrap();
        }
        fs::write(&runtime, b"custom").unwrap();
        for facts in [
            RuntimeFacts::configured(root.to_owned(), None, Policy::Automatic),
            RuntimeFacts::new(root.to_owned(), Some(runtime)),
        ] {
            let launch = Launcher::new(facts, root.join("state"));
            assert!(launch.precompiled_display().unwrap().is_none());
        }
        let launch = Launcher::new(
            RuntimeFacts::standalone(root.to_owned()),
            root.join("state"),
        );
        assert!(!launch.can_export_display());
    }
}
