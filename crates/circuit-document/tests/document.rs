use std::collections::BTreeMap;
use vibe_circuit_document::{Document, Edit, Error, Point};

#[test]
fn external_reload_checks_both_versions_and_keeps_unsaved_draft_in_undo() {
    use vibe_circuit_document::{EMPTY_CIRCUIT, SourceStatus};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.circ");
    std::fs::write(&path, EMPTY_CIRCUIT).unwrap();
    let mut d = Document::open(&path).unwrap();
    d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![Point { x: 10, y: 10 }, Point { x: 90, y: 10 }],
        },
    )
    .unwrap();
    let draft = d.bytes().to_vec();
    let draft_revision = d.revision();
    let external = EMPTY_CIRCUIT.replace(
        "</circuit>",
        "<wire from=\"(20,20)\" to=\"(40,20)\"/></circuit>",
    );
    std::fs::write(&path, &external).unwrap();
    let SourceStatus::Modified { revision } = d.source_status() else {
        panic!("external change not detected")
    };
    assert!(d.reload(&draft_revision, &revision, false).is_err());
    assert!(matches!(
        d.reload("outdated-draft", &revision, true),
        Err(Error::StaleRevision)
    ));
    assert!(matches!(
        d.reload(&draft_revision, "outdated-source", true),
        Err(Error::ExternalChange)
    ));
    assert_eq!(d.bytes(), draft);
    let id = d.id.clone();
    d.reload(&draft_revision, &revision, true).unwrap();
    assert_eq!(d.id, id);
    assert!(!d.dirty());
    assert_eq!(d.bytes(), external.as_bytes());
    d.undo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), draft);
    assert!(d.dirty());
    assert_eq!(std::fs::read(&path).unwrap(), external.as_bytes());
    std::fs::write(&path, "broken XML").unwrap();
    assert!(
        d.reload(
            &d.revision(),
            &vibe_circuit_document::digest(b"broken XML"),
            true
        )
        .is_err()
    );
    assert_eq!(d.bytes(), draft);
    std::fs::remove_file(&path).unwrap();
    assert!(matches!(d.source_status(), SourceStatus::Missing));
    assert!(matches!(
        d.save(&d.revision(), None),
        Err(Error::ExternalChange)
    ));
    assert!(!path.exists());
}

