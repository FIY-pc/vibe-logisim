use super::*;

#[tokio::test]
async fn switching_or_revoking_the_window_closes_every_program() {
    let root = tempfile::tempdir().unwrap();
    let host = host(root.path(), "state");
    for file in ["A.circ", "B.circ"] {
        let path = root.path().join(file);
        fs::write(&path, PAIR).unwrap();
    }
    open(&host, &root.path().join("A.circ")).await;
    assert_eq!(host.program_target().await, None);
    host.program_view(Some(view(&host, 1).await));
    let a = host.program_target().await.unwrap();
    let mut first = host.attach_program(&a, Uuid::new_v4()).await.unwrap();
    let mut second = host.attach_program(&a, Uuid::new_v4()).await.unwrap();
    let source = json!({"op":"source"});
    assert_eq!(first.request(&source).await.unwrap(), PAIR);
    host.program_view(None);
    assert!(first.request(&source).await.is_err());
    assert!(second.request(&source).await.is_err());
    assert!(host.attach_program(&a, Uuid::new_v4()).await.is_err());
    host.program_view(Some(view(&host, 2).await));
    let mut third = host.attach_program(&a, Uuid::new_v4()).await.unwrap();
    open(&host, &root.path().join("B.circ")).await;
    host.program_view(Some(view(&host, 3).await));
    let b = host.program_target().await.unwrap();
    assert_eq!(a["revision"], b["revision"]);
    assert_ne!(a["document"], b["document"]);
    assert!(host.attach_program(&a, Uuid::new_v4()).await.is_err());
    assert!(third.request(&source).await.is_err());
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn shared_edit_preserves_draft_selection_history_and_auto_save_policy() {
    for folder in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("project");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("test.circ");
        fs::write(&path, PAIR).unwrap();
        let host = desktop(root.path());
        if folder {
            host.dispatch(FolderRequest::FolderOpen { path: dir })
                .await
                .unwrap();
        }
        open(&host, &path).await;
        let mut v = view(&host, 1).await;
        v.selection.push("w0".into());
        host.program_view(Some(v));
        let target = host.program_target().await.unwrap();
        let reader = Uuid::new_v4();
        let mut a = host.attach_program(&target, reader).await.unwrap();
        let mut b = host.attach_program(&target, Uuid::new_v4()).await.unwrap();
        assert_eq!(a.view().unwrap()["desktop"]["selection"], json!(["w0"]));
        let mut trial = json!({"op":"picture","trial":{"inputs":[["A",1]],"outputs":[["Y",0]]}});
        assert!(a.request(&trial).await.is_err());
        trial["trial"]["outputs"][0][1] = json!(1);
        let drawn = a.request(&trial).await.unwrap();
        assert_eq!(drawn["revision"], target["revision"]);
        assert!(drawn["png"].as_str().unwrap().starts_with("iVBOR"));
        assert_eq!(a.view().unwrap()["desktop"]["selection"], json!(["w0"]));
        let draft = a
            .request(&json!({"op":"fork","revision":target["revision"]}))
            .await
            .unwrap();
        let delta = a
            .request(
                &json!({"op":"edit","draft":draft["id"],"revision":target["revision"],
            "circuit":"main","edit":{"kind":"attributes","id":"c200_100","values":{"label":"Z"}}}),
            )
            .await
            .unwrap();
        let source = json!({"op":"draftSource","draft":draft["id"],"revision":delta["revision"]});
        let xml = a.request(&source).await.unwrap();
        assert!(xml.as_str().unwrap().contains("val=\"Z\""));
        let mut preview = json!({
            "op":"draftPicture","draft":draft["id"],"revision":delta["revision"],
            "circuit":"main","trial":trial["trial"]
        });
        // Only the desktop has Y. A live rendering would pass this stale trial.
        assert!(a.request(&preview).await.is_err());
        preview["trial"]["outputs"][0][0] = json!("Z");
        let image = a.request(&preview).await.unwrap();
        assert_eq!(image["revision"], delta["revision"]);
        assert_ne!(image["png"], drawn["png"]);
        assert!(image["png"].as_str().unwrap().starts_with("iVBOR"));
        assert_eq!(host.program_target().await.unwrap(), target);
        assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
        assert_eq!(a.request(&json!({"op":"source"})).await.unwrap(), PAIR);
        let result=a.request(&json!({"op":"apply","title":"Rename output","draft":draft["id"],"revision":delta["revision"]})).await.unwrap();
        let key = result["receipt"]["change"]
            .as_str()
            .unwrap()
            .strip_prefix("VL#")
            .unwrap();
        let report = host.read_change(reader, key, Some("main")).await.unwrap();
        assert_eq!(report["before"]["revision"], target["revision"]);
        assert_eq!(report["after"]["revision"], delta["revision"]);
        assert_eq!(report["current"], report["after"]);
        assert_eq!(result["receipt"]["saved"], folder);
        assert_eq!(result["receipt"]["dirty"], !folder);
        assert_eq!(result["revision"], delta["revision"]);
        assert_eq!(fs::read_to_string(&path).unwrap() == PAIR, !folder);
        host.program_view(Some(view(&host, 2).await));
        let mut read = host
            .attach_program(&host.program_target().await.unwrap(), Uuid::new_v4())
            .await
            .unwrap();
        assert_eq!(read.view().unwrap()["revision"], delta["revision"]);
        assert!(
            read.request(&json!({"op":"source"}))
                .await
                .unwrap()
                .as_str()
                .unwrap()
                .contains("val=\"Z\"")
        );
        let stale = json!({"op":"replace","title":"edit","revision":target["revision"],"xml":PAIR});
        assert!(b.request(&stale).await.is_err());
        let v = view(&host, 3).await;
        host.dispatch(DocumentRequest::Undo {
            id: v.id,
            revision: v.revision,
        })
        .await
        .unwrap();
        host.program_view(Some(view(&host, 4).await));
        assert!(b.request(&stale).await.is_err());
        assert_eq!(
            host.program_target().await.unwrap()["revision"],
            target["revision"]
        );
        for program in [&mut a, &mut b, &mut read] {
            program.shutdown().await;
        }
        host.shutdown().await;
    }
}

