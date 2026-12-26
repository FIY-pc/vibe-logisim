use super::*;

#[tokio::test]
async fn change_uses_the_published_entry_not_the_latest_matching_revision() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("original.circ");
    fs::write(&path, PAIR).unwrap();
    let host = host(root.path(), "state");
    open(&host, &path).await;
    let v = view(&host, 1).await;
    host.program_view(Some(v.clone()));
    let target = host.program_target().await.unwrap();
    let reader = Uuid::new_v4();
    let other = Uuid::new_v4();
    let mut program = host.attach_program(&target, reader).await.unwrap();
    let added = r#"<circuit name="A&amp;B"/>"#;
    let xml = PAIR.replace("</project>", &format!("{added}</project>"));
    let reply = program
        .request(&json!({
            "op":"replace","title":"Add page","revision":v.revision,"xml":xml
        }))
        .await
        .unwrap();
    let key = reply["receipt"]["change"]
        .as_str()
        .unwrap()
        .strip_prefix("VL#")
        .unwrap();
    assert_eq!(key.len(), 12);
    let entry = host.history_store().entries(&v.id).unwrap().remove(0);
    assert_eq!(entry.title, "Add page");
    program.shutdown().await;
    assert!(host.read_change(other, key, None).await.is_none());
    assert!(host.read_reference(other, key, false).await.is_none());
    let summary = host.read_change(reader, key, None).await.unwrap();
    assert_eq!(summary["entry"], entry.id);
    assert_eq!(summary["document"], target["document"]);
    assert_eq!(summary["changedCircuits"], json!(["A&B"]));
    assert_eq!(summary["currentChangedCircuits"], json!([]));
    assert!(summary["after"].get("xml").is_none());

    host.dispatch(DocumentRequest::Undo {
        id: v.id.clone(),
        revision: entry.revision.clone(),
    })
    .await
    .unwrap();
    let quote = host.read_reference(reader, key, false).await.unwrap();
    assert_eq!(quote["kind"], "change");
    assert_eq!(quote["status"], "changed");
    assert_eq!(quote["revision"], entry.revision);
    let old = host.read_change(reader, key, Some("A&B")).await.unwrap();
    assert_eq!(old["circuit"], "A&B");
    assert_eq!(old["before"]["xml"], Value::Null);
    assert_eq!(old["after"]["xml"], added);
    assert_eq!(old["current"]["xml"], Value::Null);
    assert_eq!(old["current"]["revision"], v.revision);
    assert_eq!(old["currentChangedCircuits"], json!(["A&B"]));
    // A user can copy the older edit even after undoing it. The copy has
    // its own readers. No caller may specify another document or entry.
    let copy = json!({"kind":"change", "id":v.id, "revision":v.revision,
        "entry":entry.id, "label":"Added page", "path":"ignored"});
    let copied = host
        .copy_reference(copy.clone(), vec![reader, other])
        .await
        .unwrap();
    let copied_ref = host.read_reference(other, &copied, false).await.unwrap();
    assert_eq!(copied_ref["label"], "Added page");
    assert!(copied_ref.get("path").is_none());
    assert_eq!(
        host.read_change(other, &copied, None).await.unwrap()["entry"],
        entry.id
    );
    for field in ["id", "revision", "entry"] {
        let mut bad = copy.clone();
        bad[field] = json!(Uuid::new_v4());
        assert!(host.copy_reference(bad, vec![reader]).await.is_err());
    }

    host.dispatch(DocumentRequest::Redo {
        id: v.id.clone(),
        revision: v.revision.clone(),
    })
    .await
    .unwrap();
    let redo = host.history_store().entries(&v.id).unwrap().remove(0);
    assert_ne!(redo.id, entry.id);
    assert_eq!(redo.before_revision, entry.before_revision);
    assert_eq!(redo.revision, entry.revision);
    host.program_view(None);
    assert_eq!(
        host.read_reference(reader, key, false).await.unwrap()["status"],
        "inactive"
    );
    assert_eq!(host.read_change(reader, key, None).await.unwrap(), summary);
    host.dispatch(DocumentRequest::Close {
        id: v.id.clone(),
        revision: redo.revision,
        discard: true,
    })
    .await
    .unwrap();
    open(&host, &path).await;
    assert_eq!(view(&host, 2).await.id, v.id);
    assert!(host.read_change(reader, key, None).await.is_none());
    assert!(host.read_change(other, &copied, None).await.is_none());
    let fresh = host.copy_reference(copy, vec![reader]).await.unwrap();
    assert_eq!(
        host.read_change(reader, &fresh, None).await.unwrap()["entry"],
        entry.id
    );
    host.shutdown().await;
}

