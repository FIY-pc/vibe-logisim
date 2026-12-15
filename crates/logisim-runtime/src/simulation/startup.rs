//! A single-use, empty session for the simulation menu or the pause before
//! auto-refresh. It has never seen a document. A slow, mismatched, dead or
//! unclaimed process is discarded, leaving the ordinary launch path intact.
use super::run::{Io, Process};
use crate::{Launcher, RuntimeKind, process::StderrCapture};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    task::JoinHandle,
    time::{Instant, sleep_until, timeout_at},
};
use vibe_circuit_document::digest;

const IDLE: Duration = Duration::from_secs(4);

pub(super) fn launch(mut command: Command) -> Result<Io, String> {
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let (Some(input), Some(output), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err("the runtime process has no standard streams".into());
    };
    Ok(Io {
        input: Box::new(input),
        output: Box::new(output),
        process: Process::Native {
            child,
            stderr: StderrCapture::start(stderr),
        },
    })
}

struct Blank {
    runtime: PathBuf,
    classes: PathBuf,
    runtime_digest: String,
    bridge_digest: String,
    io: Io,
}

async fn hash(path: &Path) -> Option<String> {
    Some(digest(&tokio::fs::read(path).await.ok()?))
}

impl Blank {
    async fn start(launcher: Launcher, kind: RuntimeKind) -> Option<Self> {
        let (runtime, classes, runtime_digest) = launcher.packaged_bridge(kind)?;
        if hash(&runtime).await? != runtime_digest {
            return None;
        }
        let bridge_digest = hash(&classes).await?;
        let mut command = launcher
            .command_with_classes("CircuitSession", &runtime, &classes)
            .ok()?;
        command.arg("--prepare");
        let mut io = launch(command).ok()?;
        // Only new bridges confirm that they support preparation. Do not
        // send a document to a process whose startup failed or stalled.
        let mut hello = [0u8; 9];
        io.output.read_exact(&mut hello).await.ok()?;
        if &hello != b"prepared\n" {
            return None;
        }
        Some(Self {
            runtime,
            classes,
            runtime_digest,
            bridge_digest,
            io,
        })
    }

    async fn claim(mut self, runtime: &Path, classes: &Path) -> Option<Io> {
        if self.runtime != runtime
            || self.classes != classes
            || hash(runtime).await? != self.runtime_digest
            || hash(classes).await? != self.bridge_digest
        {
            return None;
        }
        let stopped = match &mut self.io.process {
            Process::Native { child, .. } => child.try_wait().ok()?.is_some(),
            #[cfg(test)]
            Process::Fake(_) => false,
        };
        (!stopped).then_some(self.io)
    }
}

/// Only the registry knows which document may claim the empty process.
/// The weak identity does not keep document bytes or any library alive.
pub(super) struct Menu {
    pub document: String,
    pub revision: String,
    pub opening: uuid::Uuid,
    pub source: vibe_circuit_document::RevisionIdentity,
}

impl Menu {
    pub(super) fn new(doc: &vibe_circuit_document::Document) -> Self {
        Self {
            document: doc.id.clone(),
            revision: doc.revision(),
            opening: doc.instance(),
            source: doc.revision_identity(),
        }
    }
}

pub(super) struct Preparing {
    pub menu: Option<Menu>,
    ready: Arc<Mutex<Option<Blank>>>,
    task: JoinHandle<()>,
}

impl Drop for Preparing {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Preparing {
    pub(super) fn begin(launcher: Launcher, kind: RuntimeKind) -> Option<Self> {
        let ready = Arc::new(Mutex::new(None));
        let slot = ready.clone();
        let task = tokio::runtime::Handle::try_current()
            .ok()?
            .spawn(async move {
                let expires = Instant::now() + IDLE;
                if let Ok(Some(blank)) = timeout_at(expires, Blank::start(launcher, kind)).await {
                    *slot.lock().unwrap() = Some(blank);
                    sleep_until(expires).await;
                    slot.lock().unwrap().take();
                }
            });
        Some(Self {
            menu: None,
            ready,
            task,
        })
    }

    #[cfg(test)]
    pub(super) fn stalled() -> (Self, tokio::sync::oneshot::Receiver<()>) {
        let (stopped, wait) = tokio::sync::oneshot::channel();
        let preparing = Self {
            menu: None,
            ready: Arc::new(Mutex::new(None)),
            task: tokio::spawn(async move {
                let _held = stopped;
                std::future::pending().await
            }),
        };
        (preparing, wait)
    }

    pub(super) fn finished(&self) -> bool {
        self.task.is_finished()
    }

    /// Never wait for speculative work. Even if an edit is followed by
    /// an immediate restart, one normal launch is always sufficient.
    pub(super) async fn claim(self, runtime: &Path, classes: &Path) -> Option<Io> {
        let blank = self.ready.lock().ok()?.take()?;
        blank.claim(runtime, classes).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::simulation::run::tests::fake;

    #[tokio::test]
    async fn claim_checks_both_archives_and_the_selected_paths() {
        let root = tempfile::tempdir().unwrap();
        let runtime = root.path().join("runtime.jar");
        let bridge = root.path().join("classes.jar");
        let other = root.path().join("legacy.exe");
        std::fs::write(&runtime, b"runtime").unwrap();
        std::fs::write(&other, b"runtime").unwrap();
        std::fs::write(&bridge, b"bridge").unwrap();
        let blank = || Blank {
            runtime: runtime.clone(),
            classes: bridge.clone(),
            runtime_digest: digest(b"runtime"),
            bridge_digest: digest(b"bridge"),
            io: fake().0,
        };
        assert!(blank().claim(&runtime, &bridge).await.is_some());
        assert!(blank().claim(&other, &bridge).await.is_none());
        assert!(blank().claim(&runtime, &other).await.is_none());
        std::fs::write(&bridge, b"changed bridge").unwrap();
        assert!(blank().claim(&runtime, &bridge).await.is_none());
        std::fs::write(&bridge, b"bridge").unwrap();
        std::fs::write(&runtime, b"changed runtime").unwrap();
        assert!(blank().claim(&runtime, &bridge).await.is_none());
    }

    #[tokio::test]
    async fn a_claim_never_waits_for_a_stalled_preparation() {
        let (pending, wait) = Preparing::stalled();
        let path = Path::new("unused");
        tokio::time::timeout(Duration::from_secs(1), async {
            assert!(pending.claim(path, path).await.is_none());
            assert!(wait.await.is_err());
        })
        .await
        .unwrap();
    }
}
