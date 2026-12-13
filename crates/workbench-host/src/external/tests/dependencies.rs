use super::*;
use std::path::Path;

fn write_project(dir: &Path) {
    let with_library = |source: &str, name: &str| {
        source.replace(
            "<main",
            &format!(r#"<lib name="7" desc="file#{}.circ"/><main"#, name),
        )
    };
    fs::write(dir.join("root.circ"), with_library(PAIR, "parts")).unwrap();
    fs::write(
        dir.join("parts.circ"),
        with_library(&PAIR.replace("\"main\"", "\"part\""), "nested"),
    )
    .unwrap();
    fs::write(
        dir.join("nested.circ"),
        PAIR.replace("\"main\"", "\"private\""),
    )
    .unwrap();
}

/// Replace the path twice without accessing the host in between. Restore
/// both the bytes and mtime, leaving a different file at the same path.
fn replace_and_restore(path: &Path) {
    let stamp = fs::metadata(path).unwrap().modified().unwrap();
    let original = fs::read(path).unwrap();
    let copy = path.with_extension("copy");
    for bytes in [EMPTY_CIRCUIT.as_bytes(), &original] {
        fs::write(&copy, bytes).unwrap();
        fs::File::options()
            .write(true)
            .open(&copy)
            .unwrap()
            .set_modified(stamp)
            .unwrap();
        fs::rename(&copy, path).unwrap();
    }
    assert_eq!(fs::read(path).unwrap(), original);
}

#[tokio::test]
async fn a_restored_library_cannot_inherit_a_grant_even_with_identical_bytes() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    write_project(dir);
    let host = host(dir, "state");
    open(&host, &dir.join("root.circ")).await;
    for name in ["parts.circ", "nested.circ"] {
        let file = dir.join(name);
        let ticket = host.external_open(view(&host, 0).await).await.unwrap();
        host.external_request(ticket.id, "reader").unwrap();
        replace_and_restore(&file);
        assert_eq!(
            host.external_approve(ticket.id, view(&host, 1).await).await,
            Err(CHANGED)
        );
        let id = connect(&host).await.id;
        let visible = host.external_call(id, inspect()).await.unwrap();
        assert_eq!(visible["items"][0]["origin"], "builtIn");
        let data = visible.to_string();
        for secret in ["parts.circ", "nested.circ", "private", "file#"] {
            assert!(!data.contains(secret));
        }
        replace_and_restore(&file);
        assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
        assert_eq!(host.external_call(id, inspect()).await.err(), Some(CLOSED));
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn replacing_a_library_retires_the_preview_and_hides_the_old_simulation_after_regrant() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    write_project(dir);
    let host = desktop(dir);
    let path = dir.join("root.circ");
    open(&host, &path).await;
    let start = view(&host, 0).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let token = offer(&host, id).await;
    replace_and_restore(&dir.join("nested.circ"));
    assert!(
        host.external_apply(id, token, view(&host, 2).await)
            .await
            .is_err()
    );
    assert_eq!(view(&host, 3).await.revision, start.revision);
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CLOSED));
    host.dispatch(crate::SimulationRequest::SimulationStart {
        document_id: start.id.clone(),
        revision: start.revision.clone(),
        circuit: "main".into(),
        frequency: None,
    })
    .await
    .unwrap();
    let page = |host: Host, id: Uuid| async move {
        let snapshot = host.external_call(id, inspect()).await.unwrap()["snapshot"]
            .as_str()
            .unwrap()
            .to_owned();
        host.external_call(
            id,
            Call::Signals(Signals {
                snapshot,
                ..Default::default()
            }),
        )
        .await
        .unwrap()
    };
    let id = connect(&host).await.id;
    assert_eq!(page(host.clone(), id).await["available"], true);
    let frame = host.simulation.frame().unwrap();
    replace_and_restore(&dir.join("parts.circ"));
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
    let fresh = connect(&host).await.id;
    assert_eq!(page(host.clone(), fresh).await["available"], false);
    assert_eq!(host.simulation.frame().unwrap(), frame);
    host.shutdown().await;
}

#[tokio::test]
async fn an_in_place_save_keeps_the_grant_but_a_foreign_replacement_does_not() {
    let root = tempfile::tempdir().unwrap();
    let host = host(root.path(), "state");
    let file = root.path().join("file.circ");
    fs::write(&file, PAIR).unwrap();
    open(&host, &file).await;
    let id = connect(&host).await.id;
    let before = host.external_call(id, inspect()).await.unwrap();
    let v = view(&host, 2).await;
    host.dispatch(DocumentRequest::Save {
        id: v.id,
        revision: v.revision,
        path: None,
        target_revision: None,
    })
    .await
    .unwrap();
    let own = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(own["revision"], before["revision"]);
    assert_ne!(own["snapshot"], before["snapshot"]);
    replace_and_restore(&file);
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
    let fresh = connect(&host).await.id;
    assert!(host.external_call(fresh, inspect()).await.is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn replacing_the_library_link_itself_retires_access() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    write_project(dir);
    let link = dir.join("nested.circ");
    fs::rename(&link, dir.join("target.circ")).unwrap();
    symlink("target.circ", &link).unwrap();
    let host = host(dir, "state");
    open(&host, &dir.join("root.circ")).await;
    let id = connect(&host).await.id;
    fs::remove_file(&link).unwrap();
    symlink("target.circ", &link).unwrap();
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
}
