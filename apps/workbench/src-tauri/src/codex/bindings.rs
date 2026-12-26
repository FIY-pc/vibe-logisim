//! A durable marker records ownership, never a copy of the chat. Neither a
//! pasted link nor finding a conversation by title confers execution rights.
use std::io::Write;
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;
use vibe_circuit_document::FileStamp;
use vibe_workbench_host::Host;

const WORKSPACE: &str = "无法确认工作区，请重新打开电路。";
const DIRECTORY: &str = "无法准备 Codex 工作目录，请检查存储空间和权限。";

pub struct Bindings(PathBuf);
pub(super) struct Context {
    markers: PathBuf,
    pub(super) history: PathBuf,
    cwd: PathBuf,
    standalone: bool,
}

impl Bindings {
    pub fn new(state: &Path) -> Self {
        Self(state.join("codex"))
    }

    pub(super) async fn resolve(&self, host: &Host, scope: &str) -> Result<Context, &'static str> {
        let (key, folder) = host
            .conversation_workspace(scope)
            .await
            .map_err(|_| WORKSPACE)?;
        Ok(self.context(&key, folder))
    }

    pub(super) async fn prepare(&self, host: &Host, scope: &str) -> Result<Context, &'static str> {
        let (key, folder) = host
            .prepare_conversation_workspace(scope)
            .await
            .map_err(|_| WORKSPACE)?;
        Ok(self.context(&key, folder))
    }

    fn context(&self, key: &str, folder: Option<PathBuf>) -> Context {
        Context {
            markers: self.0.join("threads").join(key),
            history: self.0.join("history").join(key),
            standalone: folder.is_none(),
            cwd: folder.unwrap_or_else(|| self.0.join("work").join(key)),
        }
    }
}

impl Context {
    pub(super) fn directory(&self) -> Result<PathBuf, &'static str> {
        if self.standalone {
            fs::create_dir_all(&self.cwd).map_err(|_| DIRECTORY)?;
        }
        self.existing_directory()
    }
    // Creating a new chat may allocate storage. Resuming one must never
    // silently replace its missing project with an empty directory.
    pub(super) fn existing_directory(&self) -> Result<PathBuf, &'static str> {
        self.cwd
            .canonicalize()
            .ok()
            .filter(|path| path.is_dir())
            .ok_or("找不到原工作目录，消息未发送。请在 Codex 中查看原对话。")
    }
    pub(super) fn identity(&self) -> Result<String, &'static str> {
        FileStamp::entry(&self.cwd)
            .map(|stamp| stamp.identity_key())
            .map_err(|_| DIRECTORY)
    }

    pub(super) fn remember(&self, thread: Uuid, identity: &str) -> Result<(), &'static str> {
        fs::create_dir_all(&self.markers).map_err(|_| DIRECTORY)?;
        let path = self.markers.join(thread.to_string());
        let mut file = fs::File::create_new(&path).map_err(|_| DIRECTORY)?;
        if file.write_all(identity.as_bytes()).is_err() {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(DIRECTORY);
        }
        Ok(())
    }

    pub(super) fn resume_directory(&self, thread: Uuid) -> Result<Option<PathBuf>, &'static str> {
        let marker = self.markers.join(thread.to_string());
        let identity = match fs::read_to_string(marker) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(WORKSPACE),
            Ok(key) => key,
        };
        let path = self.existing_directory()?;
        // Older markers recorded only workspace ownership. New ones also
        // distinguish a replacement directory at exactly the same path.
        if !identity.is_empty() && identity != self.identity()? {
            return Err("原工作目录已被替换，消息未发送。");
        }
        Ok(Some(path))
    }
}

pub(super) fn title(text: &str) -> String {
    // A circuit reference can be the only thing attached to a question. Do
    // not put its local identifier in the desktop conversation list.
    let line = text
        .trim()
        .lines()
        .next()
        .unwrap_or("")
        .split("VL#")
        .next()
        .unwrap_or("")
        .trim()
        .trim_start_matches('〔')
        .trim_end_matches(['·', ' ']);
    let title: String = line.chars().filter(|c| !c.is_control()).take(48).collect();
    if title.is_empty() {
        "电路".to_owned()
    } else {
        title
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_creating_workspace_can_resume_a_thread() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let b = Bindings::new(&root);
        let a = b.context("first", None);
        let id = Uuid::new_v4();
        assert!(a.resume_directory(id).unwrap().is_none());
        let cwd = a.directory().unwrap();
        a.remember(id, &a.identity().unwrap()).unwrap();
        assert_eq!(
            Bindings::new(&root)
                .context("first", None)
                .resume_directory(id)
                .unwrap(),
            Some(cwd)
        );
        // Opening an external conversation here and sending to its queue
        // must never grant execution rights in a second project.
        let other = b.context("other", None);
        super::super::search::remember(&other.history, "local", id).unwrap();
        assert!(!other.markers.exists());
        assert!(!other.cwd.exists());
        assert!(!a.history.exists());
        assert!(
            b.context("other", None)
                .resume_directory(id)
                .unwrap()
                .is_none()
        );
        assert!(a.resume_directory(Uuid::new_v4()).unwrap().is_none());
        assert_ne!(
            a.directory().unwrap(),
            b.context("other", None).directory().unwrap()
        );
        assert_eq!(
            b.context("folder", Some(root.clone())).directory().unwrap(),
            root.canonicalize().unwrap()
        );
        fs::rename(&a.cwd, root.join("away")).unwrap();
        assert!(a.resume_directory(id).is_err());
        assert!(!a.cwd.exists());
        a.directory().unwrap();
        assert!(a.resume_directory(id).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn title_uses_the_first_line_without_reference_handles() {
        assert_eq!(title(" 检查时钟\n第二行"), "检查时钟");
        assert_eq!(title("〔测试 · VL#0123456789ab〕"), "测试");
        assert_eq!(title(&"电".repeat(55)).chars().count(), 48);
    }
}
