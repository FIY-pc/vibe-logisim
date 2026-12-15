//! Start just the packaged editor while the user chooses a file. The
//! worker remains private until a request selects the same runtime. A
//! cancelled dialog, another runtime or a timeout drops the whole process.
use super::{Launcher, Native, Reply, Result, StderrCapture, Worker, digest, java_path, runtime};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::oneshot,
    task::JoinHandle,
    time::Instant,
};

// Both course runtimes default to "Sans Serif". Unlike the logical
// "SansSerif", this name can trigger a system font scan on first use.
// Overlap that scan with loading only if the visible sheet may need it.
pub(super) fn prepare_fonts(revision: &super::Revision, operation: &xmltree::Element) -> bool {
    matches!(operation.name.as_str(), "component-catalog" | "symbols")
        && operation.attributes.get("circuit").is_some_and(|name| {
            revision
                .component_label_fonts(name)
                .any(|font| font.is_none_or(|f| f.starts_with("Sans Serif ")))
        })
}

type Started = (Worker, Option<String>);

impl Worker {
    pub(super) async fn start(
        launcher: &Launcher,
        runtime: &Path,
        classes: &Path,
        hash: &str,
    ) -> Result<Started> {
        let mut command = launcher.command_with_classes("CircuitWorker", runtime, classes)?;
        command
            .arg(java_path(runtime))
            .arg(hash)
            .arg(java_path(classes));
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let input = child.stdin.take().ok_or("Logisim stdin 不可用")?;
        let stderr = StderrCapture::start(child.stderr.take().ok_or("Logisim stderr 不可用")?);
        let lines = BufReader::new(child.stdout.take().ok_or("Logisim stdout 不可用")?).lines();
        let mut worker = Worker {
            child,
            stderr,
            input,
            lines,
            runtime: runtime.into(),
            dependencies: Default::default(),
            awaiting: false,
            held: Vec::new(),
        };
        // The handshake names the runtime version: `ready <version>`.
        let hello = match worker.receive(true).await? {
            Reply::Ok(hello) => hello,
            Reply::Error(message) => return Err(message),
            Reply::Reload => return Err("Logisim 未就绪".into()),
        };
        let version = hello.strip_prefix(b"ready").ok_or("Logisim 未就绪")?;

        Ok((
            worker,
            runtime::plain_version(&String::from_utf8_lossy(version)),
        ))
    }
}

pub(super) struct Opening {
    start: Instant,
    runtime: PathBuf,
    hash: String,
    claim: Option<oneshot::Sender<()>>,
    ready: JoinHandle<Option<Started>>,
}

impl Drop for Opening {
    fn drop(&mut self) {
        self.ready.abort();
    }
}

impl Opening {
    fn begin(launcher: &Launcher) -> Option<Self> {
        let (runtime, classes, hash) = launcher.packaged_bridge(runtime::RuntimeKind::Current)?;
        let (claim, mut claimed) = oneshot::channel();
        let launcher = launcher.clone();
        let path = runtime.clone();
        let expected = hash.clone();
        let start = Instant::now() + Duration::from_millis(100);
        let ready = tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(30), async {
                // No work for an immediately dismissed picker. An early
                // claim drops this task and uses the selected runtime.
                tokio::time::sleep_until(start).await;
                if digest(&std::fs::read(&path).ok()?) != expected {
                    return None;
                }
                let mut started = Worker::start(&launcher, &path, &classes, &expected)
                    .await
                    .ok()?;
                // A quick choice should go straight to the real request.
                match claimed.try_recv() {
                    Ok(()) => return Some(started),
                    Err(oneshot::error::TryRecvError::Closed) => return None,
                    Err(oneshot::error::TryRecvError::Empty) => {}
                }
                let mut line = B64.encode("<request><prepare/></request>");
                line.push('\n');
                // Older prebuilt bridges can answer "reload". They're ready
                // for the first document too, just without the font warmup.
                match started.0.exchange(&line).await.ok()? {
                    Reply::Ok(_) | Reply::Reload => {}
                    Reply::Error(_) => return None,
                }
                claimed.await.ok()?;
                Some(started)
            })
            .await
            .ok()
            .flatten()
        });
        Some(Self {
            start,
            runtime,
            hash,
            claim: Some(claim),
            ready,
        })
    }
    pub(super) async fn claim(mut self, runtime: &Path) -> Option<Started> {
        if Instant::now() < self.start
            || runtime != self.runtime
            || digest(&std::fs::read(runtime).ok()?) != self.hash
        {
            return None;
        }
        self.claim.take()?.send(()).ok()?;
        // Waiting for speculative work must not inherit the 30 s idle
        // deadline. If it stalls, restart under the normal launch policy.
        let mut ready = tokio::time::timeout(Duration::from_secs(1), &mut self.ready)
            .await
            .ok()?
            .ok()??;
        if ready.0.child.try_wait().ok()?.is_some() {
            return None;
        }
        Some(ready)
    }
}

