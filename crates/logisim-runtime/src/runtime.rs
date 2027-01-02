//! Runtime resolution and the Java launch plumbing shared by every native
//! process. Facts are file checks and copies that never wait for a process;
//! the launcher compiles the bridge once per runtime and builds commands.
mod pack;
mod peripherals;

use crate::{Result, process::java_path};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{process::Command, sync::OnceCell};
use vibe_circuit_document::digest;

/// File name used by earlier installations and by the development cache.
/// It keeps the upstream name: the runtime records `2.15.0.2.exe` as the saving
/// program only when its own file name ends in `.exe`, and files it saves must
/// stay identical to those saved by the original program.
pub const LEGACY_RUNTIME: &str = "logisim-ita-cn-20200118.exe";

pub(crate) const LEGACY_HELP: &str = "此电路由 Logisim 2.15 保存。请用原版 2.15 打开，或将环境变量 VIBE_LOGISIM_LEGACY_JAR 设为可信的 2.15 运行文件的完整路径，再重启应用。";

/// Identify the known builds even when users rename the files. A generic
/// override for the old reader must not hijack unrelated 2.16 documents.
fn known_reader(path: &Path) -> Option<RuntimeKind> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
        return None;
    }
    let hash = digest(&std::fs::read(path).ok()?);
    [RuntimeKind::Current, RuntimeKind::Legacy]
        .into_iter()
        .find(|kind| kind.sha256() == hash)
}

impl RuntimeKind {
    pub(crate) fn sha256(self) -> &'static str {
        static LOCK: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| {
            serde_json::from_str(include_str!("../../../config/runtime-lock.json"))
                .expect("valid runtime lock")
        });
        let artifact = match self {
            Self::Current => &LOCK["artifacts"]["logisim.jar"],
            Self::Legacy => &LOCK["userProvided"]["logisim-2.15"],
        };
        artifact["sha256"].as_str().expect("pinned reader checksum")
    }
}

/// The runtime line that interprets a document.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, ts_rs::TS)]
pub enum RuntimeKind {
    #[serde(rename = "current")]
    Current,
    #[serde(rename = "2.15")]
    Legacy,
}

/// The `source` attribute of the root `<project>` element, which names the
/// Logisim build that last saved the file.
pub(crate) fn source_version(bytes: &[u8]) -> Option<String> {
    use quick_xml::{XmlVersion, events::Event, reader::Reader};
    let mut reader = Reader::from_reader(bytes);
    loop {
        match reader.read_event().ok()? {
            Event::Start(element) | Event::Empty(element) => {
                if element.name().as_ref() != "project" {
                    return None;
                }
                return Some(
                    element
                        .try_get_attribute("source")
                        .ok()??
                        .normalized_value(XmlVersion::Implicit1_0)
                        .ok()?
                        .trim()
                        .to_owned(),
                );
            }
            Event::Eof => return None,
            _ => {}
        }
    }
}

/// A runtime version as the worker reports it, when it is a plain version string.
pub(crate) fn plain_version(text: &str) -> Option<String> {
    let version = text.trim();
    (!version.is_empty()
        && version.len() <= 64
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b)))
    .then(|| version.to_owned())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Policy {
    Compatibility,
    Automatic,
    Standalone,
    Companion,
    Missing,
    Incomplete,
}

struct Facts {
    root: PathBuf,
    runtime: Option<PathBuf>,
    legacy: Option<PathBuf>,
    policy: Policy,
    observed_version: Mutex<Option<String>>,
}

#[derive(Clone, Copy)]
enum Caller {
    Workbench,
    Sdk,
}

/// Which runtimes are installed and the last version one reported.
#[derive(Clone)]
pub struct RuntimeFacts(Arc<Facts>, Caller);

