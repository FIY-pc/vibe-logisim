use super::{PythonEntry, programs::Settings, require_main};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, sync::Mutex, time::timeout};
use uuid::Uuid;
use vibe_workbench_host::Host;

/// One installation owns the integration at a time. The identifier is scoped
/// to the local OS account, not proof of the identity of a particular process.
#[derive(Clone, PartialEq)]
pub(super) struct Connection {
    marker: PathBuf,
    id: Uuid,
}

fn skill_dir() -> Option<PathBuf> {
    let home = env::var_os("CODEX_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|h| h.join(".codex")))?;
    home.is_absolute().then(|| home.join("skills/vibe-logisim"))
}

enum Installation {
    Off,
    Elsewhere,
    Here { binding: Connection, outdated: bool },
}

impl Installation {
    fn inspect(dir: &Path, entry: &Path) -> Self {
        let Some((binding, owner)) = Connection::read(dir) else {
            return Self::Off;
        };
        // A move can leave the recorded owner missing. The old grant still
        // belongs to a different installation until the user switches.
        if !owner
            .canonicalize()
            .is_ok_and(|path| entry.canonicalize().is_ok_and(|p| p == path))
        {
            return Self::Elsewhere;
        }
        Self::Here {
            binding,
            outdated: !matches_bundle(dir, entry),
        }
    }

    fn status(&self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Elsewhere => "elsewhere",
            Self::Here {
                outdated: false, ..
            } => "connected",
            Self::Here { outdated: true, .. } => "outdated",
        }
    }

    fn binding(&self) -> Option<&Connection> {
        match self {
            Self::Here { binding, .. } => Some(binding),
            _ => None,
        }
    }
}

// Startup and focus checks must never run Python or write to the skill.
// Compare actual files so that an in-place upgrade can be offered even
// when the installation path is unchanged. Only the installer may replace
// files, after checking them against the original installation record.
fn matches_bundle(dir: &Path, entry: &Path) -> bool {
    let Some(root) = entry.ancestors().nth(3) else {
        return false;
    };
    let source = root.join("plugins/codex/skills/vibe-logisim");
    for folder in ["agents", "scripts"] {
        if !dir
            .join(folder)
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_dir())
        {
            return false;
        }
    }
    ["SKILL.md", "agents/openai.yaml", "scripts/vibe.py"]
        .iter()
        .all(|name| {
            let installed = dir.join(name);
            let Ok(expected) = fs::read(source.join(name)) else {
                return false;
            };
            installed
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() == expected.len() as u64)
                && fs::read(installed).is_ok_and(|data| data == expected)
        })
}

impl Connection {
    fn read(dir: &Path) -> Option<(Self, PathBuf)> {
        if !dir.symlink_metadata().ok()?.is_dir() {
            return None;
        }
        let marker = dir.join(".vibe-connection");
        let record = dir.join(".vibe-logisim.json");
        if !marker.symlink_metadata().ok()?.is_file() || !record.symlink_metadata().ok()?.is_file()
        {
            return None;
        }
        let record: serde_json::Value = serde_json::from_slice(&fs::read(record).ok()?).ok()?;
        let owner = PathBuf::from(record["entry"].as_str()?);
        if !owner.is_absolute() {
            return None;
        }
        let id = fs::read_to_string(&marker).ok()?.parse().ok()?;
        Some((Self { marker, id }, owner))
    }

    pub(super) fn permits(&self, value: &serde_json::Value) -> bool {
        let Some(id) = value.as_str() else {
            return false;
        };
        id == self.id.to_string() && fs::read_to_string(&self.marker).is_ok_and(|s| s == id)
    }

    fn revoke(&self) -> Result<(), &'static str> {
        if self.permits(&serde_json::json!(self.id)) {
            fs::remove_file(&self.marker).map_err(|_| "无法断开 Codex，请检查目录权限。")?;
        }
        Ok(())
    }
}

const NO_PYTHON: &str = "请安装 Python 3.10 或更高版本。";
const NO_SKILL: &str = "当前安装缺少 Codex 集成文件。";
const ELSEWHERE: &str = "Codex 已连接到另一份安装。";