#[tokio::test]
async fn quoted_selection_is_frozen_scoped_and_expires_on_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.circ");
    let host = host(dir.path(), "state");
    fs::write(&path, PAIR).unwrap();
    open(&host, &path).await;
    let v = view(&host, 1).await;
    host.program_view(Some(v.clone()));
    let reader = Uuid::new_v4();
    let source = json!({"id":v.id,"revision":v.revision,"root":"main","circuit":"main","instance":[],
        "selection":["w0"],"sample":{"ticks":42},"png":"ignored","path":"ignored"});
    for (field, bad) in [
        ("instance", json!(["c100_100"])),
        ("selection", json!(["w9"])),
        ("revision", json!("old")),
    ] {
        let mut data = source.clone();
        data[field] = bad;
        assert!(host.copy_reference(data, vec![reader]).await.is_err());
    }
    assert!(host.copy_reference(source.clone(), vec![]).await.is_err());
    let id = host
        .copy_reference(source.clone(), vec![reader])
        .await
        .unwrap();
    assert!(
        host.read_reference(Uuid::new_v4(), &id, true)
            .await
            .is_none()
    );
    assert!(
        host.copy_reference_image(&id, "invalid".to_owned())
            .is_err()
    );
    let image = "iVBORw0KGgo=";
    host.copy_reference_image(&id, image.to_owned()).unwrap();
    assert!(host.copy_reference_image(&id, image.to_owned()).is_err());
    let mut next = view(&host, 2).await;
    next.selection = vec!["c100_100".to_owned()];
    host.program_view(Some(next));
    let read = || host.read_reference(reader, &id, false);
    let item = read().await.unwrap();
    assert_eq!(item["selection"], json!(["w0"]));
    assert_eq!(item["sample"]["ticks"], 42);
    assert_eq!(item["status"], "current");
    assert!(item.get("png").is_none() && item.get("path").is_none());
    assert_eq!(
        host.read_reference(reader, &id, true).await.unwrap()["png"],
        image
    );
    host.program_view(None);
    assert_eq!(read().await.unwrap()["status"], "inactive");
    host.workspace
        .lock()
        .await
        .get_mut(&v.id)
        .unwrap()
        .edit(
            &v.revision,
            "main",
            Edit::Wire {
                points: vec![Point { x: 10, y: 20 }, Point { x: 30, y: 20 }],
            },
        )
        .unwrap();
    assert_eq!(read().await.unwrap()["status"], "changed");
    let edited = view(&host, 3).await;
    host.workspace
        .lock()
        .await
        .get_mut(&v.id)
        .unwrap()
        .undo(&edited.revision)
        .unwrap();
    host.program_view(Some(view(&host, 4).await));
    assert_eq!(read().await.unwrap()["status"], "current");
    host.dispatch(DocumentRequest::Close {
        id: v.id.clone(),
        revision: v.revision.clone(),
        discard: false,
    })
    .await
    .unwrap();
    assert!(read().await.is_none());
    open(&host, &path).await;
    assert_eq!(view(&host, 5).await.id, v.id);
    assert!(read().await.is_none());
    host.shutdown().await;
}

