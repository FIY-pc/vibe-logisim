//! File sessions and host snapshots use the same edit and experiment operations.
use serde_json::{Value, json};
use std::fs;
use vibe_circuit_document::{Document, EMPTY_CIRCUIT, Edit};
use vibe_circuit_services::Workspace;

fn example() -> String {
    EMPTY_CIRCUIT.replace("2.7.1", "2.16.2.2").replace(
        "</circuit>",
        r#"<comp lib="0" name="Pin" loc="(80,100)"><a name="tristate" val="false"/></comp>
        <comp lib="0" name="Pin" loc="(160,100)"><a name="output" val="true"/></comp>
        </circuit>"#,
    )
}

async fn connect(workspace: &mut Workspace) -> Value {
    let revision = workspace.view().unwrap()["revision"].clone();
    let draft = workspace
        .request(&json!({"op":"fork", "revision":revision}))
        .await
        .unwrap();
    let edit = workspace
        .request(&json!({
            "op":"edit", "circuit":"main", "revision":revision, "draft":draft["id"],
            "edit":{"kind":"wire","points":[{"x":80,"y":100},{"x":160,"y":100}]}
        }))
        .await
        .unwrap();
    json!({"op":"apply", "title":"Connect pins", "draft":draft["id"], "revision":edit["revision"]})
}

#[tokio::test]
async fn host_publishes_the_simulated_draft_once_and_keeps_the_users_prior_edit() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("pins.circ");
    fs::write(&path, example()).unwrap();
    let mut host = Document::open(&path).unwrap();
    host.edit(
        &host.revision(),
        "main",
        Edit::AddCircuit {
            name: "unsaved".into(),
        },
    )
    .unwrap();
    let before = host.bytes().to_vec();
    let mut branch = Workspace::from_document(host.clone()).unwrap();
    let view = branch.view().unwrap();
    assert_eq!(view["circuits"][1]["name"], "unsaved");
    assert_eq!(view["dirty"], true);
    assert_eq!(view["canUndo"], false);
    let apply = connect(&mut branch).await;
    let start = branch
        .request(&json!({
            "op":"start","circuit":"main","engine":"rust",
            "draft":apply["draft"],"revision":apply["revision"],
            "drives":{"input":"c80_100"},"observe":{"output":{"component":"c160_100"}}
        }))
        .await
        .unwrap();
    assert_eq!(start["signals"]["output"], "0");
    let mut wrong = apply.clone();
    wrong["revision"] = view["revision"].clone();
    assert_eq!(
        branch.prepared(&wrong).err().unwrap().code,
        "STALE_REVISION"
    );
    let (preview, patch) = branch.prepared(&apply).unwrap();
    assert_eq!(preview.revision(), start["revision"]);
    assert_eq!(branch.document().unwrap().bytes(), before);
    assert_eq!(host.bytes(), before);
    host.apply_prepared(&patch).unwrap();
    assert_eq!(host.bytes(), preview.bytes());
    let frame = branch
        .request(&json!({
            "op":"set","run":start["run"],"values":{"input":1}
        }))
        .await
        .unwrap();
    assert_eq!(frame["signals"]["output"], "1");
    host.undo(&host.revision()).unwrap();
    assert_eq!(host.bytes(), before);
    // Undo restores the bytes, not the occurrence the patch was prepared for.
    assert!(host.apply_prepared(&patch).is_err());
    host.undo(&host.revision()).unwrap();
    assert_eq!(host.bytes(), example().as_bytes());
    assert_eq!(fs::read_to_string(&path).unwrap(), example());
    branch.shutdown().await;
}

#[tokio::test]
async fn same_edit_in_a_file_and_a_branch_but_only_a_file_can_write_to_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("pins.circ");
    let other = tmp.path().join("other.circ");
    let export = tmp.path().join("other.zip");
    fs::write(&path, example()).unwrap();
    let mut file = Workspace::new();
    let mut branch = Workspace::from_document(Document::open(&path).unwrap()).unwrap();
    let opened = file
        .request(&json!({"op":"open","path":path}))
        .await
        .unwrap();
    let snapshot = branch.view().unwrap();
    assert_eq!(snapshot["dependencies"], opened["dependencies"]);
    let edit = connect(&mut branch).await;
    for op in ["importImage", "importCircuit"] {
        let mut req = edit.clone();
        req["op"] = json!(op);
        req["path"] = json!(path);
        assert_eq!(branch.request(&req).await.unwrap_err().code, "HOST_OWNED");
    }
    let applied = branch.request(&edit).await.unwrap();
    let own = connect(&mut file).await;
    let offline = file.request(&own).await.unwrap();
    assert_eq!(applied["revision"], offline["revision"]);
    let rev = &applied["revision"];
    for req in [
        json!({"op":"save","revision":rev}),
        json!({"op":"save","revision":rev,"path":other}),
        json!({"op":"export","revision":rev,"path":export}),
    ] {
        assert_eq!(branch.request(&req).await.unwrap_err().code, "HOST_OWNED");
    }
    for op in ["open", "new", "newFromCircuit", "outline", "inspect"] {
        assert!(
            branch
                .request(&json!({"op":op,"path":path,"revision":rev}))
                .await
                .is_err()
        );
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), example());
    assert!(!other.exists() && !export.exists());
    file.request(&json!({"op":"save","revision":rev}))
        .await
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), branch.document().unwrap().bytes());
    file.shutdown().await;
    branch.shutdown().await;
}

#[tokio::test]
async fn snapshot_pins_the_actual_relative_dependency_until_publication() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("pins.circ");
    let dependency = tmp.path().join("nested.circ");
    fs::write(&dependency, EMPTY_CIRCUIT).unwrap();
    fs::write(
        &path,
        example().replace("<main ", r#"<lib name="7" desc="file#nested.circ"/><main "#),
    )
    .unwrap();
    let mut branch = Workspace::from_document(Document::open(&path).unwrap()).unwrap();
    let expected =
        vibe_logisim_runtime::LibrarySnapshot::read(&Document::open(&path).unwrap().snapshot())
            .unwrap();
    assert_eq!(&expected, branch.libraries().unwrap());
    let apply = connect(&mut branch).await;
    assert!(branch.prepared(&apply).is_ok());
    fs::write(&dependency, example()).unwrap();
    assert_eq!(branch.prepared(&apply).err().unwrap().code, "LIBRARIES");
    assert_eq!(branch.view().unwrap_err().code, "LIBRARIES");
    branch.shutdown().await;
}