impl Native {
    /// A best-effort hint from the file picker. Does not replace a running
    /// editor, choose a document version, or affect simulation processes.
    pub fn prepare_open(&mut self, active: bool) {
        if !active || self.facts().prefer_builtin() {
            self.opening = None;
        } else if self.worker.is_none()
            && self.opening.as_ref().is_none_or(|p| p.ready.is_finished())
        {
            self.opening = Opening::begin(&self.launcher);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn font_hint_only_for_visible_labels_that_may_need_a_system_lookup() {
        let xml = br#"<project>
          <circuit name="plain">
            <comp name="Pin" loc="(10,10)"><a name="label" val=""/></comp>
            <comp name="Pin" loc="(10,20)"><a name="label" val="a"/><a name="labelfont" val="SansSerif plain 12"/></comp>
            <comp name="Pin" loc="(10,30)"><a name="labelfont" val="Dialog plain 12"/><a name="label" val="b"/></comp>
          </circuit>
          <circuit name="default"><comp name="Pin" loc="(10,10)"><a name="label" val="a"/></comp></circuit>
          <circuit name="explicit"><comp name="Pin" loc="(10,10)"><a name="labelfont" val="Sans Serif bold 12"/><a name="label">b</a></comp></circuit>
        </project>"#;
        let doc = vibe_circuit_document::Document::from_bytes(
            "fonts.circ".into(),
            None,
            xml.to_vec(),
            false,
        )
        .unwrap();
        let revision = doc.snapshot();
        let hint = |operation: &str, name: &str| {
            let op = crate::xml(operation, &[("circuit", name.into())], vec![]);
            prepare_fonts(&revision, &op)
        };
        for op in ["symbols", "component-catalog"] {
            assert!(hint(op, "default"));
            assert!(hint(op, "explicit"));
            assert!(!hint(op, "plain"));
            assert!(!hint(op, "missing"));
        }
        assert!(!hint("netlist", "default"));
    }

    // A different version or a changed runtime at the same path must drop
    // the unclaimed task, even before the Java handshake completes.
    #[tokio::test]
    async fn discard_before_claim() {
        let root = tempfile::tempdir().unwrap();
        let jar = root.path().join("current.jar");
        let legacy = root.path().join("legacy.exe");
        std::fs::write(&jar, b"changed").unwrap();
        for (runtime, hash) in [(&legacy, digest(b"changed")), (&jar, digest(b"original"))] {
            let (claim, claimed) = oneshot::channel();
            let (alive, dropped) = oneshot::channel::<()>();
            let opening = Opening {
                start: Instant::now(),
                runtime: jar.clone(),
                hash,
                claim: Some(claim),
                ready: tokio::spawn(async move {
                    let _guard = alive;
                    std::future::pending().await
                }),
            };
            assert!(opening.claim(runtime).await.is_none());
            assert!(claimed.await.is_err());
            assert!(dropped.await.is_err());
        }
    }

    #[tokio::test]
    async fn immediate_choice_never_waits_for_a_provisional_worker() {
        let root = tempfile::tempdir().unwrap();
        let runtime = root.path().join("current.jar");
        std::fs::write(&runtime, b"jar").unwrap();
        let (claim, claimed) = oneshot::channel();
        let opening = Opening {
            start: Instant::now() + Duration::from_secs(1),
            runtime: runtime.clone(),
            hash: digest(b"jar"),
            claim: Some(claim),
            ready: tokio::spawn(std::future::pending()),
        };
        assert!(opening.claim(&runtime).await.is_none());
        assert!(claimed.await.is_err());
    }

    #[tokio::test]
    async fn stalled_opening_does_not_hold_up_the_editor() {
        let root = tempfile::tempdir().unwrap();
        let runtime = root.path().join("current.jar");
        std::fs::write(&runtime, b"jar").unwrap();
        let (claim, claimed) = oneshot::channel();
        let (alive, dropped) = oneshot::channel::<()>();
        let opening = Opening {
            start: Instant::now(),
            runtime: runtime.clone(),
            hash: digest(b"jar"),
            claim: Some(claim),
            ready: tokio::spawn(async move {
                let _guard = alive;
                claimed.await.unwrap();
                std::future::pending().await
            }),
        };
        assert!(
            tokio::time::timeout(Duration::from_secs(3), opening.claim(&runtime))
                .await
                .unwrap()
                .is_none()
        );
        assert!(dropped.await.is_err());
    }

    #[test]
    fn source_or_custom_install_never_starts_speculatively() {
        let root = tempfile::tempdir().unwrap();
        for runtime in [None, Some(root.path().join("custom.jar"))] {
            let mut native = Native::new(root.path().into(), root.path().into(), runtime);
            native.prepare_open(true);
            assert!(native.opening.is_none());
            assert!(native.worker.is_none());
            assert!(native.observed_version().is_none());
        }
    }
}
