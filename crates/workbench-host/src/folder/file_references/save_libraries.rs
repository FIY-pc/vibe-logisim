use crate::{DocumentRequest, Host};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};
use vibe_circuit_document::{Edit, digest};

fn circuit(name: &str, dependency: Option<&str>) -> String {
    let library = dependency
        .map(|path| format!(r#"<lib name="1" desc="file#{path}"/>"#))
        .unwrap_or_default();
    format!(
        r#"<project source="2.15.0.2" version="1.0">{library}<main name="{name}"/><circuit name="{name}"/></project>"#
    )
}

async fn edited(host: &Host, path: &Path) -> Value {
    let doc = host
        .dispatch(DocumentRequest::Open {
            path: path.to_owned(),
        })
        .await
        .unwrap();
    let changed = host
        .dispatch(DocumentRequest::Edit {
            id: doc["id"].as_str().unwrap().into(),
            revision: doc["revision"].as_str().unwrap().into(),
            circuit: doc["main"].as_str().unwrap().into(),
            edit: Edit::RenameCircuit {
                name: "edited".into(),
            },
        })
        .await
        .unwrap();
    assert_eq!(changed["change"]["dirty"], true);
    changed["change"].clone()
}

fn save(doc: &Value, path: Option<PathBuf>, target_revision: Option<String>) -> DocumentRequest {
    DocumentRequest::Save {
        id: doc["id"].as_str().unwrap().into(),
        revision: doc["revision"].as_str().unwrap().into(),
        path,
        target_revision,
    }
}

#[tokio::test]
async fn another_filename_cannot_displace_or_replace_a_nested_library() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let host = Host::new(dir.into(), dir.join("state"), None).unwrap();
    fs::create_dir(dir.join("lib")).unwrap();
    let source = dir.join("original.circ");
    let active = dir.join("lib/leaf.circ");
    let suppressed = dir.join("leaf.circ");
    let root = circuit("main", Some("lib/dep.circ"));
    let leaf = circuit("leaf", None);
    fs::write(&source, &root).unwrap();
    fs::write(&active, &leaf).unwrap();
    fs::write(
        dir.join("lib/dep.circ"),
        circuit("dep", Some("../leaf.circ")),
    )
    .unwrap();
    let doc = edited(&host, &source).await;
    for (file, rev) in [
        (suppressed.clone(), None),
        (active.clone(), Some(digest(leaf.as_bytes()))),
    ] {
        let error = host
            .dispatch(save(&doc, Some(file), rev))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("电路库"), "{error}");
    }
    assert!(!suppressed.exists());
    assert_eq!(fs::read_to_string(active).unwrap(), leaf);
    assert_eq!(fs::read_to_string(source).unwrap(), root);
    let sibling = dir.join("copy.circ");
    let saved = host
        .dispatch(save(&doc, Some(sibling.clone()), None))
        .await
        .unwrap();
    assert_eq!(saved["dirty"], false);
    assert!(fs::read_to_string(sibling).unwrap().contains("edited"));
    host.shutdown().await;
}

#[tokio::test]
async fn missing_libraries_allow_in_place_and_safe_copy_but_must_not_load_the_copy() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let host = Host::new(dir.into(), dir.join("state"), None).unwrap();
    let source = dir.join("original.circ");
    fs::write(&source, circuit("main", Some("absent/leaf.circ"))).unwrap();
    let doc = edited(&host, &source).await;
    let saved = host.dispatch(save(&doc, None, None)).await.unwrap();
    let result = fs::read_to_string(&source).unwrap();
    assert!(result.contains("edited") && result.contains("absent/leaf.circ"));
    let output = dir.join("out");
    fs::create_dir(&output).unwrap();
    for path in [dir.join("leaf.circ"), output.join("leaf.circ")] {
        let error = host
            .dispatch(save(&saved, Some(path.clone()), None))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("电路库"), "{error}");
        assert!(!path.exists());
    }
    let copy = dir.join("copy.circ");
    host.dispatch(save(&saved, Some(copy.clone()), None))
        .await
        .unwrap();
    assert_eq!(fs::read_to_string(copy).unwrap(), result);
    host.shutdown().await;
}

#[tokio::test]
async fn malformed_dependency_keeps_its_name_and_does_not_prevent_a_repair_copy() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let host = Host::new(dir.into(), dir.join("state"), None).unwrap();
    let source = dir.join("original.circ");
    let dependency = dir.join("incomplete.circ");
    let broken = b"<project><unclosed></project>";
    fs::write(&dependency, broken).unwrap();
    fs::write(&source, circuit("main", Some("incomplete.circ"))).unwrap();
    let doc = edited(&host, &source).await;
    let save_over = save(&doc, Some(dependency.clone()), Some(digest(broken)));
    let error = host.dispatch(save_over).await.unwrap_err();
    assert!(error.to_string().contains("电路库"), "{error}");
    let copy = dir.join("repaired.circ");
    host.dispatch(save(&doc, Some(copy.clone()), None))
        .await
        .unwrap();
    let result = fs::read_to_string(copy).unwrap();
    assert!(result.contains("edited") && result.contains("incomplete.circ"));
    assert_eq!(fs::read(dependency).unwrap(), broken);
    host.shutdown().await;
}