impl RuntimeFacts {
    /// Standalone SDK sessions use the same discovery rules as the workbench
    /// but report installation problems in the language of the SDK.
    pub fn sdk(root: PathBuf) -> Self {
        let mut facts = Self::new(root, None);
        facts.1 = Caller::Sdk;
        facts
    }
    /// SDK callers receive English diagnostics independently of desktop preferences.
    pub fn is_sdk(&self) -> bool {
        matches!(self.1, Caller::Sdk)
    }
    pub fn new(root: PathBuf, runtime: Option<PathBuf>) -> Self {
        // A packaged editor must not pick up JARs from a different installation.
        if runtime.is_none()
            && let Ok(data) = std::fs::read(root.join("product.json"))
            && let Ok(product) = serde_json::from_slice::<Value>(&data)
            && product["schema"] == 1
        {
            if product["standalone"] == true {
                let dir = root.join("compatibility");
                if product["compatibilityPack"] == 1 {
                    return if !dir.exists() {
                        Self::configured(root, None, Policy::Missing)
                    } else if pack::ready(&dir, &product) {
                        Self::configured(dir, None, Policy::Companion)
                    } else {
                        Self::configured(root, None, Policy::Incomplete)
                    };
                }
                return Self::standalone(root);
            }
            if product["builtinEditor"] == true {
                return Self::configured(root, None, Policy::Automatic);
            }
        }
        Self::configured(root, runtime, Policy::Compatibility)
    }
    /// Built-in-only installations never discover a system JAR, including
    /// when the parent process exports paths for another installation.
    pub fn standalone(root: PathBuf) -> Self {
        Self::configured(root, None, Policy::Standalone)
    }
    fn configured(root: PathBuf, runtime: Option<PathBuf>, policy: Policy) -> Self {
        let mut runtime = runtime;
        let mut policy = policy;
        let mut legacy = None;
        if matches!(
            policy,
            Policy::Compatibility | Policy::Automatic | Policy::Companion
        ) {
            legacy = std::env::var_os("VIBE_LOGISIM_LEGACY_JAR").map(PathBuf::from);
            let supplied = runtime
                .take()
                .or_else(|| std::env::var_os("VIBE_LOGISIM_JAR").map(PathBuf::from));
            if let Some(path) = supplied {
                if known_reader(&path) == Some(RuntimeKind::Legacy) {
                    legacy.get_or_insert(path);
                } else if policy != Policy::Companion {
                    policy = Policy::Compatibility;
                    runtime = Some(path);
                }
            }
            // Only the older full installs and local development caches
            // may already have the reader. An explicit path takes precedence.
            if legacy.is_none() && policy != Policy::Companion {
                legacy = ["native", ".workbench-cache"]
                    .map(|dir| root.join(dir).join(LEGACY_RUNTIME))
                    .into_iter()
                    .find(|path| path.is_file());
            }
            if legacy.as_deref().and_then(known_reader) == Some(RuntimeKind::Current) {
                legacy = None;
            }
        }
        Self(
            Arc::new(Facts {
                root,
                runtime,
                legacy,
                policy,
                observed_version: Mutex::new(None),
            }),
            Caller::Workbench,
        )
    }
    pub(crate) fn prefer_builtin(&self) -> bool {
        self.0.policy != Policy::Compatibility
    }
    pub fn root(&self) -> &Path {
        &self.0.root
    }
    fn disabled(&self) -> Option<&'static str> {
        match self.0.policy {
            Policy::Standalone => Some("当前使用内置引擎。需要原版 Logisim 时，请用完整版打开。"),
            Policy::Missing => {
                Some("当前使用内置引擎。便携版可加装同版本 Logisim 兼容包，也可以直接使用完整版。")
            }
            Policy::Incomplete => Some(
                "Logisim 兼容包不完整或版本不匹配，当前使用内置引擎。请重新安装同版本、同平台的兼容包后重启。",
            ),
            _ => None,
        }
    }
    fn companion(&self, name: &str) -> Option<PathBuf> {
        let file = self.0.root.join("native").join(name);
        file.is_file().then_some(file)
    }
    fn missing_reader(&self, kind: RuntimeKind) -> String {
        if self.0.policy == Policy::Compatibility {
            let (reader, variable) = match kind {
                RuntimeKind::Current => ("Logisim-ITA 2.16", "VIBE_LOGISIM_JAR"),
                RuntimeKind::Legacy => ("Logisim 2.15", "VIBE_LOGISIM_LEGACY_JAR"),
            };
            if self.is_sdk() {
                return format!(
                    "This operation requires the original {reader} reader. Set {variable} to the full path of a trusted copy, keeping its original filename and extension. Add java and javac from JDK 17 or later to PATH."
                );
            }
            return format!(
                "这项操作需要原版 {reader}。请将 {variable} 设为可信的运行文件的完整路径，保留原文件名和扩展名，并将 JDK 17 或更高版本的 java 和 javac 加入 PATH。"
            );
        }
        match kind {
            RuntimeKind::Legacy => LEGACY_HELP.into(),
            RuntimeKind::Current => "尚未安装 Logisim 兼容运行时，请检查安装目录。".into(),
        }
    }
    pub fn runtime(&self) -> Result<PathBuf> {
        if let Some(reason) = self.disabled() {
            return Err(reason.into());
        }
        if self.0.policy == Policy::Companion {
            return self
                .companion("Logisim-ITA.jar")
                .ok_or_else(|| "Logisim 兼容包已移除，请重启应用。".into());
        }
        let candidates = [
            self.0.runtime.clone(),
            Some(self.0.root.join("native/Logisim-ITA.jar")),
            Some(self.0.root.join(".workbench-cache/Logisim-ITA.jar")),
        ];
        candidates
            .into_iter()
            .flatten()
            .find(|p| p.is_file())
            .ok_or_else(|| self.missing_reader(RuntimeKind::Current))
    }
    fn legacy_runtime(&self) -> Option<PathBuf> {
        self.0.legacy.clone().filter(|path| path.is_file())
    }
    /// The runtime that interprets this file the way the program that saved it did.
    /// Builds of the 2.15 line write `<project source="2.15.*">` and accept
    /// attributes that ITA 2.16 rejects or reads differently (for example
    /// level-triggered flip-flops), so their files run on the matching runtime.
    pub fn runtime_for(&self, source: &[u8]) -> Result<(PathBuf, RuntimeKind)> {
        self.runtime_for_version(source_version(source).as_deref())
    }
    /// `runtime_for` given the file's `source` version.
    pub fn runtime_for_version(&self, version: Option<&str>) -> Result<(PathBuf, RuntimeKind)> {
        if let Some(reason) = self.disabled() {
            return Err(reason.into());
        }
        if version.is_some_and(|v| v.starts_with("2.15.")) {
            return self
                .legacy_runtime()
                .map(|path| (path, RuntimeKind::Legacy))
                .ok_or_else(|| self.missing_reader(RuntimeKind::Legacy));
        }
        Ok((self.runtime()?, RuntimeKind::Current))
    }
    pub fn status(&self) -> Value {
        let legacy = self.legacy_runtime().is_some();
        let builtin = self.prefer_builtin();
        let mut status = match self.runtime() {
            Ok(p) => json!({"available":true,"path":p}),
            Err(message) => json!({"available":false,"message":message}),
        };
        status["legacyAvailable"] = legacy.into();
        status["builtinEditor"] = builtin.into();
        if let Some(pack) = match self.0.policy {
            Policy::Missing => Some("missing"),
            Policy::Incomplete => Some("incomplete"),
            Policy::Companion => Some("installed"),
            _ => None,
        } {
            status["compatibilityPack"] = pack.into();
        }
        status
    }
    pub fn observed_version(&self) -> Option<String> {
        self.0
            .observed_version
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    pub(crate) fn record_version(&self, version: String) {
        *self
            .0
            .observed_version
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(version);
    }
}

