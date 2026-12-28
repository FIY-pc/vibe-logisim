use super::*;
use std::path::Path;

pub(super) fn write_project(dir: &Path) {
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
pub(super) fn replace_and_restore(path: &Path) {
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
        host.external_pairing(ticket.id).unwrap();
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
        replace_run_id: None,
        engine: None,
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
    let replay = host
        .dispatch(crate::SimulationRequest::SimulationInputs {
            engine: None,
            document_id: start.id.clone(),
            revision: start.revision.clone(),
            circuit: "main".into(),
            pins: BTreeMap::from([("c100_100".into(), true)]),
            frequency: None,
        })
        .await;
    assert!(
        replay.is_err(),
        "an input vector must not be sent to the old run"
    );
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

#[tokio::test]
async fn a_local_save_does_not_launder_a_foreign_replacement() {
    let root = tempfile::tempdir().unwrap();
    let host = host(root.path(), "state");
    let file = root.path().join("file.circ");
    fs::write(&file, PAIR).unwrap();
    open(&host, &file).await;
    let id = connect(&host).await.id;
    replace_and_restore(&file);
    let v = view(&host, 2).await;
    host.dispatch(DocumentRequest::Save {
        id: v.id,
        revision: v.revision,
        path: None,
        target_revision: None,
    })
    .await
    .unwrap();
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CLOSED));
    assert_eq!(fs::read_to_string(&file).unwrap(), PAIR);
    let fresh = connect(&host).await.id;
    assert!(host.external_call(fresh, inspect()).await.is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn library_directory_link_replacement_is_visible_after_retargeting_back() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    write_project(dir);
    let library = dir.join("parts.circ");
    let entries = fs::read_to_string(&library).unwrap();
    fs::write(
        library,
        entries.replace("nested.circ", "active/nested.circ"),
    )
    .unwrap();
    for name in ["one", "two"] {
        fs::create_dir(dir.join(name)).unwrap();
        fs::copy(dir.join("nested.circ"), dir.join(name).join("nested.circ")).unwrap();
    }
    let link = dir.join("active");
    symlink("one", &link).unwrap();
    let host = host(dir, "state");
    open(&host, &dir.join("root.circ")).await;
    let id = connect(&host).await.id;
    fs::write(dir.join("one/other"), b"").unwrap();
    assert!(host.external_call(id, inspect()).await.is_ok());
    for target in ["two", "one"] {
        fs::remove_file(&link).unwrap();
        symlink(target, &link).unwrap();
    }
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_human_project_edit_can_save_but_not_transfer_the_grant() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("project");
    fs::create_dir(&folder).unwrap();
    let path = folder.join("shared.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    host.dispatch(FolderRequest::FolderOpen { path: folder })
        .await
        .unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let proposal = offer(&host, id).await;
    let v = view(&host, 2).await;
    let original = FileStamp::at(&path).unwrap();
    replace_and_restore(&path);
    // An approval with an old stamp cannot overwrite the new file,
    // even if a replacement landed in the final write window.
    let mut draft = host.workspace.lock().await.get(&v.id).unwrap().clone();
    let edit = Edit::Attributes {
        id: "c100_100".into(),
        values: BTreeMap::from([("label".into(), "B".into())]),
    };
    draft.edit(&v.revision, "main", edit.clone()).unwrap();
    assert!(draft.save_to_source(&draft.revision(), &original).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.dispatch(DocumentRequest::Edit {
        id: v.id.clone(),
        revision: v.revision.clone(),
        circuit: "main".into(),
        edit,
    })
    .await
    .unwrap();
    let saved = Document::open(&path).unwrap();
    assert_eq!(saved.revision(), view(&host, 3).await.revision);
    assert_eq!(
        saved.circuit_view("main").unwrap().unwrap().components[0].attributes["label"],
        "B"
    );
    assert_eq!(host.external_call(id, inspect()).await, Err(CLOSED));
    assert!(host.external_apply(id, proposal, v).await.is_err());
    host.shutdown().await;
}

#[tokio::test]
async fn preparing_a_connection_does_not_block_edits_or_publish_a_stale_grant() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let path = dir.path().join("file.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let original = view(&host, 0).await;
    let v = original.clone();
    let (entered, wait) = tokio::sync::oneshot::channel();
    let (release, blocked) = std::sync::mpsc::channel();
    let h = host.clone();
    let pending = tokio::spawn(async move {
        h.open_with(v, Origin::Peer, move |doc, project| {
            let result = dependencies(doc, project);
            entered.send(()).unwrap();
            blocked.recv_timeout(Duration::from_secs(5)).unwrap();
            result
        })
        .await
    });
    wait.await.unwrap();
    assert!(host.external_open(original.clone()).await.is_err());
    {
        let _gate = host.history_gate.try_lock().unwrap();
        let _folder = host.folder.try_lock().unwrap();
        let mut workspace = host.workspace.try_lock().unwrap();
        let doc = workspace.get_mut(&original.id).unwrap();
        doc.edit(
            &original.revision,
            "main",
            Edit::Wire {
                points: vec![Point { x: 100, y: 200 }, Point { x: 170, y: 200 }],
            },
        )
        .unwrap();
        doc.undo(&doc.revision()).unwrap();
        assert_eq!(doc.revision(), original.revision);
    }
    release.send(()).unwrap();
    assert!(pending.await.unwrap().is_err());
    assert!(host.external.lock().is_none());
    assert!(host.external_open(view(&host, 1).await).await.is_ok());
}

#[tokio::test]
async fn missing_libraries_are_explained_before_sharing_and_plugin_metadata_is_private() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let host = host(root, "state");
    write_project(root);
    let path = root.join("root.circ");
    let xml = fs::read_to_string(&path).unwrap().replace(
        "</circuit>",
        r#"
        <comp lib="7" name="part" loc="(10,20)">
          <a name="label" val="Gate"/>
          <a name="facing" val="north"/>
          <a name="value" val="private-path"/>
          <a name="data" val="private-data"/>
          <a name="width" val="32"/>
        </comp>
        <comp lib="0" name="Constant" loc="(30,40)">
          <a name="value" val="0x12"/>
          <a name="data" val="private-file"/>
          <a name="width" val="8"/>
        </comp></circuit>"#,
    );
    fs::write(&path, xml).unwrap();
    open(&host, &path).await;
    let ticket = connect(&host).await;
    let data = host.external_call(ticket.id, inspect()).await.unwrap();
    assert!(!data.to_string().contains("private"));
    assert_eq!(data["items"][2]["origin"], "library");
    assert_eq!(
        data["items"][2]["attributes"],
        json!({"label":"Gate","facing":"north"})
    );
    assert_eq!(
        data["items"][3]["attributes"],
        json!({"value":"0x12","width":"8"})
    );
    host.external_disconnect(ticket.id, CLOSED);
    fs::remove_file(root.join("nested.circ")).unwrap();
    assert_eq!(
        host.external_open(view(&host, 0).await).await.err(),
        Some(LIBRARY_UNAVAILABLE)
    );
}

#[tokio::test]
async fn stalled_source_checks_respect_disconnect_and_keep_their_worker_limit() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let path = dir.path().join("file.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    let stall = |id, limit| {
        let (entered, wait) = tokio::sync::oneshot::channel();
        let (release, blocked) = std::sync::mpsc::channel();
        let access = host.external.clone();
        let task = tokio::spawn(async move {
            access
                .check(id, limit, move || {
                    let _ = entered.send(());
                    blocked.recv_timeout(Duration::from_secs(5)).is_ok()
                })
                .await
        });
        (task, wait, release)
    };
    let (old, entered, release_old) = stall(id, CHECK_TIMEOUT);
    entered.await.unwrap();
    host.external_disconnect(id, CLOSED);
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(1), old)
            .await
            .unwrap()
            .unwrap(),
        Err(CLOSED)
    );
    let fresh = connect(&host).await.id;
    let before = host.external_call(fresh, inspect()).await.unwrap();
    let (slow, entered, release_slow) = stall(fresh, Duration::from_millis(50));
    entered.await.unwrap();
    assert_eq!(slow.await.unwrap(), Err(CHECK_SLOW));
    assert_eq!(host.external_call(fresh, inspect()).await, Err(CHECK_BUSY));
    assert_eq!(host.external.checks.available_permits(), 0);
    release_old.send(()).unwrap();
    release_slow.send(()).unwrap();
    let all = tokio::time::timeout(Duration::from_secs(2), host.external.checks.acquire_many(2))
        .await
        .unwrap()
        .unwrap();
    drop(all);
    assert_eq!(host.external_call(id, inspect()).await, Err(CLOSED));
    assert_eq!(host.external_call(fresh, inspect()).await.unwrap(), before);
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn save_as_retires_the_grant_but_keeps_the_same_running_source() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("original.circ");
    let copy = dir.path().join("copy.circ");
    fs::write(&file, PAIR).unwrap();
    let host = desktop(dir.path());
    open(&host, &file).await;
    let v = view(&host, 0).await;
    let first = connect(&host).await.id;
    host.dispatch(crate::SimulationRequest::SimulationStart {
        replace_run_id: None,
        engine: None,
        document_id: v.id.clone(),
        revision: v.revision.clone(),
        circuit: "main".into(),
        frequency: None,
    })
    .await
    .unwrap();
    let (run, frame, trace) = host.simulation.frame().unwrap();
    assert_eq!(run.document_path, v.path);
    let before = host.external_call(first, inspect()).await.unwrap();
    let sample = |id, snapshot: &Value| {
        host.external_call(
            id,
            serde_json::from_value(json!({
                "tool":"Signals", "args":{"snapshot":snapshot}
            }))
            .unwrap(),
        )
    };
    let signals = sample(first, &before["snapshot"]).await.unwrap();
    assert_eq!(signals["available"], true);
    host.dispatch(DocumentRequest::Save {
        id: v.id.clone(),
        revision: v.revision.clone(),
        path: Some(copy.clone()),
        target_revision: None,
    })
    .await
    .unwrap();
    assert_eq!(host.external_call(first, inspect()).await, Err(CLOSED));
    let (renamed, after, buffer) = host.simulation.frame().unwrap();
    assert_eq!(renamed.document_path, Some(copy.canonicalize().unwrap()));
    assert_eq!(renamed.document_name, "copy.circ");
    assert_eq!(renamed.started_at, run.started_at);
    assert_eq!(frame, after);
    assert_eq!(trace, buffer);
    let second = connect(&host).await.id;
    let current = host.external_call(second, inspect()).await.unwrap();
    assert_ne!(current["snapshot"], before["snapshot"]);
    assert_eq!(sample(second, &before["snapshot"]).await, Err(STALE));
    let new_signals = sample(second, &current["snapshot"]).await.unwrap();
    assert_eq!(new_signals["available"], true);
    assert_eq!(new_signals["startedAt"], signals["startedAt"]);
    assert_eq!(new_signals["components"], signals["components"]);
    host.dispatch(DocumentRequest::Close {
        id: v.id.clone(),
        revision: v.revision.clone(),
        discard: false,
    })
    .await
    .unwrap();
    open(&host, &copy).await;
    assert!(host.simulation.frame().is_none());
    let reopened = view(&host, 1).await;
    assert_eq!(reopened.id, v.id);
    assert_eq!(reopened.revision, v.revision);
    assert_eq!(host.external_call(second, inspect()).await, Err(CLOSED));
    let third = connect(&host).await.id;
    let doc = host.external_call(third, inspect()).await.unwrap();
    assert_eq!(
        sample(third, &doc["snapshot"]).await.unwrap()["available"],
        false
    );
    assert_eq!(fs::read_to_string(file).unwrap(), PAIR);
    assert_eq!(fs::read_to_string(copy).unwrap(), PAIR);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn moving_a_running_file_only_follows_a_rebase_to_the_same_libraries() {
    for (absolute, fallback, replaced) in [
        (false, false, false),
        (false, true, false),
        (true, false, false),
        (true, true, false),
        (false, false, true),
        (true, false, true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write_project(root);
        let original = root.join("root.circ");
        let copies = root.join("copies");
        fs::create_dir(&copies).unwrap();
        let copy = copies.join("copy.circ");
        // The loader falls back to a file beside the original even for
        // a missing absolute reference. Never switch to the other copy.
        let mut reference = if absolute {
            root.to_path_buf()
        } else {
            std::path::PathBuf::new()
        };
        if fallback {
            reference.push("missing");
        }
        reference.push("parts.circ");
        let xml = fs::read_to_string(&original).unwrap();
        fs::write(
            &original,
            xml.replace("file#parts.circ", &format!("file#{}", reference.display())),
        )
        .unwrap();
        if fallback {
            for name in ["parts.circ", "nested.circ"] {
                fs::copy(root.join(name), copies.join(name)).unwrap();
            }
        }
        let bytes = fs::read(&original).unwrap();
        let host = desktop(root);
        open(&host, &original).await;
        let shared = connect(&host).await.id;
        let v = view(&host, 0).await;
        host.dispatch(crate::SimulationRequest::SimulationStart {
            replace_run_id: None,
            engine: None,
            document_id: v.id.clone(),
            revision: v.revision.clone(),
            circuit: "main".into(),
            frequency: None,
        })
        .await
        .unwrap();
        let (run, frame, trace) = host.simulation.frame().unwrap();
        if replaced {
            replace_and_restore(&root.join("nested.circ"));
        }
        host.dispatch(DocumentRequest::Save {
            id: v.id.clone(),
            revision: v.revision.clone(),
            path: Some(copy.clone()),
            target_revision: None,
        })
        .await
        .unwrap();
        let saved = view(&host, 1).await;
        assert_eq!(saved.revision == v.revision, absolute && !fallback);
        let reopened = Document::open(&copy).unwrap();
        let loaded = vibe_logisim_runtime::revision_dependencies(&reopened.snapshot()).unwrap();
        let root_path = root.canonicalize().unwrap();
        assert_eq!(loaded.len(), 2);
        assert!(
            loaded
                .keys()
                .all(|p| p.canonicalize().unwrap().parent() == Some(root_path.as_path()))
        );
        assert_eq!(host.external_call(shared, inspect()).await, Err(CLOSED));
        assert_eq!(fs::read(&original).unwrap(), bytes);
        let fresh = connect(&host).await.id;
        let inspected = host.external_call(fresh, inspect()).await.unwrap();
        let signals = host
            .external_call(
                fresh,
                serde_json::from_value(json!({
                    "tool":"Signals", "args":{"snapshot":inspected["snapshot"]}
                }))
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(signals["available"], !replaced);
        if replaced {
            assert!(host.simulation.frame().is_none());
        } else {
            let (new, new_frame, new_trace) = host.simulation.frame().unwrap();
            assert_eq!(new.document_path, saved.path);
            assert_eq!(new.revision, saved.revision);
            assert_eq!(new.started_at, run.started_at);
            assert_eq!(new.run_id, run.run_id);
            assert_eq!(new_frame, frame);
            assert_eq!(new_trace, trace);
            host.dispatch(crate::SimulationRequest::SimulationInputs {
                engine: None,
                document_id: saved.id,
                revision: saved.revision,
                circuit: "main".into(),
                pins: BTreeMap::from([("c100_100".into(), true)]),
                frequency: None,
            })
            .await
            .unwrap();
            assert_eq!(host.simulation.run().unwrap().started_at, run.started_at);
        }
        host.shutdown().await;
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_redirected_project_root_cannot_retain_access_to_an_unchanged_file() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("project");
    let moved = temp.path().join("elsewhere");
    fs::create_dir(&folder).unwrap();
    let path = folder.join("shared.circ");
    fs::write(&path, PAIR).unwrap();
    let host = host(temp.path(), "state");
    host.dispatch(FolderRequest::FolderOpen {
        path: folder.clone(),
    })
    .await
    .unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    assert!(host.external_call(id, inspect()).await.is_ok());
    let stamp = FileStamp::entry(&path).unwrap();
    fs::rename(&folder, &moved).unwrap();
    std::os::unix::fs::symlink(&moved, &folder).unwrap();
    assert_eq!(FileStamp::entry(&path).unwrap(), stamp);
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CHANGED));
    assert_eq!(host.external_call(id, inspect()).await.err(), Some(CLOSED));
    assert!(host.external_open(view(&host, 2).await).await.is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
}
