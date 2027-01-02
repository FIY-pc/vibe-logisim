//! Circuit operations shared by the workbench and independent programs.
//! A workspace owns either a file or a private branch of a host document.
//! Both use the same drafts, connection checks and isolated experiments.
mod compatibility;
pub mod contract;
mod draft;
mod drawing;
mod edit;
mod experiments;
pub mod fragment;
mod interface;
mod management;
mod memory;
pub mod outline;
pub mod package;
mod peripherals;
pub mod picture;
#[cfg(test)]
mod rewire_test;
pub mod run;
mod schematic;

pub use experiments::Experiments;
pub use interface::verify_mouse_pins;
pub use management::{LibraryConsent, circuit_library, jar_info, jar_library, usable_group};

use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use vibe_circuit_document::{
    Document, Edit, FileStamp, PreparedEdit, RevisionIdentity, SourceStatus,
};
use vibe_logisim_runtime::{Launcher, LibraryPaths, LibrarySnapshot, Native, RuntimeFacts, rewire};

#[derive(Debug, Serialize)]
pub struct Error {
    pub code: String,
    pub message: String,
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
fn err(code: &str, message: impl ToString) -> Error {
    Error {
        code: code.into(),
        message: message.to_string(),
    }
}
pub fn invalid(message: impl ToString) -> Error {
    err("INVALID_REQUEST", message)
}
impl From<vibe_circuit_document::Error> for Error {
    fn from(e: vibe_circuit_document::Error) -> Self {
        err(
            serde_json::to_value(&e).unwrap_or_default()["code"]
                .as_str()
                .unwrap_or("DOCUMENT"),
            e,
        )
    }
}
fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid(format!("Missing {k}")))
}

fn open_document(path: &Path) -> Result<Document> {
    Document::open(path).map_err(|error| match error {
        vibe_circuit_document::Error::InvalidFile(issue) => {
            let detail = issue.english_detail;
            let message = match issue.xml_line {
                Some(line) => format!("Malformed XML on line {line}. {detail}"),
                None => detail,
            };
            err("INVALID_DOCUMENT", message)
        }
        other => other.into(),
    })
}

fn installed_resources(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    let prefix = bin.parent()?;
    // A wheel owns its resources even if the optional bridge is missing.
    // Never fall through to a JAR in the checkout that built the binary.
    if bin.ends_with("vibelogisim/bin") {
        return Some(prefix.to_owned());
    }
    let share = prefix.join("share/vibelogisim");
    share.join("native/src").is_dir().then_some(share)
}

#[test]
fn installed_resources_follow_the_binary_even_without_bridge_sources() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("site-packages/vibelogisim");
    let share = dir.path().join("share/vibelogisim");
    assert_eq!(installed_resources(&dir.path().join("bin/vibe-sdk")), None);
    std::fs::create_dir_all(share.join("native/src")).unwrap();
    assert_eq!(
        installed_resources(&dir.path().join("bin/vibe-sdk")),
        Some(share)
    );
    assert_eq!(
        installed_resources(&package.join("bin/vibe-sdk.exe")),
        Some(package)
    );
}

fn resource_root() -> PathBuf {
    if let Some(root) = std::env::var_os("VIBE_WORKBENCH_RESOURCES") {
        return root.into();
    }
    let exe = std::env::current_exe().ok();
    if let Some(root) = exe.as_deref().and_then(installed_resources) {
        return root;
    }
    // Distributable binaries must not embed the build machine's source path.
    // A bare binary can use adjacent resources but never the caller's directory.
    #[cfg(feature = "standalone")]
    {
        exe.as_deref()
            .and_then(Path::parent)
            .map(Path::to_owned)
            .unwrap_or_else(|| std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()))
    }
    #[cfg(not(feature = "standalone"))]
    {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(2)
            .unwrap()
            .into()
    }
}