// Never run a command from the document or via the shell. In particular
// Windows' default executable search can include the current directory.
fn python() -> Option<Command> {
    let path = env::var_os("PATH").unwrap_or_default();
    let dirs = env::split_paths(&path);
    #[cfg(target_os = "macos")]
    let dirs = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(dirs);
    let cwd = env::current_dir().ok();
    let dirs: Vec<PathBuf> = dirs
        .filter(|p| p.is_absolute() && Some(p) != cwd.as_ref())
        .collect();
    #[cfg(windows)]
    let names = ["py.exe", "python.exe"];
    #[cfg(not(windows))]
    let names = ["python3"];
    for name in names {
        for dir in &dirs {
            let file = dir.join(name);
            if !file.is_file() {
                continue;
            }
            #[cfg(windows)]
            {
                let mut cmd = Command::new(file);
                cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
                if name == "py.exe" {
                    cmd.arg("-3").env_remove("PYLAUNCHER_ALLOW_INSTALL");
                }
                return Some(cmd);
            }
            #[cfg(not(windows))]
            {
                use std::os::unix::fs::PermissionsExt;
                if file
                    .metadata()
                    .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
                {
                    return Some(Command::new(file));
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn codex_connection(
    window: tauri::Window,
    entry: tauri::State<'_, PythonEntry>,
    host: tauri::State<'_, Host>,
    settings: tauri::State<'_, Settings>,
    enabled: Option<bool>,
    switch_installation: Option<bool>,
) -> Result<&'static str, &'static str> {
    require_main(&window)?;
    static BUSY: Mutex<()> = Mutex::const_new(());
    let _guard = BUSY.lock().await;
    let current = || match (skill_dir(), entry.0.as_deref()) {
        (Some(dir), Some(path)) => Installation::inspect(&dir, Path::new(path)),
        _ => Installation::Off,
    };
    let before = current();
    let previous = before.binding().cloned();
    let switch = switch_installation == Some(true);
    let after = match enabled {
        None => before,
        // Another window may have connected since the settings card appeared.
        Some(true) if matches!(before, Installation::Elsewhere) && !switch => before,
        Some(true) => {
            if skill_dir().is_none() {
                return Err("无法确定 Codex 目录，请检查安装位置。");
            }
            if let Err(error) = run_installer(&entry, true, switch).await
                && error != ELSEWHERE
            {
                return Err(error);
            }
            let updated = current();
            if matches!(updated, Installation::Off) {
                return Err("未能连接 Codex，请检查安装目录。");
            }
            updated
        }
        Some(false) => {
            // Revoke before attempting cleanup. Even a missing Python or a
            // user-edited skill must not leave active handles in other windows.
            if let Some(c) = before.binding() {
                c.revoke()?;
                settings.codex(&host, None)?;
                run_installer(&entry, false, false)
                    .await
                    .map_err(|_| "已断开连接。未能移除 Codex 中的入口，原文件已保留。")?;
            }
            current()
        }
    };
    if let Err(error) = settings.codex(&host, after.binding().cloned()) {
        if enabled == Some(true)
            && let Some(binding) = after.binding()
            && Some(binding) != previous.as_ref()
        {
            binding.revoke()?;
        }
        return Err(error);
    }
    Ok(after.status())
}

async fn run_installer(
    entry: &PythonEntry,
    connect: bool,
    switch: bool,
) -> Result<(), &'static str> {
    let root = Path::new(entry.0.as_deref().ok_or(NO_SKILL)?)
        .ancestors()
        .nth(3)
        .filter(|p| p.is_absolute())
        .ok_or(NO_SKILL)?;
    let script = root.join("plugins/codex/install.py");
    if !script.is_file()
        || !script
            .canonicalize()
            .is_ok_and(|path| path.starts_with(root))
    {
        return Err(NO_SKILL);
    }
    let mut cmd = python().ok_or(NO_PYTHON)?;
    cmd.current_dir(root)
        .args(["-I", "-B", "-S"])
        .arg(script)
        .arg("--machine")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    cmd.arg(if connect { "--connect" } else { "--disconnect" });
    if connect && switch {
        cmd.arg("--switch-installation");
    }
    let out = timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "连接操作超时，请重试。")?
        .map_err(|_| NO_PYTHON)?;
    match (
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).trim(),
    ) {
        (true, "installed") if connect => Ok(()),
        (true, "missing") if !connect => Ok(()),
        (false, "elsewhere") => Err(ELSEWHERE),
        (false, "conflict") => Err("Codex 中已有同名文件，已保留原文件。"),
        (false, "python") => Err(NO_PYTHON),
        (false, "permission") => Err("请检查 Codex 目录的访问权限。"),
        _ => Err("无法连接 Codex，请检查安装目录。"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn read_only_state_tracks_bundle_and_owner_without_replacing_the_grant() {
        let root = env::temp_dir().join(Uuid::new_v4().to_string());
        let skill = root.join("installed");
        let bundled = root.join("plugins/codex/skills/vibe-logisim");
        let entry = root.join("sdk/python/vibe.py");
        let other = root.join("other");
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        fs::write(&entry, "").unwrap();
        fs::write(&other, "").unwrap();
        let inspect = || Installation::inspect(&skill, &entry);
        assert_eq!(inspect().status(), "off");
        assert!(!skill.exists());
        for dir in [&skill, &bundled] {
            for file in ["SKILL.md", "agents/openai.yaml", "scripts/vibe.py"] {
                let path = dir.join(file);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, file).unwrap();
            }
        }
        let record = skill.join(".vibe-logisim.json");
        let marker = skill.join(".vibe-connection");
        fs::write(&record, json!({"entry": entry}).to_string()).unwrap();
        assert_eq!(inspect().status(), "off");
        let id = Uuid::new_v4();
        fs::write(&marker, id.to_string()).unwrap();
        assert_eq!(inspect().status(), "connected");
        let old = inspect().binding().unwrap().clone();
        let elsewhere = Installation::inspect(&skill, &other);
        assert_eq!(elsewhere.status(), "elsewhere");
        assert!(elsewhere.binding().is_none());
        fs::write(bundled.join("SKILL.md"), "new text").unwrap();
        assert_eq!(inspect().status(), "outdated");
        assert!(inspect().binding() == Some(&old));
        assert_eq!(
            fs::read_to_string(skill.join("SKILL.md")).unwrap(),
            "SKILL.md"
        );
        fs::write(skill.join("SKILL.md"), "new text").unwrap();
        assert_eq!(inspect().status(), "connected");
        fs::write(skill.join("scripts/vibe.py"), "custom").unwrap();
        assert_eq!(inspect().status(), "outdated");
        assert!(old.permits(&json!(id)));
        assert!(!old.permits(&json!(null)));
        old.revoke().unwrap();
        assert_eq!(inspect().status(), "off");
        assert!(!old.permits(&json!(id)));
        let fresh = Uuid::new_v4();
        fs::write(&marker, fresh.to_string()).unwrap();
        old.revoke().unwrap();
        assert!(!old.permits(&json!(id)));
        assert!(!old.permits(&json!(fresh)));
        assert!(inspect().binding().unwrap().permits(&json!(fresh)));
        fs::remove_file(&entry).unwrap();
        assert_eq!(Installation::inspect(&skill, &other).status(), "elsewhere");
        fs::remove_dir_all(root).unwrap();
    }
}