#[test]
fn save_as_cannot_reuse_identity_of_another_open_document() {
    use vibe_circuit_document::{EMPTY_CIRCUIT, Workspace};
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("original.circ");
    let copy = dir.path().join("copy.circ");
    let session = dir.path().join("session");
    std::fs::write(&original, EMPTY_CIRCUIT).unwrap();
    let mut w = Workspace::default();
    let doc = w.open(&original).unwrap();
    let saved = w.save(&doc.id, &doc.revision, Some(&copy)).unwrap();
    assert_eq!(saved.id, doc.id);
    assert_eq!(saved.path.as_ref(), Some(&copy.canonicalize().unwrap()));
    let reopened = w.open(&original).unwrap();
    assert_ne!(reopened.id, doc.id);
    assert_eq!(w.documents.len(), 2);
    assert_eq!(
        w.get(&doc.id).unwrap().path.as_ref(),
        Some(&copy.canonicalize().unwrap())
    );
    assert!(w.save(&doc.id, &doc.revision, Some(&original)).is_err());
    w.persist(&session).unwrap();
    let mut recovered = Workspace::restore(&session).unwrap();
    recovered.close(&doc.id, false).unwrap();
    assert_eq!(recovered.open(&copy).unwrap().id, doc.id);
    assert_eq!(recovered.open(&original).unwrap().id, reopened.id);
}
#[test]
fn free_wires_roundtrip_and_history_preserves_exact_original() {
    let mut d = Document::new("wire.circ".into());
    let original = d.bytes().to_vec();
    let rev = d.revision();
    d.edit(
        &rev,
        "main",
        Edit::Wire {
            points: vec![
                Point { x: 10, y: 10 },
                Point { x: 100, y: 10 },
                Point { x: 100, y: 80 },
            ],
        },
    )
    .unwrap();
    assert_eq!(d.view().unwrap().circuits[0].wires.len(), 2);
    assert!(matches!(d.undo(&rev), Err(Error::StaleRevision)));
    d.undo(&d.revision()).unwrap();
    assert_eq!(d.bytes(), original);
    d.redo(&d.revision()).unwrap();
    assert_eq!(d.view().unwrap().circuits[0].wires.len(), 2);
}
#[test]
fn failed_edit_does_not_partially_apply() {
    let mut d = Document::new("x.circ".into());
    let original = d.bytes().to_vec();
    let result = d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![
                Point { x: 0, y: 0 },
                Point { x: 100, y: 0 },
                Point { x: 120, y: 20 },
            ],
        },
    );
    assert!(result.is_err());
    assert_eq!(d.bytes(), original);
    assert!(!d.view().unwrap().can_undo);
}
#[test]
fn save_rejects_external_changes_and_never_overwrites_other_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.circ");
    let mut d = Document::new("a.circ".into());
    d.save(&d.revision(), Some(&path)).unwrap();
    assert!(!d.dirty());
    d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![Point { x: 0, y: 0 }, Point { x: 100, y: 0 }],
        },
    )
    .unwrap();
    std::fs::write(&path, b"external change").unwrap();
    assert!(matches!(
        d.save(&d.revision(), None),
        Err(Error::ExternalChange)
    ));
    assert_eq!(std::fs::read(&path).unwrap(), b"external change");
    let other = dir.path().join("other.circ");
    std::fs::write(&other, b"keep me").unwrap();
    assert!(d.save(&d.revision(), Some(&other)).is_err());
    assert_eq!(std::fs::read(&other).unwrap(), b"keep me");
}
#[test]
fn rename_updates_subcircuit_references_but_not_builtin_names() {
    let mut d = Document::new("x.circ".into());
    d.edit(
        &d.revision(),
        "main",
        Edit::AddCircuit {
            name: "child".into(),
        },
    )
    .unwrap();
    d.edit(
        &d.revision(),
        "main",
        Edit::Place {
            name: "child".into(),
            library: None,
            location: Point { x: 200, y: 100 },
            attributes: BTreeMap::new(),
        },
    )
    .unwrap();
    d.edit(
        &d.revision(),
        "child",
        Edit::RenameCircuit {
            name: "renamed".into(),
        },
    )
    .unwrap();
    assert_eq!(d.view().unwrap().circuits[0].components[0].name, "renamed");
    assert!(
        d.edit(&d.revision(), "renamed", Edit::DeleteCircuit)
            .is_err()
    );
}
#[test]
fn unknown_xml_and_memory_contents_survive_edits() {
    let source = vibe_circuit_document::EMPTY_CIRCUIT
        .replace(
            "<options/>",
            "<options custom=\"keep\"><a name=\"unrecognized\" val=\"value\"/></options>",
        )
        .replace(
            "</circuit>",
            "<appear><circ-port x=\"5\" y=\"7\"/></appear><!-- keep comment --></circuit>",
        );
    let mut d = Document::from_bytes("x.circ".into(), None, source.into_bytes(), false).unwrap();
    d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![Point { x: 0, y: 0 }, Point { x: 10, y: 0 }],
        },
    )
    .unwrap();
    let source = String::from_utf8_lossy(d.bytes());
    assert!(source.contains("unrecognized"));
    assert!(source.contains("circ-port"));
    assert!(source.contains("keep comment"));
}