fn native() -> Native {
    let root = resource_root();
    let cache = [
        "VIBE_SDK_CACHE",
        "LOCALAPPDATA",
        "XDG_CACHE_HOME",
        "HOME",
        "USERPROFILE",
    ]
    .into_iter()
    .find_map(|key| std::env::var_os(key).map(|v| (key, PathBuf::from(v))))
    .map(|(key, path)| match key {
        "HOME" | "USERPROFILE" => path.join(".cache/vibe-logisim/sdk"),
        "VIBE_SDK_CACHE" => path,
        _ => path.join("vibe-logisim/sdk"),
    })
    .unwrap_or_else(|| root.join(".workbench-cache/sdk"));
    Native::with_launcher(Launcher::new(RuntimeFacts::sdk(root), cache))
}

struct Draft {
    base: RevisionIdentity,
    doc: Document,
}
// Only standalone projects own file I/O. Even a real, canonical path on
// a host branch is just the base directory for resolving dependencies.
struct Storage {
    source: Option<FileStamp>,
    origin: LibraryPaths,
    // Keep bindings across discarded drafts and undo. An old draft or redo
    // may select a different set of descriptors but never a different file.
    bindings: HashMap<Vec<String>, LibrarySnapshot>,
    loaded_external: bool,
    images: package::images::Imports,
}

struct Project {
    doc: Document,
    libraries: LibrarySnapshot,
    drafts: HashMap<String, Draft>,
    storage: Option<Storage>,
}

fn host_owned() -> Error {
    err(
        "HOST_OWNED",
        "The workbench manages project files. Apply your changes to the workbench.",
    )
}
fn dependencies(doc: &Document) -> Result<LibrarySnapshot> {
    let libraries = LibrarySnapshot::read(&doc.snapshot()).map_err(|e| err("LIBRARIES", e))?;
    if !libraries.complete() {
        return Err(err("LIBRARIES", "Some project dependencies are missing."));
    }
    Ok(libraries)
}
impl Project {
    fn verify(&self) -> Result<()> {
        if let Some(storage) = &self.storage
            && let Some(path) = self.doc.path.as_ref()
            && (storage.source.is_none()
                || FileStamp::at(path).ok() != storage.source
                || !matches!(self.doc.source_status(), SourceStatus::Unchanged { .. }))
        {
            return Err(err(
                "EXTERNAL_CHANGE",
                "The source file has changed. Reopen it and review the changes.",
            ));
        }
        if dependencies(&self.doc)? != self.libraries {
            return Err(err(
                "LIBRARIES",
                "An external library has changed. Reopen the project and review the changes.",
            ));
        }
        Ok(())
    }
    fn open(req: &Value) -> Result<Self> {
        let (doc, origin) = if req["op"] == "new" {
            (
                Document::new("untitled.circ".into()),
                LibraryPaths::default(),
            )
        } else if req["op"] == "newFromCircuit" {
            interface::new_from_circuit(req)?
        } else {
            (
                open_document(Path::new(text(req, "path")?))?,
                LibraryPaths::default(),
            )
        };
        if doc
            .library_descriptors()
            .iter()
            .any(|d| !d.starts_with('#'))
            && req["trustLibraries"] != true
        {
            return Err(err(
                "UNTRUSTED_LIBRARY",
                "This project references external libraries that may execute Java code. Verify their source before setting trust_libraries=True.",
            ));
        }
        let source = doc
            .path
            .as_ref()
            .map(|p| FileStamp::at(p))
            .transpose()
            .map_err(|e| err("IO", e))?;
        let libraries = dependencies(&doc)?;
        let file = Self {
            doc,
            libraries,
            drafts: HashMap::new(),
            storage: Some(Storage {
                source,
                origin,
                bindings: HashMap::new(),
                loaded_external: false,
                images: Default::default(),
            }),
        };
        file.verify()?;
        Ok(file)
    }

    fn view(&self) -> Result<Value> {
        let mut result = view(&self.doc)?;
        result["dependencies"] = json!(self.libraries.fingerprint());
        Ok(result)
    }
}

fn view(doc: &Document) -> Result<Value> {
    Ok(json!(doc.view()?))
}

