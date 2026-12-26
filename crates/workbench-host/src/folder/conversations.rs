//! A standalone circuit keeps its private conversation directory when it
//! first gets a filename. The binding is local and contains no conversation
//! data. Save As from an existing file starts a different workspace.
use super::target_key;
use crate::{Host, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};
use vibe_circuit_document::digest;

fn file_key(path: &Path) -> String {
    digest(format!("file:{}", target_key(path)).as_bytes())
}

impl Host {
    /// Resolve a workbench scope without accepting a working directory from
    /// the webview. A single file never grants access to its parent folder.
    pub async fn conversation_workspace(&self, scope: &str) -> Result<(String, Option<PathBuf>)> {
        self.resolve_conversation(scope, false).await
    }

    /// Reserve a private workspace before creating a thread or submitting
    /// to an existing one. A history lookup alone never reserves a binding.
    pub async fn prepare_conversation_workspace(
        &self,
        scope: &str,
    ) -> Result<(String, Option<PathBuf>)> {
        self.resolve_conversation(scope, true).await
    }

    async fn resolve_conversation(
        &self,
        scope: &str,
        reserve: bool,
    ) -> Result<(String, Option<PathBuf>)> {
        let folder = self.folder.lock().await;
        let changed = "工作区已改变，请回到原来的电路。";
        if let Some(folder) = folder.as_ref() {
            if folder.id != scope {
                return Err(changed.into());
            }
            let identity = folder.verified_identity().map_err(|_| changed)?;
            let key = format!("{}:{identity}", folder.id);
            return Ok((digest(key.as_bytes()), Some(folder.path.clone())));
        }
        let id = scope.strip_prefix("document:").ok_or(changed)?;
        let workspace = self.workspace.lock().await;
        let doc = workspace.get(id).map_err(|_| changed)?;
        let bindings = self.state.join("conversation-workspaces");
        let key = if let Some(path) = &doc.path {
            let file = file_key(path);
            match fs::read_to_string(bindings.join(&file)) {
                Ok(key) if key.len() == 64 && key.bytes().all(|c| c.is_ascii_hexdigit()) => key,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => file,
                _ => return Err(changed.into()),
            }
        } else {
            let key = digest(scope.as_bytes());
            // Reserve under the same lock as save. A submission may still
            // be in flight by the time the user chooses the first filename.
            if reserve {
                fs::create_dir_all(&bindings)?;
                fs::write(bindings.join(format!("draft-{key}")), &key)?;
            }
            key
        };
        Ok((key, None))
    }

    pub(super) fn bind_first_save(
        &self,
        id: &str,
        path: &Path,
        replacing: bool,
    ) -> std::io::Result<()> {
        let bindings = self.state.join("conversation-workspaces");
        let key = digest(format!("document:{id}").as_bytes());
        let draft = bindings.join(format!("draft-{key}"));
        if draft.try_exists()? {
            // Replacing a different existing file cannot transfer its conversations.
            if replacing {
                fs::remove_file(draft)?;
                return Err(std::io::ErrorKind::AlreadyExists.into());
            }
            fs::rename(draft, bindings.join(file_key(path)))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DocumentRequest;
    use serde_json::Value;

    #[tokio::test]
    async fn project_history_follows_the_open_directory_across_restarts_but_not_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let project = root.join("project");
        fs::create_dir(&project).unwrap();
        let reopen = || async {
            let host = Host::new(root.into(), root.join("state"), None).unwrap();
            let folder = host
                .dispatch(crate::FolderRequest::FolderOpen {
                    path: project.clone(),
                })
                .await
                .unwrap();
            let scope = folder["id"].as_str().unwrap().to_owned();
            (host, scope)
        };
        let (host, scope) = reopen().await;
        let original = host.prepare_conversation_workspace(&scope).await.unwrap();
        assert_eq!(original.1, Some(project.canonicalize().unwrap()));
        drop(host);
        fs::write(project.join("notes.txt"), "updated").unwrap();
        let (host, scope) = reopen().await;
        assert_eq!(host.conversation_workspace(&scope).await.unwrap(), original);
        fs::rename(&project, root.join("moved")).unwrap();
        fs::create_dir(&project).unwrap();
        assert!(host.conversation_workspace(&scope).await.is_err());
        drop(host);
        let (host, scope) = reopen().await;
        assert_ne!(
            host.conversation_workspace(&scope).await.unwrap().0,
            original.0
        );
    }

    fn save(doc: &Value, path: &Path) -> DocumentRequest {
        DocumentRequest::Save {
            id: doc["id"].as_str().unwrap().into(),
            revision: doc["revision"].as_str().unwrap().into(),
            path: Some(path.into()),
            target_revision: None,
        }
    }

    #[tokio::test]
    async fn first_save_keeps_private_workspace_across_reopen_but_a_copy_does_not() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let state = root.join("state");
        let host = Host::new(root.into(), state.clone(), None).unwrap();
        let new = host
            .dispatch(DocumentRequest::New {
                name: "test".into(),
            })
            .await
            .unwrap();
        let scope = format!("document:{}", new["id"].as_str().unwrap());
        let lookup = host.conversation_workspace(&scope).await.unwrap();
        assert!(!state.join("conversation-workspaces").exists());
        let original = host.prepare_conversation_workspace(&scope).await.unwrap();
        assert_eq!(original, lookup);
        assert!(original.1.is_none());
        // Save resolves the parent, which can be a symlink even for tempdir().
        // Exercise this on Unix independently of the runner's temp directory.
        #[cfg(unix)]
        let parent = {
            let alias = root.join("alias");
            std::os::unix::fs::symlink(root, &alias).unwrap();
            alias
        };
        #[cfg(not(unix))]
        let parent = root.to_path_buf();
        let path = parent.join("first.circ");
        let binding = state
            .join("conversation-workspaces")
            .join(file_key(&root.canonicalize().unwrap().join("first.circ")));
        let mut stale = new.clone();
        stale["revision"] = "old".into();
        assert!(host.dispatch(save(&stale, &path)).await.is_err());
        assert!(!binding.exists());
        let saved = host.dispatch(save(&new, &path)).await.unwrap();
        assert_eq!(fs::read_to_string(&binding).unwrap(), original.0);
        assert_eq!(host.conversation_workspace(&scope).await.unwrap(), original);
        host.dispatch(save(&saved, &root.join("copy.circ")))
            .await
            .unwrap();
        assert_ne!(host.conversation_workspace(&scope).await.unwrap(), original);
        drop(host);
        let host = Host::new(root.into(), state.clone(), None).unwrap();
        let opened = host
            .dispatch(DocumentRequest::Open { path: path.clone() })
            .await
            .unwrap();
        let reopened = format!("document:{}", opened["id"].as_str().unwrap());
        assert_ne!(reopened, scope);
        assert_eq!(
            host.conversation_workspace(&reopened).await.unwrap(),
            original
        );
        let replacement = host
            .dispatch(DocumentRequest::New {
                name: "replacement".into(),
            })
            .await
            .unwrap();
        let other = format!("document:{}", replacement["id"].as_str().unwrap());
        host.prepare_conversation_workspace(&other).await.unwrap();
        assert!(
            host.bind_first_save(replacement["id"].as_str().unwrap(), &path, true)
                .is_err()
        );
        assert_eq!(
            host.conversation_workspace(&reopened).await.unwrap(),
            original
        );
        fs::write(binding, "../other").unwrap();
        assert!(host.conversation_workspace(&reopened).await.is_err());
    }
}
