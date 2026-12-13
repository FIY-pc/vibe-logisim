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
    host.follow_files(false).await;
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