/// One document, including private drafts, independent experiments and undo.
/// A host branch shares the source and its library resolution, never history.
pub struct Workspace {
    project: Option<Project>,
    runtime: Native,
    experiments: Experiments,
}

impl Default for Workspace {
    fn default() -> Self {
        Self::new()
    }
}
impl Workspace {
    pub fn new() -> Self {
        Self::standalone(None)
    }

    /// Re-evaluate installed resources for each new independent session.
    pub fn standalone(worker: Option<vibe_logisim_runtime::IdleWorker>) -> Self {
        Self {
            project: None,
            runtime: native().with_idle_worker(worker),
            experiments: Experiments::default(),
        }
    }

    /// Fork an already admitted document, including unsaved edits. Only the
    /// host can publish the result. No request can rebind this workspace to
    /// another file, import from a caller-supplied path, save or export.
    pub fn from_document(document: Document) -> Result<Self> {
        Self::branch(document, native())
    }

    /// Use the host's installation and runtime selection for both observations
    /// and independent experiments, without borrowing its live simulation.
    pub fn from_document_with_launcher(document: Document, launcher: Launcher) -> Result<Self> {
        Self::branch(document, Native::with_launcher(launcher))
    }

    fn branch(document: Document, runtime: Native) -> Result<Self> {
        let doc = document.fork();
        let libraries = dependencies(&doc)?;
        Ok(Self {
            project: Some(Project {
                doc,
                libraries,
                drafts: HashMap::new(),
                storage: None,
            }),
            runtime,
            experiments: Experiments::default(),
        })
    }

    fn project(&self) -> Result<&Project> {
        let project = self
            .project
            .as_ref()
            .ok_or_else(|| invalid("No project is open."))?;
        project.verify()?;
        Ok(project)
    }

    /// The exact document after local apply, excluding any uncommitted draft.
    /// The host must still validate the original document occurrence before
    /// publishing, even if the active document has identical bytes.
    pub fn document(&self) -> Result<&Document> {
        Ok(&self.project()?.doc)
    }

    /// Check the full local library identity against a host snapshot.
    /// Unlike the portable fingerprint, this distinguishes identical copies.
    pub fn libraries(&self) -> Result<&LibrarySnapshot> {
        Ok(&self.project()?.libraries)
    }

    /// Prepare a host transaction without changing the workbench, consuming
    /// this draft, or restarting any experiment. Apply the patch against the
    /// original document, using the host's own history and save policy.
    pub fn prepared(&self, req: &Value) -> Result<(Document, PreparedEdit)> {
        if req["op"] != "apply" {
            return Err(invalid("Submit a draft."));
        }
        let project = self.project()?;
        let draft = project
            .drafts
            .get(text(req, "draft")?)
            .ok_or_else(|| invalid("The draft is closed."))?;
        draft.doc.check(text(req, "revision")?)?;
        Ok(project
            .doc
            .prepare_fork(&draft.base, &draft.doc, text(req, "title")?)?)
    }

    /// Same metadata and library fingerprint returned by opening a file.
    pub fn view(&self) -> Result<Value> {
        self.project()?.view()
    }

    /// Consume an independent file session. A host branch cannot be rebound.
    /// Everything except an empty compatibility process dies with this owner.
    pub async fn release(mut self) -> Option<vibe_logisim_runtime::IdleWorker> {
        self.experiments.shutdown().await;
        let project = self.project.take()?;
        if project.storage?.loaded_external
            || project.libraries != LibrarySnapshot::default()
            || project
                .doc
                .library_descriptors()
                .iter()
                .any(|d| !d.starts_with('#'))
        {
            return None;
        }
        self.runtime.release_worker().await
    }