#[test]
fn recovery_and_reopening_keep_identity_without_saving_drafts() {
    use vibe_circuit_document::Workspace;
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("example.circ");
    let session = directory.path().join("session");
    let wire = |x: i32| Edit::Wire {
        points: vec![Point { x, y: 0 }, Point { x: x + 50, y: 0 }],
    };
    let mut w = Workspace::default();
    let id = w.insert(Document::new("example.circ".into())).unwrap().id;
    w.persist(&session).unwrap();
    let d = w.get_mut(&id).unwrap();
    d.save(&d.revision(), Some(&file)).unwrap();
    let original = std::fs::read(&file).unwrap();
    for x in [0, 100, 200] {
        d.edit(&d.revision(), "main", wire(x)).unwrap();
    }
    d.undo(&d.revision()).unwrap();
    let revision = d.revision();
    // Edits after the first write are appended to the journal; a crash can
    // leave a torn record behind them.
    w.persist(&session).unwrap();
    let journal = std::fs::read_dir(&session)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().is_some_and(|e| e == "log"))
        .unwrap();
    let mut torn = std::fs::read(&journal).unwrap();
    torn.extend_from_slice(b"VLJ1\x10\0\0\0");
    std::fs::write(&journal, torn).unwrap();
    let mut recovered = Workspace::restore(&session).unwrap();
    let d = recovered.get_mut(&id).unwrap();
    assert_eq!(d.revision(), revision);
    assert!(d.dirty());
    assert_eq!(
        d.path.as_deref(),
        Some(file.canonicalize().unwrap().as_path())
    );
    assert_eq!(
        d.redo(&d.revision()).unwrap().title,
        "连接导线 (200,0) \u{2192} (250,0)"
    );
    assert_eq!(
        d.undo(&d.revision()).unwrap().title,
        "连接导线 (200,0) \u{2192} (250,0)"
    );
    d.edit(&d.revision(), "main", wire(300)).unwrap();
    let revision = d.revision();
    recovered.persist(&session).unwrap();
    let mut recovered = Workspace::restore(&session).unwrap();
    let d = recovered.get_mut(&id).unwrap();
    assert_eq!(d.revision(), revision);
    assert!(!d.view().unwrap().can_redo);
    for _ in 0..3 {
        d.undo(&d.revision()).unwrap();
    }
    assert_eq!(d.bytes(), original);
    assert!(!d.dirty());
    assert_eq!(std::fs::read(&file).unwrap(), original);
    d.redo(&d.revision()).unwrap();
    assert!(recovered.close(&id, false).is_err());
    recovered.close(&id, true).unwrap();
    recovered.persist(&session).unwrap();
    let mut recovered = Workspace::restore(&session).unwrap();
    assert!(recovered.documents.is_empty());
    assert_eq!(recovered.open(&file).unwrap().id, id);
    assert_eq!(recovered.get(&id).unwrap().bytes(), original);
}

#[test]
fn multiline_memory_values_remain_text_nodes() {
    let mut d = Document::new("memory.circ".into());
    let contents = "addr/data: 8 8\n0: 01 02 03\n";
    d.edit(
        &d.revision(),
        "main",
        Edit::Place {
            name: "ROM".into(),
            library: Some("4".into()),
            location: Point { x: 100, y: 100 },
            attributes: BTreeMap::from([("contents".into(), contents.into())]),
        },
    )
    .unwrap();
    let original = d.view().unwrap().circuits[0].components[0].attributes["contents"].clone();
    let recovered =
        Document::from_bytes("memory.circ".into(), None, d.bytes().to_vec(), false).unwrap();
    assert_eq!(
        recovered.view().unwrap().circuits[0].components[0].attributes["contents"],
        original
    );
    assert!(String::from_utf8_lossy(d.bytes()).contains(">addr/data: 8 8\n"));
}

#[test]
fn save_as_overwrite_checks_target_and_open_document_identity() {
    use vibe_circuit_document::{Workspace, digest};
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.circ");
    let target = directory.path().join("target.circ");
    let mut workspace = Workspace::default();
    let doc = workspace
        .insert(Document::new("source.circ".into()))
        .unwrap();
    workspace
        .save(&doc.id, &doc.revision, Some(&source))
        .unwrap();
    let original = std::fs::read(&source).unwrap();
    std::fs::write(&target, &original).unwrap();
    let expected = digest(&original);
    assert!(
        workspace
            .save(&doc.id, &doc.revision, Some(&target))
            .is_err()
    );
    std::fs::write(&target, b"changed externally").unwrap();
    assert!(
        workspace
            .save_checked(&doc.id, &doc.revision, Some(&target), Some(&expected))
            .is_err()
    );
    assert_eq!(std::fs::read(&target).unwrap(), b"changed externally");
    std::fs::write(&target, &original).unwrap();
    let open = workspace.open(&target).unwrap();
    assert!(
        workspace
            .save_checked(&doc.id, &doc.revision, Some(&target), Some(&expected))
            .is_err()
    );
    std::fs::remove_file(&target).unwrap();
    let alias = directory.path().join(".").join("target.circ");
    assert!(
        workspace
            .save(&doc.id, &doc.revision, Some(&alias))
            .is_err()
    );
    assert!(!target.exists());
    assert_eq!(
        workspace.get(&doc.id).unwrap().path,
        Some(source.canonicalize().unwrap())
    );
    assert_eq!(workspace.get(&open.id).unwrap().path, open.path);
    assert_eq!(workspace.get(&open.id).unwrap().bytes(), original);
    assert!(workspace.close(&open.id, false).is_err());
    std::fs::write(&target, b"other").unwrap();
    assert!(workspace.close(&open.id, false).is_err());
    std::fs::write(&target, &original).unwrap();
    workspace.close(&open.id, false).unwrap();
    let saved = workspace
        .save_checked(&doc.id, &doc.revision, Some(&target), Some(&expected))
        .unwrap();
    assert_eq!(saved.id, doc.id);
    assert_eq!(saved.path.as_ref(), Some(&target.canonicalize().unwrap()));
    assert_ne!(workspace.open(&source).unwrap().id, doc.id);
    assert_eq!(std::fs::read(&source).unwrap(), original);
}

