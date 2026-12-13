use super::*;

fn sample() -> (tempfile::TempDir, Folder) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("sample");
    fs::create_dir(&path).unwrap();
    (temp, Folder::open(&path).unwrap())
}

#[test]
fn a_move_records_only_its_own_tree_and_leaves_concurrent_edits_separate() {
    let (temp, folder) = sample();
    fs::create_dir(folder.path.join("a")).unwrap();
    fs::write(folder.path.join("a/one"), b"1").unwrap();
    fs::write(folder.path.join("aa"), b"original").unwrap();
    let mut history = History::open(temp.path(), &folder).unwrap();
    folder.rename("a", "b").unwrap();
    fs::write(folder.path.join("aa"), b"updated").unwrap();
    fs::write(folder.path.join("bb"), b"new").unwrap();
    let movement = history
        .checkpoint(&folder, "Move", Some(("a".into(), "b".into())))
        .unwrap()
        .unwrap();
    assert_eq!(History::paths(&movement), ["a", "a/one", "b", "b/one"]);
    let unrelated = &history.index.entries[1];
    assert!(unrelated.movement.is_none());
    assert_eq!(History::paths(unrelated), ["aa", "bb"]);
    fs::write(folder.path.join("aa"), b"further edit").unwrap();
    history.validate_undo(&folder, &movement).unwrap();
    folder.rename("b", "a").unwrap();
    history.finish_undo(&folder, &movement).unwrap();
    assert_eq!(fs::read(folder.path.join("aa")).unwrap(), b"further edit");
    assert_eq!(fs::read(folder.path.join("bb")).unwrap(), b"new");
    assert!(history.change(&movement.id).unwrap().undone);
}

#[test]
fn replacement_with_identical_bytes_is_not_the_recorded_addition() {
    let (temp, folder) = sample();
    let mut history = History::open(temp.path(), &folder).unwrap();
    let file = folder.path.join("example");
    fs::write(&file, b"same").unwrap();
    let added = history.checkpoint(&folder, "Add", None).unwrap().unwrap();
    fs::rename(&file, temp.path().join("outside")).unwrap();
    fs::write(&file, b"same").unwrap();
    let error = history.restore(&folder, &added).unwrap_err();
    assert!(error.to_string().contains("同名文件"));
    assert_eq!(fs::read(&file).unwrap(), b"same");
}

#[test]
fn write_conflict_after_preflight_rolls_back_earlier_steps_and_retains_the_later_edit() {
    let (temp, folder) = sample();
    for path in ["a", "b"] {
        fs::write(folder.path.join(path), b"original").unwrap();
    }
    let mut history = History::open(temp.path(), &folder).unwrap();
    for path in ["a", "b", "c"] {
        fs::write(folder.path.join(path), b"modified").unwrap();
    }
    let group = history.checkpoint(&folder, "Edit", None).unwrap().unwrap();
    history.validate_undo(&folder, &group).unwrap();
    let steps = ["a", "c", "b"]
        .into_iter()
        .map(|path| RestoreStep {
            relative: path.into(),
            expected: group.after.get(path).cloned(),
            target: group.before.get(path).cloned(),
            permissions: None,
        })
        .collect();
    fs::write(folder.path.join("b"), b"concurrent write").unwrap();
    let error = history.apply_steps(&folder, steps).unwrap_err();
    assert!(error.to_string().contains("已退回"));
    assert_eq!(fs::read(folder.path.join("a")).unwrap(), b"modified");
    assert_eq!(
        fs::read(folder.path.join("b")).unwrap(),
        b"concurrent write"
    );
    assert_eq!(fs::read(folder.path.join("c")).unwrap(), b"modified");
    assert_eq!(fs::read_dir(&folder.path).unwrap().count(), 3);
}

#[test]
fn project_replacements_respect_a_document_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared.circ");
    fs::write(&path, b"old").unwrap();
    let expected = version(&path).unwrap();
    let writer = FileReplacement::lock(&path).unwrap();
    assert!(replace_checked(&path, expected.as_ref(), Some(b"other")).is_err());
    assert!(replace_checked(&path, expected.as_ref(), None).is_err());
    drop(writer);
    assert_eq!(fs::read(&path).unwrap(), b"old");
    replace_checked(&path, expected.as_ref(), Some(b"new")).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
}

#[test]
fn a_history_without_file_identity_cannot_remove_recreated_content() {
    let (temp, folder) = sample();
    let mut history = History::open(temp.path(), &folder).unwrap();
    let path = folder.path.join("new");
    fs::write(&path, b"identical").unwrap();
    let added = history.checkpoint(&folder, "Add", None).unwrap().unwrap();
    let mut raw = serde_json::to_value(&added).unwrap();
    raw.as_object_mut().unwrap().remove("undone");
    raw["after"]["new"]
        .as_object_mut()
        .unwrap()
        .remove("identity");
    let legacy: Change = serde_json::from_value(raw).unwrap();
    fs::rename(&path, temp.path().join("elsewhere")).unwrap();
    fs::write(&path, b"identical").unwrap();
    let result = history.restore(&folder, &legacy);
    assert_eq!(fs::read(&path).ok().as_deref(), Some(&b"identical"[..]));
    assert!(result.is_err());
}