struct Launch {
    facts: RuntimeFacts,
    state: PathBuf,
    classes: Mutex<BTreeMap<PathBuf, Arc<OnceCell<PathBuf>>>>,
    peripherals: tokio::sync::Mutex<Option<(String, Vec<u8>)>>,
}

/// Starts native processes. Clones share one bridge build per runtime.
#[derive(Clone)]
pub struct Launcher(Arc<Launch>);

impl Launcher {
    pub fn new(facts: RuntimeFacts, state: PathBuf) -> Self {
        Self(Arc::new(Launch {
            facts,
            state,
            classes: Mutex::new(BTreeMap::new()),
            peripherals: tokio::sync::Mutex::new(None),
        }))
    }
    pub fn facts(&self) -> &RuntimeFacts {
        &self.0.facts
    }
    pub fn state(&self) -> &Path {
        &self.0.state
    }
    /// The bridge compiled against one runtime. Packages ship it precompiled per
    /// runtime digest; other runtimes compile once into the state directory.
    /// Concurrent callers share one build; a failed build is retried next time.
    pub(crate) async fn classes(&self, runtime: &Path) -> Result<PathBuf> {
        let cell = self
            .0
            .classes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(runtime.into())
            .or_default()
            .clone();
        cell.get_or_try_init(|| self.build(runtime)).await.cloned()
    }
    async fn build(&self, runtime: &Path) -> Result<PathBuf> {
        let runtime_bytes = std::fs::read(runtime).map_err(|e| e.to_string())?;
        let packaged = self.facts().root().join("native");
        // Avoid deep Java package paths in Windows portable archives. Older
        // products and development installs can still use class directories.
        let archive = packaged
            .join("classes")
            .join(format!("{}.jar", digest(&runtime_bytes)));
        if archive.is_file() {
            return Ok(archive);
        }
        let precompiled = packaged.join("classes").join(digest(&runtime_bytes));
        if precompiled
            .join("com/cburch/logisim/file/CircuitSession.class")
            .is_file()
        {
            return Ok(precompiled);
        }
        let base = self.facts().root().join("crates/logisim-runtime/java");
        let mut sources = Vec::new();
        let folders = if packaged.join("src").is_dir() {
            vec![packaged.join("src")]
        } else {
            vec![base.join("native"), base.join("observer/src")]
        };
        for folder in folders {
            if !folder.is_dir() {
                if self.facts().is_sdk() {
                    return Err("The Logisim compatibility bridge sources are missing. Reinstall the SDK or point VIBE_WORKBENCH_RESOURCES to a complete workbench resources directory.".into());
                }
                return Err("缺少 Logisim 兼容模块源码。请重新安装开发库，或将 VIBE_WORKBENCH_RESOURCES 指向完整的工作台资源目录。".into());
            }
            collect_java(&folder, &mut sources)?
        }
        sources.sort();
        let mut bytes = runtime_bytes;
        for p in &sources {
            bytes.extend(std::fs::read(p).map_err(|e| e.to_string())?)
        }
        let classes = self.0.state.join("java").join(digest(&bytes));
        // A build that was interrupted (the caller dropped the request and the
        // compiler was killed) must not be mistaken for a finished one: javac
        // writes into a scratch directory that is renamed only after success.
        if !classes.join("complete").is_file() {
            let scratch = self
                .0
                .state
                .join("java")
                .join(format!("build-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
            let mut command = Command::new(self.java_executable("javac"));
            command
                .args(["-encoding", "UTF-8", "-cp"])
                .arg(java_path(runtime))
                .arg("-d")
                .arg(java_path(&scratch))
                .args(sources.iter().map(|source| java_path(source)))
                .kill_on_drop(true);
            #[cfg(windows)]
            command.creation_flags(CREATE_NO_WINDOW);
            let output = tokio::time::timeout(Duration::from_secs(90), command.output())
                .await
                .map_err(|_| if self.facts().is_sdk() {
                    "Timed out compiling the Logisim compatibility bridge.".to_string()
                } else {
                    "Logisim 兼容模块编译超时".to_string()
                })
                .and_then(|output| output.map_err(|e| if self.facts().is_sdk() {
                    format!("Could not start javac to compile the Logisim compatibility bridge. Add the bin directory of JDK 17 or later to PATH. {e}")
                } else {
                    format!("无法启动 javac 编译 Logisim 兼容模块。请将 JDK 17 或更高版本的 bin 目录加入 PATH。{e}")
                }))
                .inspect_err(|_| {
                    let _ = std::fs::remove_dir_all(&scratch);
                })?;
            if !output.status.success() {
                let _ = std::fs::remove_dir_all(&scratch);
                return Err(String::from_utf8_lossy(&output.stderr)
                    .chars()
                    .take(6000)
                    .collect());
            }
            std::fs::write(scratch.join("complete"), b"").map_err(|e| e.to_string())?;
            let _ = std::fs::remove_dir_all(&classes);
            if let Err(error) = std::fs::rename(&scratch, &classes) {
                // Another host finished the same build first.
                let _ = std::fs::remove_dir_all(&scratch);
                if !classes.join("complete").is_file() {
                    return Err(error.to_string());
                }
            }
        }
        Ok(classes)
    }
    /// Speculative starts may use only the pinned, packaged runtime and
    /// prebuilt bridge. Never compile sources or run a custom JDK or jar.
    pub(super) fn packaged_bridge(&self, kind: RuntimeKind) -> Option<(PathBuf, PathBuf, String)> {
        let root = self.facts().root();
        let runtime = root.join("native/Logisim-ITA.jar");
        if kind != RuntimeKind::Current
            || self.facts().disabled().is_some()
            || self.facts().0.runtime.is_some()
            || !self.java_executable("java").is_absolute()
            || !runtime.is_file()
        {
            return None;
        }
        let hash = kind.sha256().to_owned();
        let classes = root.join("native/classes").join(format!("{hash}.jar"));
        classes.is_file().then_some((runtime, classes, hash))
    }

    pub(super) fn java_executable(&self, name: &str) -> PathBuf {
        let binary = if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.into()
        };
        let bundled = self.facts().root().join("runtimes/java/bin").join(&binary);
        if self.facts().0.policy == Policy::Companion || bundled.is_file() {
            java_path(&bundled)
        } else {
            PathBuf::from(binary)
        }
    }
    /// A JVM running one bridge class against `runtime`, with piped stdio.
    pub(crate) async fn command(&self, class: &str, runtime: &Path) -> Result<Command> {
        let classes = self.classes(runtime).await?;
        self.command_with_classes(class, runtime, &classes)
    }
    pub(super) fn command_with_classes(
        &self,
        class: &str,
        runtime: &Path,
        classes: &Path,
    ) -> Result<Command> {
        let cp = std::env::join_paths([java_path(classes), java_path(runtime)])
            .map_err(|e| e.to_string())?;
        let mut cmd = Command::new(self.java_executable("java"));
        cmd.args(["-Xmx768m", "-Djava.awt.headless=true", "-cp"])
            .arg(cp)
            .arg(format!("com.cburch.logisim.file.{class}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        Ok(cmd)
    }
}

/// The release app has no console, so each console child would open its own window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn collect_java(path: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
        let p = entry.map_err(|e| e.to_string())?.path();
        if p.is_dir() {
            collect_java(&p, out)?
        } else if p.extension().is_some_and(|e| e == "java") {
            out.push(p)
        }
    }
    Ok(())
}

#[test]
fn reader_checks_the_actual_project_instead_of_comments_or_other_attributes() {
    let xml = br#"<?xml version='1.0'?><!-- <project source="2.16.2.2"> -->
        <project resource="wrong" source = '2.15.0.2.exe' version="1.0"/>"#;
    assert_eq!(source_version(xml).as_deref(), Some("2.15.0.2.exe"));
}

#[test]
fn standalone_manifest_ignores_old_compatibility_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir(root.join("native")).unwrap();
    for name in ["Logisim-ITA.jar", LEGACY_RUNTIME] {
        std::fs::write(root.join("native").join(name), b"old").unwrap();
    }
    std::fs::write(
        root.join("product.json"),
        br#"{"schema":1,"standalone":true}"#,
    )
    .unwrap();
    let facts = RuntimeFacts::new(root.into(), None);
    assert!(facts.runtime().is_err());
    assert!(facts.runtime_for_version(Some("2.15.0.2")).is_err());
    assert_eq!(facts.status()["legacyAvailable"], false);
    let chosen = root.join("native/Logisim-ITA.jar");
    let manual = RuntimeFacts::new(root.into(), Some(chosen.clone()));
    assert_eq!(manual.runtime().unwrap(), chosen);
}