#[tokio::test]
async fn copied_regions_do_not_accumulate_indefinitely() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    host.dispatch(DocumentRequest::New {
        name: "draft".into(),
    })
    .await
    .unwrap();
    let v = view(&host, 1).await;
    let reader = Uuid::new_v4();
    let region = json!({"id":v.id,"revision":v.revision,"root":"main","circuit":"main","instance":[],
        "selection":[],"bounds":{"x":-70,"y":0,"width":40,"height":50}});
    let mut ids = vec![];
    for _ in 0..65 {
        ids.push(
            host.copy_reference(region.clone(), vec![reader])
                .await
                .unwrap(),
        );
    }
    assert!(host.read_reference(reader, &ids[0], false).await.is_none());
    assert_eq!(
        host.read_reference(reader, &ids[1], false).await.unwrap()["bounds"]["x"],
        -70
    );
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn locations_outlive_the_program_but_never_follow_ids_into_another_opening() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("original.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let v = view(&host, 1).await;
    host.program_view(Some(v.clone()));
    let target = host.program_target().await.unwrap();
    let mut program = host.attach_program(&target, Uuid::new_v4()).await.unwrap();
    let mut request = json!({"op":"picture","revision":v.revision,"circuit":"main",
        "focus":{"root":"main","instance":[],"items":[{"kind":"wire","id":"w0"},
                       {"kind":"port","id":"c100_100","port":0,"mark":true}]}});
    let drawn = program.request(&request).await.unwrap();
    let mut next = view(&host, 2).await;
    next.selection.push("c200_100".to_owned());
    host.program_view(Some(next));
    request["op"] = json!("location");
    let place = program.destination(&request).await.unwrap();
    request["draft"] = json!("unpublished");
    assert!(program.destination(&request).await.is_err());
    request["draft"] = Value::Null;
    request["focus"]["items"][1]["port"] = json!(99);
    assert!(program.destination(&request).await.is_err());
    drop(program);
    let actual = place.resolve(&host).await.unwrap();
    assert_eq!(actual["items"], drawn["focus"]["items"]);
    assert_eq!(actual["id"], v.id);
    host.workspace
        .lock()
        .await
        .get_mut(&v.id)
        .unwrap()
        .edit(
            &v.revision,
            "main",
            Edit::Wire {
                points: vec![Point { x: 10, y: 20 }, Point { x: 30, y: 20 }],
            },
        )
        .unwrap();
    assert!(place.resolve(&host).await.is_none());
    let edited = view(&host, 3).await;
    host.workspace
        .lock()
        .await
        .get_mut(&v.id)
        .unwrap()
        .undo(&edited.revision)
        .unwrap();
    assert!(place.resolve(&host).await.is_some());
    host.dispatch(DocumentRequest::Close {
        id: v.id.clone(),
        revision: v.revision,
        discard: false,
    })
    .await
    .unwrap();
    open(&host, &path).await;
    assert_eq!(view(&host, 4).await.id, v.id);
    assert!(place.resolve(&host).await.is_none());
    host.shutdown().await;
}

#[tokio::test]
async fn program_publication_follows_the_opening_but_not_the_active_page() {
    let dir = tempfile::tempdir().unwrap();
    let host = host(dir.path(), "state");
    let xml = PAIR.replace(
        "</project>",
        r#"<circuit name="second"><wire from="(20,20)" to="(30,20)"/></circuit></project>"#,
    );
    host.dispatch(DocumentRequest::Import {
        name: "pages".into(),
        xml: xml.clone(),
    })
    .await
    .unwrap();
    host.program_view(Some(view(&host, 1).await));
    let target = host.program_target().await.unwrap();
    let mut program = host.attach_program(&target, Uuid::new_v4()).await.unwrap();
    let request = json!({"op":"replace","revision":target["revision"],
        "xml": xml.replace("val=\"Y\"", "val=\"Z\"")});
    let mut page = view(&host, 2).await;
    page.circuit = "second".into();
    page.selection = vec!["w0".into()];
    page.editing = true;
    host.program_view(Some(page.clone()));
    // Even if another gesture starts after the initial wait, the final
    // check still blocks the write. Private reads remain available.
    assert_eq!(
        program.request(&request).await.unwrap_err().code,
        "STALE_WORKSPACE"
    );
    assert_eq!(program.request(&json!({"op":"source"})).await.unwrap(), xml);
    assert_eq!(view(&host, 3).await.revision, target["revision"]);
    let idle = host.program_idle();
    tokio::pin!(idle);
    tokio::select! {
        biased;
        _ = &mut idle => panic!("unreleased gesture"),
        _ = std::future::ready(()) => {}
    }
    page.sequence += 1;
    page.editing = false;
    host.program_view(Some(page));
    tokio::time::timeout(Duration::from_secs(1), idle)
        .await
        .unwrap();
    // A live read is still page-relative. The explicit edit isn't.
    assert_eq!(
        program
            .request(&json!({"op":"signals", "ids":["w0"]}))
            .await
            .unwrap_err()
            .code,
        "STALE_WORKSPACE"
    );
    let result = program.request(&request).await.unwrap();
    assert_eq!(result["receipt"]["state"], "applied");
    assert_eq!(result["desktop"]["circuit"], "second");
    assert_eq!(result["desktop"]["selection"], json!(["w0"]));
    let next = view(&host, 4).await;
    host.program_view(Some(next.clone()));
    host.workspace
        .lock()
        .await
        .get_mut(&next.id)
        .unwrap()
        .edit(
            &next.revision,
            "second",
            Edit::Wire {
                points: vec![Point { x: 20, y: 30 }, Point { x: 30, y: 30 }],
            },
        )
        .unwrap();
    let moved = view(&host, 5).await;
    host.program_view(Some(moved.clone()));
    let stale = json!({"op":"replace","revision":next.revision,"xml":xml});
    assert_eq!(
        program.request(&stale).await.unwrap_err().code,
        "STALE_WORKSPACE"
    );
    assert_eq!(view(&host, 6).await.revision, moved.revision);
    program.shutdown().await;
    host.shutdown().await;
}
