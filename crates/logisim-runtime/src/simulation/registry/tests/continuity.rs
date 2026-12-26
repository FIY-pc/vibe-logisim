use super::*;
use vibe_circuit_document::Edit;

fn workspace() -> Harness {
    let mut h = Harness::new(Deadlines::default());
    std::fs::write(h._dir.path().join("parts.circ"), CIRCUIT).unwrap();
    let xml = CIRCUIT
        .replace("<main ", r##"<lib desc="#Base" name="6"/><lib desc="file#parts.circ" name="7"/><main "##)
        .replace(
            r#"<circuit name="main">"#,
            r#"<circuit name="main"><comp name="Text" lib="6" loc="(30,30)"><a name="text" val="note"/></comp>"#,
        )
        .replace(
            "</project>",
            r#"<circuit name="aux"><comp name="Pin" lib="0" loc="(100,100)"/></circuit></project>"#,
        );
    h.document = Document::from_bytes(
        "test.circ".into(),
        h.document.path.clone(),
        xml.into_bytes(),
        true,
    )
    .unwrap();
    let mut workspace = Workspace::default();
    workspace.insert(h.document.clone()).unwrap();
    Arc::get_mut(&mut h.registry.0).unwrap().workspace =
        Some(Arc::new(tokio::sync::Mutex::new(workspace)));
    h
}

async fn change(h: &mut Harness, circuit: &str, edit: Option<Edit>) -> bool {
    let d = &mut h.document;
    let revision = d.revision().to_owned();
    if let Some(edit) = edit {
        d.edit(&revision, circuit, edit).unwrap();
    } else {
        d.undo(&revision).unwrap();
    }
    h.registry
        .0
        .workspace
        .as_ref()
        .unwrap()
        .lock()
        .await
        .insert(d.clone())
        .unwrap();
    h.registry.reconcile_workspace().await
}

fn update(id: &str, key: &str, value: &str) -> Option<Edit> {
    Some(Edit::Attributes {
        id: id.into(),
        values: BTreeMap::from([(key.into(), value.into())]),
    })
}

#[tokio::test]
async fn notes_and_undo_before_opening_a_secondary_root_keep_the_same_run() {
    let mut h = workspace();
    let mut fake = h.started("main").await;
    let (run, frame, trace) = h.registry.frame().unwrap();
    for value in ["A", "B"] {
        assert!(!change(&mut h, "main", update("c30_30", "text", value)).await);
    }
    assert!(!change(&mut h, "aux", update("c100_100", "label", "probe")).await);
    assert!(!change(&mut h, "aux", None).await);
    let (now, post, history) = h.registry.frame().unwrap();
    assert_eq!(run.run_id, now.run_id);
    assert_eq!(run.started_at, now.started_at);
    assert_ne!(run.revision, now.revision);
    assert_eq!(now.revision, h.document.revision());
    assert_eq!((frame, trace), (post, history));

    let r = h.registry.clone();
    let id = run.run_id;
    let nav = tokio::spawn(async move { r.mirror_for(&id, Some("aux"), Some(vec![])).await });
    assert!(fake.command().await.contains("aux"));
    assert!(fake.line(&ack(2)).await);
    assert_eq!(timeout(WAIT, nav).await.unwrap().unwrap().unwrap(), 2);
    assert!(change(&mut h, "aux", update("c100_100", "label", "new")).await);
    assert!(h.registry.run().is_none());
}

#[tokio::test]
async fn second_edit_never_clears_a_stale_root() {
    for mirror in [true, false] {
        let mut h = workspace();
        let _fake = h.started("main").await;
        let id = h.registry.run().unwrap().run_id;
        let err = h
            .registry
            .navigate_for(Some(&id), Some("aux"), vec!["missing".into()])
            .await
            .unwrap_err();
        assert_eq!(err.code, Code::ComponentMissing);
        assert!(!change(&mut h, "aux", update("c100_100", "label", "changed")).await);
        assert!(!change(&mut h, "main", update("c30_30", "text", "later")).await);
        let err = if mirror {
            h.registry.mirror_for(&id, Some("aux"), Some(vec![])).await
        } else {
            h.registry
                .navigate_for(Some(&id), Some("aux"), vec![])
                .await
        }
        .unwrap_err();
        assert_eq!(err.code, Code::SessionEnded);
        assert!(h.registry.run().is_none());
    }
}

#[tokio::test]
async fn added_and_removed_circuits_are_resolved_from_the_current_revision() {
    let mut h = workspace();
    let _fake = h.started("main").await;
    let id = h.registry.run().unwrap().run_id;
    assert!(!change(&mut h, "aux", Some(Edit::DeleteCircuit)).await);
    let removed = h
        .registry
        .navigate_for(Some(&id), Some("aux"), vec![])
        .await
        .unwrap_err();
    assert_eq!(removed.code, Code::UnknownCircuit);
    assert!(
        !change(
            &mut h,
            "main",
            Some(Edit::AddCircuit { name: "new".into() })
        )
        .await
    );
    let added = h
        .registry
        .navigate_for(Some(&id), Some("new"), vec![])
        .await
        .unwrap_err();
    assert_eq!(added.code, Code::SessionEnded);
    assert!(h.registry.run().is_none());
}

#[tokio::test]
async fn annotations_cannot_hide_a_changed_library() {
    let mut h = workspace();
    let _fake = h.started("main").await;
    let id = h.registry.run().unwrap().run_id;
    assert!(!change(&mut h, "main", update("c30_30", "text", "first")).await);
    std::fs::write(
        h._dir.path().join("parts.circ"),
        CIRCUIT.replace("100,100", "110,100"),
    )
    .unwrap();
    assert!(change(&mut h, "main", update("c30_30", "text", "next")).await);
    let doc = RunDocument {
        revision: h.document.snapshot(),
        view: h.document.view().unwrap(),
    };
    let err = h
        .registry
        .refresh(doc, "main", &id, 8.0, true, &BTreeMap::new())
        .await
        .unwrap_err();
    assert_eq!(err.code, Code::SessionEnded);
    assert!(h.registry.run().is_none());
}

fn wire(points: &[(i32, i32)]) -> Edit {
    Edit::Wire {
        points: points
            .iter()
            .map(|&(x, y)| vibe_circuit_document::Point { x, y })
            .collect(),
    }
}

async fn wired() -> (Harness, Fake) {
    let mut h = Harness::new(Deadlines::default());
    let xml = r##"<project source="2.16.1.4" version="1.0"><lib desc="#Wiring" name="0"/>
    <main name="main"/><circuit name="main">
    <comp lib="0" loc="(0,0)" name="Pin"/><wire from="(0,0)" to="(10,0)"/>
    <comp lib="0" loc="(10,0)" name="Pin"><a name="output" val="true"/></comp>
    <comp lib="0" loc="(10,60)" name="Pin"><a name="output" val="true"/></comp>
    </circuit></project>"##;
    h.document = Document::from_bytes(
        "test.circ".into(),
        h.document.path.clone(),
        xml.into(),
        true,
    )
    .unwrap();
    let mut documents = Workspace::default();
    documents.insert(h.document.clone()).unwrap();
    Arc::get_mut(&mut h.registry.0).unwrap().workspace =
        Some(Arc::new(tokio::sync::Mutex::new(documents)));
    let fake = h.started("main").await;
    (h, fake)
}

#[tokio::test]
async fn reroute_repaints_subscribers_and_future_deltas_without_changing_samples() {
    let (mut h, mut fake) = wired().await;
    let (run, original, trace) = h.registry.frame().unwrap();
    let mut reader = h.registry.subscribe();
    next(&mut reader).await;
    next(&mut reader).await;
    let reroute = Edit::Batch {
        edits: vec![
            Edit::Delete {
                ids: vec!["w0".into()],
            },
            wire(&[(0, 0), (0, -20), (10, -20), (10, 0)]),
        ],
    };
    assert!(!change(&mut h, "main", Some(reroute)).await);
    let event = next(&mut reader).await;
    assert_eq!(started(&event).revision, h.document.revision());
    assert_eq!(started(&event).run_id, run.run_id);
    let repaint = next(&mut reader).await;
    assert!(frame(&repaint).full);
    let lines = &frame(&repaint).paint.wires["#00d200"];
    assert_eq!(lines.len(), 12);
    assert!(!lines.as_chunks::<4>().0.contains(&[0, 0, 10, 0]));
    let (_, current, waveform) = h.registry.frame().unwrap();
    assert_eq!((original, trace), (current, waveform));
    // Incoming paint still uses the single original segment.
    assert!(fake.line(&frame_line(false, 2)).await);
    let delta = next(&mut reader).await;
    assert_eq!(&frame(&delta).paint.wires["#006400"], lines);
    let mut late = h.registry.subscribe();
    next(&mut late).await;
    let full = next(&mut late).await;
    assert_eq!(frame(&full).paint.wires, frame(&delta).paint.wires);
    assert!(!change(&mut h, "main", None).await);
    next(&mut reader).await;
    let undo = next(&mut reader).await;
    assert_eq!(frame(&undo).paint.wires["#006400"], [0, 0, 10, 0]);
    // Reaching an additional terminal is an electrical edit.
    assert!(change(&mut h, "main", Some(wire(&[(10, 0), (10, 60)]))).await);
}

#[tokio::test]
async fn reroutes_refuse_unsettled_paint_and_unknown_wire_sources() {
    let (mut h, mut fake) = wired().await;
    let mut reader = h.registry.subscribe();
    next(&mut reader).await;
    next(&mut reader).await;
    let pending = frame_line(false, 2).replace("pending=\"false\"", "pending=\"true\"");
    assert!(fake.line(&pending).await);
    assert!(frame(&next(&mut reader).await).clock.pending);
    assert!(change(&mut h, "main", Some(wire(&[(10, 0), (10, -20)]))).await);
    let (mut h, _stream) = wired().await;
    assert!(change(&mut h, "main", Some(wire(&[(500, 0), (510, 0)]))).await);
}