#[test]
fn missing_or_mismatched_pack_does_not_enable_leftover_jars() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(
        root.join("product.json"),
        br#"{"schema":1,"standalone":true,"platform":"linux-x64","compatibilityPack":1}"#,
    )
    .unwrap();
    for parent in ["native", ".workbench-cache"] {
        let path = root.join(parent);
        std::fs::create_dir_all(&path).unwrap();
        for jar in ["Logisim-ITA.jar", LEGACY_RUNTIME] {
            std::fs::write(path.join(jar), b"old").unwrap();
        }
    }
    let facts = || RuntimeFacts::new(root.to_owned(), None);
    let check = |pack: &str| {
        let runtime = facts();
        assert!(runtime.prefer_builtin());
        assert_eq!(runtime.status()["compatibilityPack"], pack);
        assert!(runtime.runtime().is_err());
        assert!(runtime.runtime_for_version(Some("2.15.0.2.exe")).is_err());
        let launcher = Launcher::new(runtime, root.join("state"));
        assert!(launcher.packaged_bridge(RuntimeKind::Current).is_none());
    };
    check("missing");
    let folder = root.join("compatibility");
    std::fs::create_dir(&folder).unwrap();
    check("incomplete");
    std::fs::write(
        folder.join("compatibility.json"),
        br#"{"schema":1,"version":"0.0.0","platform":"linux-x64"}"#,
    )
    .unwrap();
    check("incomplete");
    std::fs::rename(folder, root.join("disabled")).unwrap();
    check("missing");
}

#[test]
fn unplugging_the_pack_cannot_redirect_the_launcher_to_system_java() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let facts = RuntimeFacts::configured(root.into(), None, Policy::Companion);
    let launcher = Launcher::new(facts, root.join("state"));
    let cache = root.join(".workbench-cache");
    std::fs::create_dir(&cache).unwrap();
    std::fs::write(cache.join("Logisim-ITA.jar"), b"wrong installation").unwrap();
    assert!(launcher.facts().runtime().is_err());
    assert!(launcher.java_executable("java").is_absolute());
}