#[tokio::test]
async fn opening_and_save_have_readable_baselines_but_selections_do_not() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = host(root.path(), "state");
    open(&host, &path).await;
    let v = view(&host, 1).await;
    let reader = Uuid::new_v4();
    host.dispatch(DocumentRequest::Save {
        id: v.id.clone(),
        revision: v.revision.clone(),
        path: None,
        target_revision: None,
    })
    .await
    .unwrap();
    let entries = host.history_store().entries(&v.id).unwrap();
    assert_eq!(entries.len(), 2);
    for entry in entries {
        let id = host
            .copy_reference(
                json!({"kind":"change","id":v.id,"revision":v.revision,
            "label":entry.title,"entry":entry.id}),
                vec![reader],
            )
            .await
            .unwrap();
        let change = host.read_change(reader, &id, Some("main")).await.unwrap();
        assert_eq!(change["entry"], entry.id);
        assert_eq!(change["before"], change["after"]);
        assert_eq!(change["after"], change["current"]);
        assert_eq!(change["changedCircuits"], json!([]));
        assert!(
            change["after"]["xml"]
                .as_str()
                .unwrap()
                .starts_with("<circuit ")
        );
        assert!(!change.to_string().contains("<project"));
    }
    let id = host
        .copy_reference(
            json!({"id":v.id,"revision":v.revision,"root":"main","circuit":"main",
        "instance":[],"selection":["w0"],"entry":"ignored"}),
            vec![reader],
        )
        .await
        .unwrap();
    assert!(host.read_change(reader, &id, None).await.is_none());
    host.shutdown().await;
}

#[tokio::test]
async fn missing_history_does_not_turn_a_successful_edit_into_a_retry() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let mut host = host(root.path(), "state");
    open(&host, &path).await;
    let v = view(&host, 1).await;
    // A file instead of a directory forces an append failure on all platforms.
    let broken = root.path().join("broken");
    fs::write(&broken, "").unwrap();
    host.history =
        std::sync::Arc::new(vibe_circuit_document::history::DocumentHistory::new(broken));
    host.program_view(Some(v.clone()));
    let target = host.program_target().await.unwrap();
    let mut program = host.attach_program(&target, Uuid::new_v4()).await.unwrap();
    let replace = |xml: &str| json!({"op":"replace","revision":v.revision,"xml":xml});
    let no_change = program.request(&replace(PAIR)).await.unwrap();
    assert_eq!(no_change["receipt"]["state"], "unchanged");
    assert!(no_change["receipt"].get("change").is_none());
    let xml = PAIR.replace("val=\"Y\"", "val=\"Z\"");
    let applied = program.request(&replace(&xml)).await.unwrap();
    assert_eq!(applied["receipt"]["state"], "applied");
    assert!(applied["receipt"].get("change").is_none());
    assert!(
        applied["receipt"]["warning"]
            .as_str()
            .unwrap()
            .contains("历史")
    );
    assert_eq!(
        host.workspace.lock().await.get(&v.id).unwrap().bytes(),
        xml.as_bytes()
    );
    program.shutdown().await;
    host.shutdown().await;
}