#[test]
fn save_as_rebases_external_libraries_and_history_without_changing_original() {
    let root = tempfile::tempdir().unwrap();
    let original = root.path().join("original");
    let copied = root.path().join("copied");
    std::fs::create_dir(&original).unwrap();
    std::fs::create_dir(&copied).unwrap();
    let path = original.join("main.circ");
    let xml = vibe_circuit_document::EMPTY_CIRCUIT.replace(
        "<main name=\"main\"/>",
        "<lib name=\"100\" desc=\"file#parts/logic.circ\"/><lib name=\"101\" desc=\"jar#parts/devices.jar#example.Devices\"/><main name=\"main\"/>",
    );
    std::fs::write(&path, &xml).unwrap();
    let mut d = Document::open(&path).unwrap();
    d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![Point { x: 10, y: 10 }, Point { x: 50, y: 10 }],
        },
    )
    .unwrap();
    d.save(&d.revision(), Some(&copied.join("copy.circ")))
        .unwrap();
    let library = |d: &Document, id: &str| {
        d.view()
            .unwrap()
            .libraries
            .into_iter()
            .find(|l| l.id == id)
            .unwrap()
            .descriptor
    };
    assert_eq!(
        library(&d, "100"),
        format!(
            "file#{}",
            std::path::Path::new("..")
                .join("original")
                .join("parts")
                .join("logic.circ")
                .display()
        )
    );
    assert!(library(&d, "101").ends_with("#example.Devices"));
    let reference = library(&d, "100");
    d.undo(&d.revision()).unwrap();
    assert_eq!(library(&d, "100"), reference);
    assert!(d.view().unwrap().circuits[0].wires.is_empty());
    d.redo(&d.revision()).unwrap();
    assert_eq!(library(&d, "100"), reference);
    assert_eq!(d.view().unwrap().circuits[0].wires.len(), 1);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), xml);
}

#[test]
fn palette_identity_ignores_edits_but_follows_libraries() {
    use vibe_circuit_document::EMPTY_CIRCUIT;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.circ");
    std::fs::write(&path, EMPTY_CIRCUIT).unwrap();
    let mut d = Document::open(&path).unwrap();
    let original = d.palette_identity();
    d.edit(
        &d.revision(),
        "main",
        Edit::Wire {
            points: vec![Point { x: 10, y: 10 }, Point { x: 90, y: 10 }],
        },
    )
    .unwrap();
    assert_eq!(d.palette_identity(), original);
    assert_eq!(d.view().unwrap().palette_identity, original);
    let with_library = EMPTY_CIRCUIT.replace(
        "<lib desc=\"#Wiring\" name=\"0\"/>",
        "<lib desc=\"#Wiring\" name=\"0\"/><lib desc=\"#Gates\" name=\"1\"/>",
    );
    std::fs::write(&path, &with_library).unwrap();
    d.reload(
        &d.revision(),
        &vibe_circuit_document::digest(with_library.as_bytes()),
        true,
    )
    .unwrap();
    assert_ne!(d.palette_identity(), original);
}