    pub async fn shutdown(&mut self) {
        self.experiments.shutdown().await;
        self.runtime.shutdown().await;
    }
    pub async fn request(&mut self, req: &Value) -> Result<Value> {
        let op = text(req, "op")?;
        if op == "outline" && self.project.is_none() {
            return outline::inspect(
                Path::new(text(req, "path")?),
                req["circuit"].as_str(),
                req["json"] == true,
            );
        }
        if op == "inspect" && self.project.is_none() {
            let doc = open_document(Path::new(text(req, "path")?))?;
            let mut result = view(&doc)?;
            result["dependencies"] = Value::Null;
            return Ok(result);
        }
        if matches!(op, "open" | "new" | "newFromCircuit") {
            if self.project.is_some() {
                return Err(invalid("A project is already open."));
            }
            let project = Project::open(req)?;
            let result = project.view()?;
            self.project = Some(project);
            return Ok(result);
        }
        let f = self
            .project
            .as_mut()
            .ok_or_else(|| invalid("No project is open."))?;
        if op == "importCircuit" && f.storage.is_none() {
            return Err(host_owned());
        }
        if matches!(
            op,
            "read" | "tick" | "set" | "until" | "reset" | "stop" | "device" | "renderRun"
        ) {
            return self
                .experiments
                .command(&f.doc, req)
                .await
                .map_err(|e| err("SIMULATION", e));
        }
        let draft = req["draft"].as_str();
        if op == "discard" {
            f.drafts.remove(text(req, "draft")?);
            return Ok(Value::Null);
        }
        f.verify()?;
        let expected = text(req, "revision")?;
        let doc = if let Some(id) = draft {
            &mut f
                .drafts
                .get_mut(id)
                .ok_or_else(|| invalid("The draft is closed."))?
                .doc
        } else {
            &mut f.doc
        };
        doc.check(expected)?;
        let link = op == "edit"
            && draft.is_some()
            && matches!(
                req["edit"]["kind"].as_str(),
                Some("addCircuitLibrary" | "addJarLibrary")
            );
        if link {
            // Even a failed catalog check may have loaded external Java code.
            f.storage.as_mut().ok_or_else(host_owned)?.loaded_external = true;
        }
        let pinned = f
            .storage
            .as_ref()
            .filter(|s| draft.is_some() && !s.bindings.is_empty())
            .and_then(|s| s.bindings.get(&management::key(doc)));
        let binding = pinned.unwrap_or(&f.libraries);
        if pinned.is_some() && dependencies(doc)? != *binding {
            return Err(err(
                "LIBRARIES",
                "An external library referenced by the draft has changed.",
            ));
        }
        match op {
            "definitionHashes" => Ok(json!(doc.definition_hashes()?)),
            "symbol" => {
                let data =
                    interface::drawing::describe(&mut self.runtime, doc, text(req, "circuit")?)
                        .await?;
                f.verify()?;
                Ok(data)
            }
            "source" if draft.is_none() => Ok(json!(
                std::str::from_utf8(doc.bytes())
                    .map_err(|_| invalid("The source file is not UTF-8."))?
            )),
            "draftSource" if draft.is_some() => Ok(json!(
                std::str::from_utf8(doc.bytes()).map_err(|_| invalid("The draft is not UTF-8."))?
            )),
            "render" => {
                let result =
                    schematic::render(&doc.snapshot(), req, None).map_err(|e| err("RENDER", e))?;
                f.verify()?;
                Ok(result)
            }
            "picture" | "draftPicture" if (op == "draftPicture") == draft.is_some() => {
                use base64::{Engine, engine::general_purpose::STANDARD};
                let sheet = text(req, "circuit")?;
                let trial = picture::trial(req)?;
                let revision = doc.snapshot();
                if self.runtime.refresh_snapshot(&revision).map_err(invalid)? != *binding {
                    return Err(err(
                        "LIBRARIES",
                        "An external library has changed. Reopen the project and review the changes.",
                    ));
                }
                let (mut info, png) = match req.get("focus") {
                    Some(focus) => {
                        picture::render_focused(
                            &mut self.runtime,
                            &revision,
                            sheet,
                            trial.as_ref(),
                            focus,
                        )
                        .await
                    }
                    None => {
                        picture::render(&mut self.runtime, &revision, sheet, trial.as_ref()).await
                    }
                }
                .map_err(invalid)?;
                f.verify()?;
                info["png"] = json!(STANDARD.encode(png));
                info["revision"] = json!(revision.revision());
                Ok(info)
            }
            "properties" => {
                let fields = edit::properties(
                    &mut self.runtime,
                    doc,
                    text(req, "circuit")?,
                    text(req, "component")?,
                )
                .await?;
                f.verify()?;
                Ok(fields)
            }
            "romWords" => memory::read(doc, req),
            "fragment" => {
                let result =
                    fragment::request(&mut self.runtime, &mut self.experiments, doc, req).await?;
                if req.get("start").is_none() {
                    f.verify()?;
                }
                Ok(result)
            }
            "observe" => {
                let revision = doc.snapshot();
                let circuit = text(req, "circuit")?;
                if req["mode"] == "static" {
                    let diagnostics = vibe_logisim_runtime::evaluation::clocked::check_circuit(
                        &revision, circuit,
                    )
                    .map_err(|e| err("OBSERVATION", e))?;
                    f.verify()?;
                    return Ok(json!({
                        "circuit": circuit,
                        "revision": revision.revision(),
                        "diagnostics": diagnostics,
                    }));
                }
                let snapshot = req["mode"] == "snapshot";
                let observation = if snapshot || req["mode"] == "electrical" {
                    self.runtime.electrical(&revision, circuit).await
                } else {
                    self.runtime.layout(&revision, circuit).await
                };
                let v = match observation {
                    Ok(v) => v,
                    Err(reason) => {
                        // A limited view can compare file revisions, never route
                        // a wire or override the result from an installed reader.
                        if snapshot
                            && f.storage.is_some()
                            && let Err(help) = self
                                .runtime
                                .facts()
                                .runtime_for_version(revision.source_version().as_deref())
                        {
                            let data = vibe_logisim_runtime::evaluation::clocked::sheet_snapshot(
                                &revision, circuit,
                            )
                            .map_err(|why| {
                                err(
                                    "OBSERVATION",
                                    format!("{}。{help}", why.trim_end_matches('。')),
                                )
                            })?;
                            f.verify()?;
                            return Ok(data);
                        }
                        return Err(err("OBSERVATION", reason));
                    }
                };
                f.verify()?;
                let scene = rewire::Observation::read(v).map_err(|e| err("OBSERVATION", e))?;
                let mut focus = v["focus"].clone();
                focus["uncertainNets"] = json!(scene.uncertain_ids());
                let sources = scene.sources();
                if let Some(parts) = focus["components"].as_array_mut() {
                    for (component, part) in parts.iter_mut().zip(&scene.components) {
                        if let Some(ends) = component["ends"].as_array_mut() {
                            for (end, terminal) in ends.iter_mut().zip(&part.ends) {
                                end["wholeSource"] = json!(
                                    sources
                                        .get(&(part.id.clone(), terminal.index))
                                        .map(|(id, port, _)| json!({"component":id,"port":port}))
                                );
                            }
                        }
                    }
                }
                Ok(focus)
            }
            "start" => self
                .experiments
                .start(doc, req, || {
                    Native::with_launcher(self.runtime.launcher().clone())
                })
                .await
                .map_err(|e| err("SIMULATION", e)),
            "fork" if draft.is_none() => {
                let id = uuid::Uuid::new_v4().to_string();
                f.drafts.insert(
                    id.clone(),
                    Draft {
                        base: f.doc.revision_identity(),
                        doc: f.doc.fork(),
                    },
                );
                Ok(json!({"id":id,"view":view(&f.doc)?}))
            }
            "apply" if draft.is_some() => {
                let id = text(req, "draft")?;
                let preview = &f.drafts[id];
                let libraries = binding.clone();
                f.doc
                    .apply_fork(&preview.base, &preview.doc, text(req, "title")?)?;
                f.libraries = libraries;
                f.drafts.remove(id);
                f.view()
            }
            "extract" | "draw" | "setSymbol" | "insertBefore" | "insertAfter" | "loadRom"
            | "importCircuit" | "specializePath" | "specialize" | "replaceInput" | "connect"
            | "route" | "connectAt" | "connectMany" | "routeMany" | "edit"
                if draft.is_some() =>
            {
                let (preview, mut result) = management::stage(
                    &mut self.runtime,
                    doc,
                    op,
                    req,
                    f.storage.as_ref().map(|s| &s.bindings),
                )
                .await?;
                if link {
                    let current = binding.clone();
                    let libraries = dependencies(&preview)?;
                    let bindings = &mut f.storage.as_mut().unwrap().bindings;
                    bindings.entry(management::key(doc)).or_insert(current);
                    if *bindings
                        .entry(management::key(&preview))
                        .or_insert_with(|| libraries.clone())
                        != libraries
                    {
                        return Err(err(
                            "LIBRARIES",
                            "An external library has changed. Reopen the project and review the changes.",
                        ));
                    }
                    result["dependencies"] = json!(libraries.fingerprint());
                }
                f.verify()?;
                f.drafts.get_mut(text(req, "draft")?).unwrap().doc = preview;
                Ok(result)
            }
            "undo" | "redo" if draft.is_none() => {
                let mut candidate = doc.clone();
                if op == "undo" {
                    candidate.undo(expected)?;
                } else {
                    candidate.redo(expected)?;
                }
                if let Some(binding) = f
                    .storage
                    .as_ref()
                    .and_then(|s| s.bindings.get(&management::key(&candidate)))
                {
                    if dependencies(&candidate)? != *binding {
                        return Err(err(
                            "LIBRARIES",
                            "Undo or redo would reference an external library that has changed.",
                        ));
                    }
                    f.libraries = binding.clone();
                }
                *doc = candidate;
                f.view()
            }
            "export" if draft.is_none() => package::export(f, req, self.runtime.launcher()).await,
            "importImage" if draft.is_some() => {
                let storage = f.storage.as_mut().ok_or_else(host_owned)?;
                peripherals::import_image(&mut storage.images, req)
            }
            "save" if draft.is_none() => {
                let storage = f.storage.as_mut().ok_or_else(host_owned)?;
                let destination = if req["path"].is_null() {
                    None
                } else {
                    Some(Path::new(text(req, "path")?))
                };
                let new_target = destination.filter(|target| Some(*target) != doc.path.as_deref());
                if let Some(target) = new_target {
                    if !matches!(target.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
                    {
                        return Err(err(
                            "EXTERNAL_CHANGE",
                            "The save destination already exists or could not be checked.",
                        ));
                    }
                    if doc
                        .path
                        .as_ref()
                        .is_some_and(|p| p.parent() != target.parent())
                    {
                        return Err(invalid(
                            "Save the copy in the same directory. External assets are not moved automatically.",
                        ));
                    }
                    storage
                        .origin
                        .check_save_target(target)
                        .and_then(|()| f.libraries.check_save_target(target))
                        .map_err(|e| err("LIBRARIES", e))?;
                }
                let publication = package::images::Publication::prepare_with_origin(
                    doc,
                    destination,
                    &storage.images,
                    &storage.origin,
                )
                .map_err(|e| err("IMAGE", e))?;
                if !storage.images.is_empty() && dependencies(doc)? != f.libraries {
                    return Err(err(
                        "LIBRARIES",
                        "Saving assets would change circuit library references.",
                    ));
                }
                if let Some(target) = new_target {
                    if doc.path.is_none() {
                        f.libraries = interface::save_new(doc, target, &f.libraries)?;
                    } else {
                        doc.save(expected, Some(target))?;
                    }
                } else {
                    doc.save_to_source(
                        expected,
                        storage
                            .source
                            .as_ref()
                            .ok_or_else(|| invalid("Choose a file to save to."))?,
                    )?;
                }
                publication.commit(&mut storage.images);
                storage.source = doc.last_write().cloned();
                f.view()
            }
            _ => Err(invalid(
                "This operation does not apply to the current project or draft.",
            )),
        }
    }
}