#[test]
fn a_missing_parent_blocks_removal_until_the_path_can_be_restored() {
    let (temp, folder) = sample();
    let parent = folder.path.join("old");
    let from = parent.join("one");
    let to = folder.path.join("two");
    fs::create_dir(&parent).unwrap();
    fs::write(&from, b"unique").unwrap();
    let mut history = History::open(temp.path(), &folder).unwrap();
    fs::rename(&from, &to).unwrap();
    let group = history.checkpoint(&folder, "Move", None).unwrap().unwrap();
    fs::remove_dir(&parent).unwrap();
    assert!(history.restore(&folder, &group).is_err());
    assert_eq!(fs::read(&to).unwrap(), b"unique");
    fs::create_dir(&parent).unwrap();
    history.restore(&folder, &group).unwrap();
    history.finish_undo(&folder, &group).unwrap();
    assert_eq!(fs::read(&from).unwrap(), b"unique");
    assert!(!to.exists());
    let reopened = History::open(temp.path(), &folder).unwrap();
    assert!(!History::undoable(&reopened.change(&group.id).unwrap()));
}

#[test]
fn old_history_can_still_restore_a_reviewed_content_edit() {
    let (temp, folder) = sample();
    let path = folder.path.join("example");
    fs::write(&path, b"original").unwrap();
    let mut history = History::open(temp.path(), &folder).unwrap();
    fs::write(&path, b"edited").unwrap();
    let edit = history.checkpoint(&folder, "Edit", None).unwrap().unwrap();
    let mut raw = serde_json::to_value(&edit).unwrap();
    raw.as_object_mut().unwrap().remove("undone");
    for side in ["before", "after"] {
        raw[side]["example"]
            .as_object_mut()
            .unwrap()
            .remove("identity");
    }
    let legacy: Change = serde_json::from_value(raw).unwrap();
    history.restore(&folder, &legacy).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"original");
}

#[test]
fn a_replaced_project_directory_cannot_inherit_or_apply_an_open_history() {
    let (temp, folder) = sample();
    let shared = folder.path.join("shared.circ");
    fs::write(&shared, b"approved").unwrap();
    let mut history = History::open(temp.path(), &folder).unwrap();
    fs::write(&shared, b"undone").unwrap();
    let change = history.checkpoint(&folder, "Undo", None).unwrap().unwrap();
    let moved = temp.path().join("original");
    fs::rename(&folder.path, &moved).unwrap();
    fs::create_dir(&folder.path).unwrap();
    fs::write(&shared, b"undone").unwrap();
    let restore = history.restore(&folder, &change);
    assert_eq!(fs::read(&shared).unwrap(), b"undone");
    assert!(restore.is_err());
    assert!(history.snapshot(&folder).is_err());
    assert!(History::open(temp.path(), &folder).is_err());

    // Explicitly opening the new folder gets its own, initially empty log.
    let new = Folder::open(&folder.path).unwrap();
    let new_history = History::open(temp.path(), &new).unwrap();
    assert!(new_history.index.entries.is_empty());
    assert!(new_history.change(&change.id).is_err());
    assert!(history.restore(&new, &change).is_err());
    fs::rename(&folder.path, temp.path().join("other")).unwrap();
    fs::rename(moved, &folder.path).unwrap();
    let old = Folder::open(&folder.path).unwrap();
    let old_history = History::open(temp.path(), &old).unwrap();
    let original = old_history.change(&change.id).unwrap();
    old_history.restore(&old, &original).unwrap();
    assert_eq!(fs::read(&shared).unwrap(), b"approved");
    assert_eq!(
        fs::read(temp.path().join("other/shared.circ")).unwrap(),
        b"undone"
    );
}

#[cfg(unix)]
#[test]
fn a_link_in_place_of_the_project_root_cannot_redirect_an_undo() {
    let (temp, folder) = sample();
    let shared = folder.path.join("shared.circ");
    fs::write(&shared, b"approved").unwrap();
    let mut history = History::open(temp.path(), &folder).unwrap();
    fs::write(&shared, b"undone").unwrap();
    let change = history.checkpoint(&folder, "Undo", None).unwrap().unwrap();
    let copy = temp.path().join("other");
    fs::create_dir(&copy).unwrap();
    fs::write(copy.join("shared.circ"), b"undone").unwrap();
    fs::rename(&folder.path, temp.path().join("moved")).unwrap();
    std::os::unix::fs::symlink(&copy, &folder.path).unwrap();
    let restore = history.restore(&folder, &change);
    assert_eq!(fs::read(copy.join("shared.circ")).unwrap(), b"undone");
    assert!(restore.is_err());
    assert!(history.snapshot(&folder).is_err());
    assert!(restore_path(&folder, "shared.circ").is_err());
}
