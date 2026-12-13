use super::*;

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_second_write_between_our_save_and_restamp_is_not_hidden() {
    let dir = tempfile::tempdir().unwrap();
    let host = desktop(dir.path());
    let path = dir.path().join("shared.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let v = view(&host, 0).await;
    let later = PAIR.replace("val=\"A\"", "val=\"C\"");
    {
        let mut workspace = host.workspace.lock().await;
        let doc = workspace.get_mut(&v.id).unwrap();
        doc.edit(
            &v.revision,
            "main",
            Edit::Attributes {
                id: "c100_100".into(),
                values: BTreeMap::from([("label".into(), "B".into())]),
            },
        )
        .unwrap();
        doc.save(&doc.revision(), None).unwrap();
        fs::write(&path, &later).unwrap();
        host.restamp(&workspace);
    }
    host.follow_files().await;
    assert_eq!(
        view(&host, 1).await.revision,
        vibe_circuit_document::digest(later.as_bytes())
    );
    host.shutdown().await;
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "starts JVMs"]
async fn blocked_project_write_keeps_the_approved_change_in_the_recovery_journal() {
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
    let token = offer(&host, id).await;
    let v = view(&host, 2).await;
    // A cooperating writer holds the old file between validation and
    // replace. On Unix the lock permits us to read the old content.
    let concurrent = fs::File::open(&path).unwrap();
    concurrent.try_lock().unwrap();
    let receipt = host.external_apply(id, token, v.clone()).await.unwrap();
    assert!(!receipt.saved && receipt.dirty && receipt.warning.is_some());
    let updated = view(&host, 3).await;
    assert_ne!(v.revision, updated.revision);
    host.external_view(id, updated.clone()).unwrap();
    assert_eq!(
        host.external_call(id, inspect()).await.unwrap()["proposals"]["last"]["saved"],
        false
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
    drop(host);
    drop(concurrent);
    let restored = desktop(root.path());
    assert_eq!(view(&restored, 0).await.revision, updated.revision);
    assert!(restored.workspace.lock().await.get(&v.id).unwrap().dirty());
    assert_eq!(restored.external_call(id, inspect()).await, Err(CLOSED));
    restored
        .dispatch(DocumentRequest::Undo {
            id: v.id,
            revision: updated.revision,
        })
        .await
        .unwrap();
    assert_eq!(view(&restored, 0).await.revision, v.revision);
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    restored.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "starts JVMs"]
async fn independent_windows_cannot_overwrite_each_others_project_approval() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    fs::create_dir(&project).unwrap();
    let file = project.join("shared.circ");
    fs::write(&file, PAIR).unwrap();
    let open_review = |name: &'static str| {
        let host = desktop(&root.path().join(name));
        let folder = project.clone();
        let file = file.clone();
        async move {
            host.dispatch(FolderRequest::FolderOpen { path: folder })
                .await
                .unwrap();
            open(&host, &file).await;
            let id = connect(&host).await.id;
            host.external_allow_proposals(id, true).unwrap();
            let data = host.external_call(id, inspect()).await.unwrap();
            let patch = patch(
                data["snapshot"].as_str().unwrap(),
                json!({
                    "attributes":[{"component":"c100_100","values":{"label":name}}]
                }),
            );
            let response = host.external_call(id, patch).await.unwrap();
            let token: Uuid = serde_json::from_value(response["id"].clone()).unwrap();
            let target = view(&host, 2).await;
            (host, id, token, target)
        }
    };
    let first = open_review("First").await;
    let second = open_review("Second").await;
    let approve = |(host, id, token, v): (Host, Uuid, Uuid, View)| {
        tokio::spawn(async move {
            let receipt = host.external_apply(id, token, v.clone()).await;
            let saved = match receipt {
                Ok(result) if result.saved => {
                    assert!(!result.dirty && result.warning.is_none());
                    true
                }
                Ok(result) => {
                    assert!(result.dirty && result.warning.is_some());
                    assert!(host.workspace.lock().await.get(&v.id).unwrap().dirty());
                    false
                }
                Err(_) => {
                    assert_eq!(view(&host, 3).await.revision, v.revision);
                    false
                }
            };
            host.shutdown().await;
            saved
        })
    };
    let (left, right) = tokio::join!(approve(first), approve(second));
    let (left, right) = (left.unwrap(), right.unwrap());
    assert_ne!(left, right);
    let winner = if left { "First" } else { "Second" };
    assert_eq!(
        fs::read_to_string(&file).unwrap(),
        PAIR.replace("val=\"A\"", &format!("val=\"{winner}\""))
    );
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_project_confirmation_discloses_and_preserves_another_pages_draft() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    fs::create_dir(&project).unwrap();
    let file = project.join("pages.circ");
    let original = PAIR.replace(
        "</project>",
        r#"<circuit name="other"></circuit></project>"#,
    );
    fs::write(&file, &original).unwrap();
    let host = desktop(root.path());
    open(&host, &file).await;
    let v = view(&host, 0).await;
    host.dispatch(DocumentRequest::Edit {
        id: v.id.clone(),
        revision: v.revision.clone(),
        circuit: "other".into(),
        edit: Edit::Wire {
            points: vec![Point { x: 50, y: 70 }, Point { x: 130, y: 70 }],
        },
    })
    .await
    .unwrap();
    let draft = view(&host, 1).await;
    assert_ne!(draft.revision, v.revision);
    host.dispatch(FolderRequest::FolderOpen { path: project })
        .await
        .unwrap();
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let before = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(before["dirty"], true);
    let result = host
        .external_call(id, propose(before["snapshot"].as_str().unwrap()))
        .await
        .unwrap();
    let token = serde_json::from_value(result["id"].clone()).unwrap();
    let review = json!(host.external_review(id, token).await.unwrap());
    assert_eq!(review["circuit"], "main");
    assert_eq!(review["autoSave"], true);
    assert_eq!(review["hadUnsavedChanges"], true);
    assert_eq!(result["hadUnsavedChanges"], true);
    assert_eq!(fs::read_to_string(&file).unwrap(), original);
    let applied = host
        .external_apply(id, token, view(&host, 2).await)
        .await
        .unwrap();
    assert!(applied.saved);
    let saved = Document::open(&file).unwrap();
    assert_eq!(saved.circuit_view("other").unwrap().unwrap().wires.len(), 1);
    assert_eq!(saved.circuit_view("main").unwrap().unwrap().wires.len(), 3);
    host.dispatch(DocumentRequest::Undo {
        id: v.id,
        revision: saved.revision(),
    })
    .await
    .unwrap();
    assert_eq!(Document::open(&file).unwrap().revision(), draft.revision);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn undo_after_source_replacement_keeps_the_draft_without_writing_the_new_file() {
    for replace_tree in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        let previous = root.path().join("previous");
        fs::create_dir(&project).unwrap();
        let file = project.join("shared.circ");
        fs::write(&file, PAIR).unwrap();
        let host = desktop(root.path());
        host.dispatch(FolderRequest::FolderOpen {
            path: project.clone(),
        })
        .await
        .unwrap();
        open(&host, &file).await;
        let id = connect(&host).await.id;
        host.external_allow_proposals(id, true).unwrap();
        let token = offer(&host, id).await;
        let source = view(&host, 2).await;
        let receipt = host
            .external_apply(id, token, source.clone())
            .await
            .unwrap();
        assert!(receipt.saved);
        let saved = fs::read(&file).unwrap();
        assert_ne!(saved, PAIR.as_bytes());
        let current = view(&host, 3).await;
        if replace_tree {
            fs::rename(&project, &previous).unwrap();
            fs::create_dir(&project).unwrap();
        } else {
            fs::create_dir(&previous).unwrap();
            fs::rename(&file, previous.join("shared.circ")).unwrap();
        }
        fs::write(&file, &saved).unwrap();
        let result = host
            .dispatch(DocumentRequest::Undo {
                id: current.id,
                revision: current.revision,
            })
            .await
            .unwrap();
        assert_eq!(fs::read(&file).unwrap(), saved);
        assert_eq!(fs::read(previous.join("shared.circ")).unwrap(), saved);
        assert_eq!(view(&host, 4).await.revision, source.revision);
        assert!(host.workspace.lock().await.get(&source.id).unwrap().dirty());
        assert!(
            result["saveError"].is_string(),
            "undo must report the blocked write"
        );
        assert_eq!(host.external_call(id, inspect()).await.err(), Some(CLOSED));
        assert!(
            host.dispatch(DocumentRequest::Save {
                id: source.id.clone(),
                revision: source.revision.clone(),
                path: None,
                target_revision: None,
            })
            .await
            .is_err()
        );
        let copy = root.path().join("recovered.circ");
        host.dispatch(DocumentRequest::Save {
            id: source.id,
            revision: source.revision,
            path: Some(copy.clone()),
            target_revision: None,
        })
        .await
        .unwrap();
        assert_eq!(fs::read(&copy).unwrap(), PAIR.as_bytes());
        assert_eq!(fs::read(&file).unwrap(), saved);
        host.shutdown().await;
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn a_save_policy_change_expires_the_old_review_but_keeps_the_connection() {
    use crate::{AppRequest, AutoSaveMode};
    let root = tempfile::tempdir().unwrap();
    let host = desktop(root.path());
    let path = root.path().join("single.circ");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let id = connect(&host).await.id;
    host.external_allow_proposals(id, true).unwrap();
    let request = || async {
        let before = host.external_call(id, inspect()).await.unwrap();
        let result = host
            .external_call(id, propose(before["snapshot"].as_str().unwrap()))
            .await
            .unwrap();
        serde_json::from_value(result["id"].clone()).unwrap()
    };
    let stale = request().await;
    assert_eq!(
        json!(host.external_review(id, stale).await.unwrap())["autoSave"],
        false
    );
    host.dispatch(AppRequest::SetAutoSave {
        mode: AutoSaveMode::All,
    })
    .await
    .unwrap();
    assert!(
        host.external_apply(id, stale, view(&host, 2).await)
            .await
            .is_err()
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
    let token = request().await;
    assert_eq!(
        json!(host.external_review(id, token).await.unwrap())["autoSave"],
        true
    );
    assert!(
        host.external_apply(id, token, view(&host, 3).await)
            .await
            .unwrap()
            .saved
    );
    assert_ne!(fs::read_to_string(&path).unwrap(), PAIR);
    host.shutdown().await;
}