#[test]
fn a_revision_reports_the_changed_circuits_and_their_new_ids() {
    let xml = r##"<project source="2.7.1" version="1.0">
  <lib desc="#Wiring" name="0"/>
  <main name="main"/>
  <circuit name="main">
    <wire from="(100,100)" to="(200,100)"/>
    <comp lib="0" loc="(100,100)" name="Pin"/>
  </circuit>
  <circuit name="child">
    <comp lib="0" loc="(40,60)" name="Pin"/>
  </circuit>
</project>
"##;
    let open =
        || Document::from_bytes("main.circ".into(), None, xml.as_bytes().to_vec(), false).unwrap();
    let mut d = open();
    let before = d.snapshot();
    let edit = d
        .edit(
            &d.revision(),
            "main",
            Edit::Move {
                ids: vec!["c100_100".into()],
                delta: Point { x: 0, y: 20 },
                detach: None,
            },
        )
        .unwrap();
    assert_eq!(edit.components, ["c100_120"]);
    let changes = before.changes(&d.snapshot()).expect("in place");
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].name, "main");
    assert_eq!(changes[0].removed, ["c100_100"]);
    assert_eq!(changes[0].added.len(), 1);
    assert_eq!(changes[0].added[0].0, "c100_120");
    assert_eq!(changes[0].wires.len(), 1);
    // A new circuit is read once, when the project loads, so it cannot be
    // applied in place.
    let mut d = open();
    let before = d.snapshot();
    let wide = xml.replace(
        "  <circuit name=\"child\">",
        "  <circuit name=\"extra\">\n  </circuit>\n  <circuit name=\"child\">",
    );
    d.edit(
        &d.revision(),
        "main",
        Edit::Replace {
            xml: wide,
            title: None,
        },
    )
    .unwrap();
    assert!(before.changes(&d.snapshot()).is_none());
}

