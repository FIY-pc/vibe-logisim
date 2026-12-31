//! Portable source packages are frozen from the requested draft, never from a stale disk copy.
mod display;
mod guide;
use super::images::Pending;
use crate::{Host, Result};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde_json::{Value, json};
#[cfg(test)]
use std::{io::Read, path::PathBuf};
use std::{
    io::{Cursor, Write},
    path::Path,
};
use vibe_circuit_document::{Document, digest};
pub(crate) use vibe_circuit_services::package::filename;
use vibe_circuit_services::package::{Archive, PACKAGE_LIMIT, Package as SourcePackage};
use vibe_logisim_runtime::LibrarySnapshot;
use xmltree::Element;
use zip::{ZipWriter, write::SimpleFileOptions};
#[derive(Default)]
pub(crate) struct Extras<'a> {
    pub expected_libraries: Option<&'a str>,
    pub panel: Option<&'a str>,
    pub artwork: Option<&'a str>,
    pub native_display: bool,
}

struct Package {
    source: SourcePackage,
    guide: guide::Guide,
}
impl std::ops::Deref for Package {
    type Target = SourcePackage;
    fn deref(&self) -> &Self::Target {
        &self.source
    }
}
impl Package {
    fn new(doc: &Document, pending: &Pending) -> Result<Self> {
        let source = SourcePackage::new(doc, &pending.0)?;
        let guide = guide::Guide::inspect(&source);
        Ok(Self { source, guide })
    }
    fn add_entry(&mut self, name: String, bytes: Vec<u8>) -> Result<()> {
        Ok(self.source.add_entry(name, bytes)?)
    }
}
pub(crate) fn export_target(path: &Path) -> Result<Value> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            if !metadata.is_file() || metadata.len() > PACKAGE_LIMIT as u64 {
                return Err("请选择普通 ZIP 文件".into());
            }
            let bytes = std::fs::read(path).map_err(|_| "无法读取目标文件")?;
            Ok(json!({"revision":digest(&bytes)}))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({"revision":null})),
        Err(_) => Err("无法检查保存位置".into()),
    }
}
impl Host {
    // Runs may still be displaying the previous library after a disk edit.
    // Do not switch the user's simulation or ship a different circuit.
    fn publication_sources(&self, doc: &Document) -> Result<LibrarySnapshot> {
        if doc
            .library_descriptors()
            .iter()
            .all(|desc| desc.starts_with('#'))
        {
            return Ok(LibrarySnapshot::default());
        }
        let libraries = LibrarySnapshot::read(&doc.snapshot())?;
        if self
            .simulation
            .run()
            .is_some_and(|run| run.document_id == doc.id && run.revision == doc.revision())
            && self
                .simulation
                .signal_page(doc, &libraries, None, 0, 1)
                .is_none()
        {
            return Err("当前组件库和仿真使用的版本不一致，请重新核对后导出".into());
        }
        Ok(libraries)
    }
    pub(crate) async fn project_info(&self, id: &str, revision: &str) -> Result<Value> {
        let doc = self
            .workspace
            .lock()
            .await
            .get(id)
            .map_err(|e| e.to_string())?
            .clone();
        doc.check(revision).map_err(|e| e.to_string())?;
        let view = doc.view().map_err(|e| e.to_string())?;
        let dependencies = self.publication_sources(&doc);
        let mut package = Package::new(&doc, &self.pending_images(id))?;
        let library_revision = match dependencies {
            Ok(libraries) => Some(libraries.fingerprint()),
            Err(error) => {
                package.source.issues.push(error.to_string());
                None
            }
        };
        let native = self.native.lock().await;
        let version = doc.snapshot().source_version();
        let runtime_available = native
            .facts()
            .runtime_for_version(version.as_deref())
            .is_ok();
        let pictures = !package.guide.pictures.is_empty();
        Ok(json!({
            "documentId": id,
            "revision": revision,
            "name": view.name,
            "path": view.path,
            "dirty": view.dirty,
            "circuits": view.circuits.len(),
            "hasPictureDisplays": pictures,
            "originalLimitations": package.guide.limitations(),
            "libraryRevision": library_revision,
            "pictureExportAvailable": pictures && runtime_available && native.launcher().can_export_display(version.as_deref()),
            "builtInLibraries": view.libraries.iter().filter(|l| l.descriptor.starts_with('#')).count(),
            "libraries": package.libraries,
            "issues": package.issues,
            "exportable": package.issues.is_empty(),
            "runtimeAvailable": runtime_available,
            "runtimeVersion": native.observed_version(),
            "sourceStatus": doc.source_status(),
            "entry": package.main,
        }))
    }
    pub(crate) async fn project_export(
        &self,
        id: &str,
        revision: &str,
        path: Option<&Path>,
        expected_revision: Option<&str>,
        extras: Extras<'_>,
    ) -> Result<Value> {
        let doc = self
            .workspace
            .lock()
            .await
            .get(id)
            .map_err(|e| e.to_string())?
            .clone();
        doc.check(revision).map_err(|e| e.to_string())?;
        let dependencies = self.publication_sources(&doc)?;
        if extras
            .expected_libraries
            .is_some_and(|expected| dependencies.fingerprint() != expected)
        {
            return Err("选择保存位置期间组件库已改变，请核对后重新导出".into());
        }
        let mut package = Package::new(&doc, &self.pending_images(id))?;
        if extras.native_display {
            if !package.issues.is_empty() {
                return Err(package.issues.join("\n").into());
            }
            let launcher = self.native.lock().await.launcher().clone();
            // The entry document selects one reader for its entire dependency
            // graph, even if the only display is in a different-version library.
            let version = doc.snapshot().source_version();
            package
                .include_displays(&launcher, version.as_deref())
                .await
                .map_err(|error| error.with_context(json!("pictureCopy")))?;
        }
        if let Some(raw) = extras.artwork {
            let bytes =
                super::artwork::encode(&doc, raw, &digest(&package.entries[&package.main]))?;
            package.add_entry(format!("{}.view.json", package.main), bytes)?;
        }
        if let Some(raw) = extras.panel {
            if raw.len() > 1024 * 1024 {
                return Err("外设描述超过 1 MiB".into());
            }
            let profile: Value = serde_json::from_str(raw).map_err(|_| "无法读取外设描述")?;
            if profile["version"] != 1
                || !profile["device"].is_string()
                || !profile["inputs"].is_object()
                || !profile["outputs"].is_object()
                || !profile["commit"].is_string()
            {
                return Err("外设描述格式无效".into());
            }
            // Always place the frozen descriptor beside the actual archive entry,
            // even after sanitizing the source name and rewriting library paths.
            let name = format!("{}.panel.json", package.main);
            // Keep the order of the user's summary fields.
            package.add_entry(name, raw.as_bytes().to_vec())?;
        }
        let opening_hint = package.add_guide()?;
        // Unpack and exercise a fresh copy without holding any workspace or
        // simulator locks. Revalidate the source after verification completes.
        let (
            package,
            Archive {
                bytes,
                verification,
            },
        ) = tokio::task::spawn_blocking(move || {
            package.archive().map(|archive| (package, archive))
        })
        .await
        .map_err(|_| "未能检查工程包，请重试")??;
        // Bind publication to the exact draft reviewed when export was requested.
        let workspace = self.workspace.lock().await;
        let current = workspace.get(id)?;
        current.check(revision)?;
        if current.instance() != doc.instance()
            || !doc.revision_identity().matches(current)
            || self.publication_sources(current)? != dependencies
        {
            return Err("导出期间工程或组件库已改变，请重新核对后导出".into());
        }
        let name = format!(
            "{}.zip",
            filename(
                doc.view()
                    .map_err(|e| e.to_string())?
                    .name
                    .trim_end_matches(".circ"),
                "circuit"
            )
        );
        let Some(path) = path else {
            return Ok(
                json!({"name":name,"data":B64.encode(bytes),"entry":package.main,"openingHint":opening_hint,"verification":verification}),
            );
        };
        if path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("zip"))
        {
            return Err("请以 .zip 保存工程包".into());
        }
        let parent = path
            .parent()
            .ok_or("请选择保存目录")?
            .canonicalize()
            .map_err(|_| "保存目录不可用")?;
        let path = parent.join(path.file_name().ok_or("请选择文件名")?);
        if doc.path.as_ref() == Some(&path) || package.known.contains_key(&path) {
            return Err("不能覆盖工程源文件或组件库".into());
        }
        crate::app::exports::save_archive(&path, &bytes, expected_revision)?;
        Ok(
            json!({"saved":true,"name":name,"bytes":bytes.len(),"entry":package.main,"openingHint":opening_hint,"verification":verification}),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn circuit(libraries: &str, name: &str) -> Vec<u8> {
        let toolbar = if libraries.is_empty() {
            ""
        } else {
            r#"<toolbar><tool lib="1" name="unit"/></toolbar>"#
        };
        format!(r##"<project source="2.7.1" version="1.0"><lib desc="#Wiring" name="0"/>{libraries}{toolbar}<main name="{name}"/><circuit name="{name}"/></project>"##).into_bytes()
    }
    #[test]
    fn archive_names_work_on_windows_and_keep_extensions() {
        assert_eq!(filename("CON.circ", "circuit.circ"), "_CON.circ");
        let name = filename(&format!("{}.jar", "库".repeat(100)), "library.jar");
        assert!(name.len() < 180);
        assert!(name.ends_with(".jar"));
    }
    #[tokio::test]
    async fn display_in_a_newer_library_uses_the_entry_documents_reader() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::create_dir(root.join("native")).unwrap();
        std::fs::write(
            root.join("native")
                .join(vibe_logisim_runtime::LEGACY_RUNTIME),
            b"legacy",
        )
        .unwrap();
        std::fs::write(root.join("native/vibe-display.jar"), b"extension").unwrap();
        std::fs::write(
            root.join("product.json"),
            json!({
                "schema":1, "builtinEditor":true,
                "logisimLegacy":{"sha256":digest(b"legacy")},
                "displayJarSha256":digest(b"extension")
            })
            .to_string(),
        )
        .unwrap();
        // Only 2.15 is installed. It loads the 2.16 library in the same process.
        let source = root.join("board.circ");
        std::fs::write(
            &source,
            r##"<project source="2.15.0.2.exe" version="1.0">
          <lib name="1" desc="file#screen.circ"/><main name="main"/>
          <circuit name="main"><comp lib="1" name="screen" loc="(120,80)"/></circuit>
        </project>"##,
        )
        .unwrap();
        std::fs::write(root.join("screen.circ"), r##"<project source="2.16.2.2.jar" version="1.0">
          <lib name="5" desc="#I/O"/><main name="screen"/><circuit name="screen">
          <comp lib="5" name="DotMatrix" loc="(80,80)">
            <a name="matrixcols" val="4"/><a name="inputtype" val="row"/><a name="matrixrows" val="2"/>
            <a name="vibePicture" val='{"version":1,"label":"Dot","x":{"offset":24,"step":1},"y":{"offset":20,"step":3},"size":40}'/>
          </comp></circuit></project>"##).unwrap();
        let host = Host::new(root.into(), root.join("state"), None).unwrap();
        let doc = host
            .dispatch(crate::DocumentRequest::Open { path: source })
            .await
            .unwrap();
        let id = doc["id"].as_str().unwrap();
        let rev = doc["revision"].as_str().unwrap();
        let info = host.project_info(id, rev).await.unwrap();
        assert_eq!(info["runtimeAvailable"], true);
        assert_eq!(info["pictureExportAvailable"], true);
        let result = host
            .project_export(
                id,
                rev,
                None,
                None,
                Extras {
                    native_display: true,
                    ..Extras::default()
                },
            )
            .await
            .unwrap();
        let bytes = B64.decode(result["data"].as_str().unwrap()).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut nested = String::new();
        zip.by_name("logisim/libraries/1-screen.circ")
            .unwrap()
            .read_to_string(&mut nested)
            .unwrap();
        assert!(nested.contains("jar#vibe-display.jar#vibe.display.PictureLibrary"));
        host.shutdown().await;
    }
    #[test]
    fn archive_is_portable_and_freezes_draft_and_nested_dependencies() {
        let temp = tempfile::tempdir().unwrap();
        let a = temp.path().join("a.circ");
        let b = temp.path().join("b.circ");
        let jar = temp.path().join("logic.jar");
        std::fs::write(&jar, b"synthetic library bytes").unwrap();
        std::fs::write(
            &b,
            circuit(r#"<lib name="1" desc="jar#logic.jar#Logic"/>"#, "unit"),
        )
        .unwrap();
        let source = circuit(r#"<lib name="1" desc="file#b.circ"/>"#, "main");
        std::fs::write(&a, &source).unwrap();
        let draft = circuit(r#"<lib name="1" desc="file#b.circ"/>"#, "draft");
        let doc = Document::from_bytes("a.circ".into(), Some(a.clone()), draft, false).unwrap();
        let mut package = Package::new(&doc, &Pending::default()).unwrap();
        assert!(package.issues.is_empty());
        assert_eq!(package.libraries.len(), 2);
        assert!(package.add_guide().unwrap().contains("JAR"));
        let guide = std::str::from_utf8(&package.entries["README.txt"]).unwrap();
        assert!(guide.contains("外部 JAR") && guide.contains("project/a.circ"));
        assert!(!guide.contains("logisim/") && !guide.contains("自定义面板"));
        let bytes = package.archive().unwrap().bytes;
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut root = String::new();
        archive
            .by_name("project/a.circ")
            .unwrap()
            .read_to_string(&mut root)
            .unwrap();
        assert!(root.contains("draft"));
        assert!(root.contains("file#libraries/1-b.circ"));
        assert!(!root.contains(temp.path().to_str().unwrap()));
        let mut dependency = String::new();
        archive
            .by_name("project/libraries/1-b.circ")
            .unwrap()
            .read_to_string(&mut dependency)
            .unwrap();
        assert!(dependency.contains("jar#2-logic.jar#Logic"));
        let mut blob = Vec::new();
        archive
            .by_name("project/libraries/2-logic.jar")
            .unwrap()
            .read_to_end(&mut blob)
            .unwrap();
        assert_eq!(blob, b"synthetic library bytes");
        assert_eq!(std::fs::read(&a).unwrap(), source);
        std::fs::remove_file(&jar).unwrap();
        assert!(
            Package::new(&doc, &Pending::default())
                .unwrap()
                .archive()
                .is_err()
        );
    }
    #[tokio::test]
    async fn export_guards_revision_and_target_without_saving_source() {
        let temp = tempfile::tempdir().unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let doc = host
            .dispatch(crate::DocumentRequest::New {
                name: "draft.circ".into(),
            })
            .await
            .unwrap();
        let id = doc["id"].as_str().unwrap();
        let rev = doc["revision"].as_str().unwrap();
        let profile =
            json!({"version":1,"device":"Meter","inputs":{},"outputs":{"Count":4},"commit":""});
        let result = host
            .project_export(
                id,
                rev,
                None,
                None,
                Extras {
                    panel: Some(&profile.to_string()),
                    ..Extras::default()
                },
            )
            .await
            .unwrap();
        let bytes = B64.decode(result["data"].as_str().unwrap()).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let name = format!("{}.panel.json", result["entry"].as_str().unwrap());
        let contents: Value = serde_json::from_reader(zip.by_name(&name).unwrap()).unwrap();
        assert_eq!(contents, profile);
        assert!(result["openingHint"].as_str().unwrap().contains("作品设置"));
        assert!(
            host.project_export(
                id,
                rev,
                None,
                None,
                Extras {
                    panel: Some("{}"),
                    ..Extras::default()
                }
            )
            .await
            .is_err()
        );
        let target = temp.path().join("out.zip");
        assert!(
            host.project_export(id, "stale", Some(&target), None, Extras::default())
                .await
                .is_err()
        );
        assert!(!target.exists());
        let saved = host
            .project_export(id, rev, Some(&target), None, Extras::default())
            .await
            .unwrap();
        assert!(!saved["openingHint"].as_str().unwrap().contains("作品设置"));
        assert!(
            host.project_export(id, rev, Some(&target), None, Extras::default())
                .await
                .is_err()
        );
        let previous = export_target(&target).unwrap()["revision"]
            .as_str()
            .unwrap()
            .to_owned();
        std::fs::write(&target, b"new user content").unwrap();
        assert!(
            host.project_export(id, rev, Some(&target), Some(&previous), Extras::default())
                .await
                .is_err()
        );
        assert_eq!(std::fs::read(&target).unwrap(), b"new user content");
        assert!(host.workspace.lock().await.get(id).unwrap().path.is_none());
    }
    #[tokio::test]
    async fn a_changed_library_invalidates_the_choice_before_any_copy_is_written() {
        let temp = tempfile::tempdir().unwrap();
        let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
        let source = temp.path().join("board.circ");
        let library = temp.path().join("child.circ");
        let target = temp.path().join("board.zip");
        std::fs::write(&library, circuit("", "unit")).unwrap();
        std::fs::write(
            &source,
            circuit(r#"<lib name="1" desc="file#child.circ"/>"#, "main"),
        )
        .unwrap();
        let doc = host
            .dispatch(crate::DocumentRequest::Open { path: source })
            .await
            .unwrap();
        let id = doc["id"].as_str().unwrap();
        let rev = doc["revision"].as_str().unwrap();
        let info = host.project_info(id, rev).await.unwrap();
        assert_eq!(info["hasPictureDisplays"], false);
        std::fs::write(
            &library,
            r##"<project source="2.7.1" version="1.0">
            <lib name="9" desc="#I/O"/><main name="unit"/><circuit name="unit"/>
            <circuit name="spare"><comp lib="9" name="DotMatrix" loc="(10,10)">
            <a name="vibePicture" val="{}"/></comp></circuit></project>"##,
        )
        .unwrap();
        let current = host.project_info(id, rev).await.unwrap();
        assert_eq!(current["hasPictureDisplays"], true);
        let stale = Extras {
            expected_libraries: info["libraryRevision"].as_str(),
            ..Extras::default()
        };
        let err = host
            .project_export(id, rev, Some(&target), None, stale)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("组件库已改变"), "{err}");
        assert!(!target.exists());
        let checked = Extras {
            expected_libraries: current["libraryRevision"].as_str(),
            ..Extras::default()
        };
        let export = host
            .project_export(id, rev, Some(&target), None, checked)
            .await
            .unwrap();
        assert!(
            export["openingHint"]
                .as_str()
                .unwrap()
                .contains("图片显示器")
        );
        let mut zip = zip::ZipArchive::new(Cursor::new(std::fs::read(target).unwrap())).unwrap();
        let mut guide = String::new();
        zip.by_name("README.txt")
            .unwrap()
            .read_to_string(&mut guide)
            .unwrap();
        assert!(guide.contains("点阵") && !guide.contains("logisim/"));
    }
    #[tokio::test]
    async fn export_keeps_local_records_private_and_binds_source_and_packaged_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let state = temp.path().join("state");
        let host = Host::new(temp.path().into(), state.clone(), None).unwrap();
        let source = temp.path().join("main.circ");
        let library = temp.path().join("part.circ");
        std::fs::write(&library, circuit("", "part")).unwrap();
        let original = circuit(r#"<lib name="1" desc="file#part.circ"/>"#, "main");
        std::fs::write(&source, &original).unwrap();
        let document = host
            .dispatch(crate::DocumentRequest::Open {
                path: source.clone(),
            })
            .await
            .unwrap();
        let id = document["id"].as_str().unwrap();
        let revision = document["revision"].as_str().unwrap();
        let observations = state.join("observations");
        std::fs::create_dir_all(&observations).unwrap();
        let other_document = uuid::Uuid::new_v4().to_string();
        let mut current_observation = String::new();
        for (index, (document_id, record_revision)) in [
            (id, revision),
            (id, "old-revision"),
            (other_document.as_str(), revision),
        ]
        .into_iter()
        .enumerate()
        {
            let record_id = uuid::Uuid::new_v4().to_string();
            if index == 0 {
                current_observation = format!("observations/{record_id}.json");
            }
            let observation = json!({
                "id":record_id,"documentId":document_id,"documentName":"main.circ",
                "documentPath":source,"revision":record_revision,"circuit":"main",
                "rootCircuit":"main","instancePath":[],"viewId":"fixture",
                "frameSequence":1,"createdAt":1.0,"title":"private-title",
                "signals":[{"key":"pin:0","label":"Q","bits":"1"}],
                "frame":{
                    "frameSequence":1,"commandSequence":1,"viewId":"fixture","circuit":"main",
                    "instancePath":[],
                    "clock":{"ticks":1,"running":false,"automatic":false,"pending":false,
                        "frequency":1.0,"actualFrequency":1.0,"oscillating":false,
                        "failure":{"code":"OSCILLATING","message":source}},
                    "components":[],
                    "image":{"width":1,"height":1,
                        "bounds":{"x":0.0,"y":0.0,"width":1.0,"height":1.0},"scale":1.0},
                    "timing":{"captureMs":0.0,"encodeMs":0.0},"at":1
                }
            });
            std::fs::write(
                observations.join(format!("{record_id}.json")),
                serde_json::to_vec(&observation).unwrap(),
            )
            .unwrap();
        }
        let result = host
            .project_export(id, revision, None, None, Extras::default())
            .await
            .unwrap();
        let bytes = B64.decode(result["data"].as_str().unwrap()).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(zip.len(), 4); // Main, library, manifest and opening instructions.
        assert!(zip.by_name("README.txt").is_ok());
        for index in 0..zip.len() {
            let mut entry = String::new();
            zip.by_index(index)
                .unwrap()
                .read_to_string(&mut entry)
                .unwrap();
            assert!(!entry.contains(temp.path().to_str().unwrap()));
            assert!(!entry.contains("private-title"));
            assert!(!entry.contains(id));
        }
        let read_json = |zip: &mut zip::ZipArchive<Cursor<Vec<u8>>>, name: &str| {
            let mut bytes = Vec::new();
            zip.by_name(name).unwrap().read_to_end(&mut bytes).unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains(temp.path().to_str().unwrap()));
            serde_json::from_slice::<Value>(&bytes).unwrap()
        };
        let metadata = read_json(&mut zip, "project-version.json");
        assert_eq!(metadata["sourceRevision"], revision);
        assert_eq!(metadata["evidence"]["revision"], revision);
        assert_eq!(metadata["evidence"]["scope"], "sourceRevision");
        assert_eq!(metadata["evidence"]["exportedContentVerified"], false);
        assert_eq!(metadata["evidence"]["observationCount"], 0);
        assert!(zip.by_name("evidence/verification.json").is_err());
        assert!(metadata.get("documentId").is_none());
        assert!(zip.by_name(&current_observation).is_err());
        assert!(
            std::fs::read_to_string(state.join(&current_observation))
                .unwrap()
                .contains("private-title")
        );
        let mut packaged = Vec::new();
        zip.by_name("project/main.circ")
            .unwrap()
            .read_to_end(&mut packaged)
            .unwrap();
        assert_eq!(metadata["artifactSha256"], digest(&packaged));
        assert_ne!(metadata["artifactSha256"], revision);
        assert_eq!(std::fs::read(source).unwrap(), original);
    }
    #[tokio::test]
    #[ignore = "requires the installed compatibility JAR and JDK (npm run setup)"]
    async fn export_refuses_a_library_changed_under_the_running_simulation() {
        let temp = tempfile::tempdir().unwrap();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let host = Host::new(root, temp.path().join("state"), None).unwrap();
        let source = temp.path().join("board.circ");
        let library = temp.path().join("part.circ");
        let target = temp.path().join("board.zip");
        let logic = |kind: &str| {
            format!(
                r##"<project source="2.7.1" version="1.0">
            <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
            <main name="unit"/><circuit name="unit">
            <comp lib="0" name="Pin" loc="(100,100)"/>
            <comp lib="1" name="{kind}" loc="(130,100)"/>
            <comp lib="0" name="Pin" loc="(130,100)"><a name="output" val="true"/><a name="facing" val="west"/></comp>
            </circuit></project>"##
            )
        };
        std::fs::write(&library, logic("NOT Gate")).unwrap();
        let original = r#"<project source="2.7.1" version="1.0">
            <lib desc="file#stale/part.circ" name="1"/><main name="main"/>
            <circuit name="main"><comp lib="1" name="unit" loc="(100,100)"/></circuit></project>"#;
        std::fs::write(&source, original).unwrap();
        let doc = host
            .dispatch(crate::DocumentRequest::Open {
                path: source.clone(),
            })
            .await
            .unwrap();
        let id = doc["id"].as_str().unwrap();
        let revision = doc["revision"].as_str().unwrap();
        let run = host
            .dispatch(
                crate::Request::from_value(json!({"op":"simulationStart","documentId":id,
            "revision":revision,"circuit":"main","engine":"compatibility"}))
                .unwrap(),
            )
            .await
            .unwrap();
        let export = || host.project_export(id, revision, Some(&target), None, Extras::default());
        assert_eq!(
            host.project_info(id, revision).await.unwrap()["exportable"],
            true
        );
        export().await.unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(std::fs::read(&target).unwrap())).unwrap();
        assert_eq!(zip.len(), 4);
        assert!(zip.by_name("README.txt").is_ok());
        std::fs::remove_file(&target).unwrap();
        std::fs::write(library, logic("Buffer")).unwrap();
        assert_eq!(
            host.project_info(id, revision).await.unwrap()["exportable"],
            false
        );
        let error = export().await.unwrap_err();
        assert!(error.to_string().contains("仿真"), "{error}");
        assert!(!target.exists());
        assert_eq!(std::fs::read_to_string(source).unwrap(), original);
        assert_eq!(host.simulation.run().unwrap().run_id, run["runId"]);
        host.shutdown().await;
    }

    #[tokio::test]
    #[ignore = "requires the installed compatibility JAR and JDK (npm run setup)"]
    async fn extracted_package_loads_in_logisim_without_original_sources() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        std::fs::create_dir(&source).unwrap();
        let library = circuit("", "unit");
        std::fs::write(source.join("part.circ"), library).unwrap();
        let original = circuit(r#"<lib name="1" desc="file#part.circ"/>"#, "main");
        std::fs::write(source.join("main.circ"), &original).unwrap();
        let doc = Document::from_bytes(
            "main.circ".into(),
            Some(source.join("main.circ")),
            original,
            false,
        )
        .unwrap();
        let package = Package::new(&doc, &Pending::default()).unwrap();
        let archive = package.archive().unwrap().bytes;
        let extracted = temp.path().join("elsewhere");
        zip::ZipArchive::new(Cursor::new(archive))
            .unwrap()
            .extract(&extracted)
            .unwrap();
        std::fs::remove_dir_all(&source).unwrap();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let host = Host::new(root, temp.path().join("state"), None).unwrap();
        let opened = host
            .dispatch(crate::DocumentRequest::Open {
                path: extracted.join("project/main.circ"),
            })
            .await
            .unwrap();
        let id = opened["id"].as_str().unwrap();
        let revision = opened["revision"].as_str().unwrap();
        let observation = host
            .dispatch(crate::DocumentRequest::Observe {
                id: id.into(),
                revision: revision.into(),
                circuit: "main".into(),
            })
            .await
            .unwrap();
        assert!(observation["runtime"].is_object(), "{observation}");
        let catalog = host
            .dispatch(crate::DocumentRequest::Catalog {
                id: id.into(),
                revision: revision.into(),
                circuit: "main".into(),
            })
            .await
            .unwrap();
        assert!(catalog.to_string().contains("unit"));
        let info = host.project_info(id, revision).await.unwrap();
        assert!(info["runtimeVersion"].is_string(), "{info}");
        let failed = host
            .dispatch(crate::DocumentRequest::Render {
                pin_names: None,
                id: id.into(),
                revision: revision.into(),
                circuit: "missing-circuit".into(),
                x: Some(0),
                y: Some(0),
                width: Some(320),
                height: Some(200),
                scale: Some(1.0),
            })
            .await;
        assert!(failed.is_err());
        let report = host.diagnostics().await;
        assert!(
            report["failures"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["stage"] == "render")
        );
        assert!(!report.to_string().contains(temp.path().to_str().unwrap()));
        assert!(!report.to_string().contains("missing-circuit"));
        host.shutdown().await;
    }
}
