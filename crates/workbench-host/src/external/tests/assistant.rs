use super::*;
use std::sync::atomic::AtomicBool;

async fn assistant(host: &Host) -> Ticket {
    host.editor_open(view(host, 1).await).await.unwrap()
}

#[tokio::test]
async fn a_paired_client_cannot_claim_the_built_in_edit_path() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = host(root.path(), "state");
    open(&host, &path).await;
    let ticket = connect(&host).await;
    host.external_allow_proposals(ticket.id, true).unwrap();
    assert!(host.editor_open(view(&host, 0).await).await.is_err());
    assert!(host.editor_source(ticket.id).await.is_err());
    assert!(host.external_call(ticket.id, inspect()).await.is_ok());
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn an_assistant_edit_is_a_normal_undoable_change_bound_to_live_content() {
    for folder in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("project");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("example.circ");
        fs::write(&path, PAIR).unwrap();
        let host = desktop(root.path());
        if folder {
            host.dispatch(FolderRequest::FolderOpen { path: dir })
                .await
                .unwrap();
        }
        open(&host, &path).await;
        let ticket = assistant(&host).await;
        let id = ticket.id;
        let (base, source) = host.editor_source(id).await.unwrap();
        let (details, image) = host.editor_picture(id, None).await.unwrap();
        assert_eq!(details["circuit"], "main");
        assert!(image.starts_with(b"\x89PNG"));
        let changed = String::from_utf8(source)
            .unwrap()
            .replace("val=\"Y\"", "val=\"Z\"");
        assert!(
            host.editor_replace(id, &base, changed.clone(), &AtomicBool::new(true))
                .await
                .is_err()
        );
        let ready = AtomicBool::new(false);
        let receipt = host
            .editor_replace(id, &base, changed.clone(), &ready)
            .await
            .unwrap();
        assert_eq!(receipt["state"], "applied");
        assert_eq!(receipt["saved"], folder);
        let (token, bytes) = host.editor_source(id).await.unwrap();
        assert_ne!(token, base);
        assert_eq!(String::from_utf8(bytes).unwrap(), changed);
        assert_eq!(fs::read_to_string(&path).unwrap() == PAIR, !folder);
        let current = view(&host, 2).await;
        host.dispatch(DocumentRequest::Undo {
            id: current.id,
            revision: current.revision,
        })
        .await
        .unwrap();
        host.external_view(id, view(&host, 3).await).unwrap();
        // Even the very same bytes after undo are a new editing context.
        assert!(
            host.editor_replace(id, &base, changed.clone(), &ready)
                .await
                .is_err()
        );
        assert_eq!(host.editor_source(id).await.unwrap().1, PAIR.as_bytes());
        assert_eq!(fs::read_to_string(&path).unwrap(), PAIR);
        host.shutdown().await;
    }
}

#[tokio::test]
#[ignore = "starts JVMs"]
async fn user_drawing_while_an_assistant_is_working_cannot_be_overwritten() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("example.circ");
    fs::write(&path, PAIR).unwrap();
    let host = desktop(root.path());
    open(&host, &path).await;
    let ticket = assistant(&host).await;
    let id = ticket.id;
    let (base, _) = host.editor_source(id).await.unwrap();
    let v = view(&host, 2).await;
    host.dispatch(DocumentRequest::Edit {
        id: v.id,
        revision: v.revision,
        circuit: v.circuit,
        edit: Edit::Wire {
            points: vec![Point { x: 100, y: 300 }, Point { x: 200, y: 300 }],
        },
    })
    .await
    .unwrap();
    host.external_view(id, view(&host, 3).await).unwrap();
    let ready = AtomicBool::new(false);
    let changed = PAIR.replace("val=\"Y\"", "val=\"Z\"");
    assert!(
        host.editor_replace(id, &base, changed, &ready)
            .await
            .is_err()
    );
    let (token, bytes) = host.editor_source(id).await.unwrap();
    let edited = String::from_utf8(bytes)
        .unwrap()
        .replace("val=\"Y\"", "val=\"Z\"");
    host.editor_replace(id, &token, edited, &ready)
        .await
        .unwrap();
    let after = host.external_call(id, inspect()).await.unwrap();
    assert_eq!(after["wires"], 2);
    assert!(after["items"].to_string().contains("\"Z\""));
    host.shutdown().await;
}