#[test]
fn simultaneous_saves_of_one_original_leave_one_winner_and_the_other_drafts_intact() {
    use std::{fs, sync::Barrier, thread};
    use vibe_circuit_document::EMPTY_CIRCUIT;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("shared.circ");
    let original = EMPTY_CIRCUIT.replace(
        "</project>",
        &format!("<!--{}--></project>", " ".repeat(256 * 1024)),
    );
    fs::write(&path, original).unwrap();
    let start = Barrier::new(6);
    let outcomes = thread::scope(|scope| {
        let mut workers = Vec::new();
        for i in 0..6 {
            let mut doc = Document::open(&path).unwrap();
            let y = 100 + 10 * i;
            doc.edit(
                &doc.revision(),
                "main",
                Edit::Wire {
                    points: vec![Point { x: 10, y }, Point { x: 90, y }],
                },
            )
            .unwrap();
            let start = &start;
            workers.push(scope.spawn(move || {
                let draft = doc.revision();
                start.wait();
                let result = doc.save(&draft, None);
                assert_eq!(doc.dirty(), result.is_err());
                assert_eq!(doc.revision(), draft);
                (result, draft)
            }));
        }
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>()
    });
    let winners: Vec<_> = outcomes.iter().filter(|(r, _)| r.is_ok()).collect();
    assert_eq!(winners.len(), 1, "{outcomes:?}");
    assert_eq!(Document::open(&path).unwrap().revision(), winners[0].1);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn file_identity_detects_same_size_replacement_with_preserved_time() {
    use std::fs::{File, rename, write};
    use vibe_circuit_document::FileStamp;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("lib.circ");
    let copy = root.path().join("replacement.circ");
    write(&path, "A").unwrap();
    let original = File::open(&path).unwrap();
    let stamp = FileStamp::of(&original).unwrap();
    let modified = original.metadata().unwrap().modified().unwrap();
    assert_eq!(stamp, FileStamp::at(&path).unwrap());
    drop(original);
    write(&copy, "A").unwrap();
    File::options()
        .write(true)
        .open(&copy)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    rename(&copy, &path).unwrap();
    let other = FileStamp::at(&path).unwrap();
    assert_ne!(stamp.identity_key(), other.identity_key());
    assert_ne!(stamp, other);
}

#[cfg(unix)]
#[test]
fn replacing_a_private_file_keeps_its_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("draft.circ");
    let mut doc = Document::new("draft".into());
    doc.save(&doc.revision(), Some(&path)).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    doc.save(&doc.revision(), None).unwrap();
    assert_eq!(
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn document_and_history_writers_exclude_other_processes_only_on_the_same_path() {
    use std::{env, fs, path::PathBuf, process::Command};
    use vibe_circuit_document::{Error, FileReplacement};

    const CHILD: &str = "VIBE_TEST_REPLACEMENT_GUARD_DIRECTORY";
    if let Some(dir) = env::var_os(CHILD) {
        let dir = PathBuf::from(dir);
        let shared = dir.join("shared.circ").canonicalize().unwrap();
        assert!(matches!(
            FileReplacement::lock(&shared),
            Err(Error::ExternalChange)
        ));
        let independent = dir.join("independent.circ");
        FileReplacement::lock(&independent)
            .unwrap()
            .verify(&independent)
            .unwrap();
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    let shared = dir.path().join("shared.circ");
    fs::write(&shared, "original").unwrap();
    fs::write(dir.path().join("independent.circ"), "other").unwrap();
    let guard = FileReplacement::lock(&shared).unwrap();
    let child = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "document_and_history_writers_exclude_other_processes_only_on_the_same_path",
        ])
        .env(CHILD, dir.path())
        .output()
        .unwrap();
    assert!(child.status.success(), "{child:?}");
    assert!(String::from_utf8_lossy(&child.stdout).contains("1 passed"));
    guard.verify(&shared).unwrap();
    drop(guard);
    FileReplacement::lock(&shared)
        .unwrap()
        .verify(&shared)
        .unwrap();
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn saving_records_the_identity_visible_after_the_write_handle_closes() {
    use vibe_circuit_document::FileStamp;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("draft.circ");
    let mut doc = Document::new("draft".into());
    let mut previous = None;
    for n in 0..6 {
        let revision = doc.revision();
        doc.save(&revision, (n == 0).then_some(path.as_path()))
            .unwrap();
        assert_eq!(doc.replaced_file(), previous.as_ref());
        let published = FileStamp::entry(&path).unwrap();
        assert_eq!(doc.last_write(), Some(&published));
        assert_eq!(published, FileStamp::at(&path).unwrap());
        previous = Some(published);
    }
}

#[test]
fn save_as_keeps_basename_fallbacks_on_reopen_undo_and_redo() {
    use std::{fs, path::Path};
    use vibe_circuit_document::EMPTY_CIRCUIT;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let path = root.join("main.circ");
    let copies = root.join("copies");
    fs::create_dir(&copies).unwrap();
    let copy = copies.join("copy.circ");
    let other = root.join("missing").join("logic.circ");
    let xml = EMPTY_CIRCUIT.replace(
        "<main ",
        &format!(r#"<lib name="100" desc="file#{}"/><lib name="101" desc="jar#old\more\io.jar#example.IO"/><main "#, other.display()),
    );
    fs::write(&path, &xml).unwrap();
    fs::write(root.join("logic.circ"), EMPTY_CIRCUIT).unwrap();
    fs::write(root.join("io.jar"), b"original").unwrap();
    fs::write(copies.join("io.jar"), b"different").unwrap();
    let mut doc = Document::open(&path).unwrap();
    let edit = Edit::Wire {
        points: vec![Point { x: 10, y: 10 }, Point { x: 50, y: 10 }],
    };
    doc.edit(&doc.revision(), "main", edit).unwrap();
    doc.undo(&doc.revision()).unwrap();
    let relocated = doc.bytes_at_path(Some(&copy)).unwrap();
    doc.save(&doc.revision(), Some(&copy)).unwrap();
    let check = |d: &Document| {
        let descs = d.library_descriptors();
        assert!(descs.contains(&format!(
            "file#{}",
            Path::new("..").join("logic.circ").display()
        )));
        assert!(descs.contains(&format!(
            "jar#{}#example.IO",
            Path::new("..").join("io.jar").display()
        )));
    };
    assert_eq!(
        std::str::from_utf8(doc.bytes()).unwrap(),
        std::str::from_utf8(&relocated).unwrap()
    );
    check(&Document::open(&copy).unwrap());
    doc.redo(&doc.revision()).unwrap();
    check(&doc);
    doc.undo(&doc.revision()).unwrap();
    check(&doc);
    assert_eq!(fs::read_to_string(&path).unwrap(), xml);
    assert_eq!(fs::read(copies.join("io.jar")).unwrap(), b"different");
}
