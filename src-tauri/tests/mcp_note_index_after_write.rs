use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::mpsc::channel;
use std::time::Duration;

use crate::features::mcp::shared_ops::{CreateNoteArgs, NoteChanges, NoteEdit, OpError};
use crate::features::notes::service::build_note_meta;
use crate::shared::note_lock::lock_note;

const NOTE: &str = "note.md";

fn lock_is_free(path: PathBuf) -> bool {
    let (taken, on_taken) = channel();
    std::thread::spawn(move || {
        let _lock = lock_note(&path);
        let _ = taken.send(());
    });
    on_taken.recv_timeout(Duration::from_secs(5)).is_ok()
}

#[test]
fn each_change_is_indexed_when_the_file_is_written_and_the_lock_is_free() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let path = root.join(NOTE);
    let seen = RefCell::new(Vec::new());
    let vault = NoteChanges {
        root: root.to_path_buf(),
        trash_root: root.join(".carbide/trash"),
        index: |changed: &str| {
            assert_eq!(changed, NOTE);
            assert!(lock_is_free(root.join(changed)), "the index waits for the writer thread");
            seen.borrow_mut().push(std::fs::read_to_string(root.join(changed)).ok());
        },
    };
    let last = || seen.borrow().last().cloned().flatten().unwrap_or_default();
    let args = |content: &str| CreateNoteArgs {
        path: NOTE.into(),
        content: content.into(),
        overwrite: true,
        ..Default::default()
    };

    vault
        .create_or_overwrite(&args(""), || {
            std::fs::write(&path, "created\n").unwrap();
            build_note_meta(root, NOTE, None).map_err(OpError::Internal)
        })
        .unwrap();
    assert_eq!(last(), "created\n");
    vault.create_or_overwrite(&args("over\n"), || panic!("the note exists")).unwrap();
    assert_eq!(last(), "over\n");
    vault.replace(NOTE, "text\n", None).unwrap();
    assert_eq!(last(), "text\n");
    vault.replace_checked(NOTE, "checked\n", |_| Ok(())).unwrap();
    assert_eq!(last(), "checked\n");
    vault.append(NOTE, "end\n", None).unwrap();
    assert_eq!(last(), "checked\nend\n");
    vault.prepend(NOTE, "start\n", None).unwrap();
    assert_eq!(last(), "start\nchecked\nend\n");
    let edit = NoteEdit {
        path: NOTE,
        old_string: "checked",
        new_string: "edited",
        replace_all: false,
        expected_mtime: None,
    };
    vault.edit(&edit).unwrap();
    assert_eq!(last(), "start\nedited\nend\n");
    vault.ensure_frontmatter(NOTE).unwrap();
    assert!(last().starts_with("---\n"), "{}", last());
    vault
        .change(NOTE, None, |abs| std::fs::remove_file(abs).map_err(|e| OpError::Internal(e.to_string())))
        .unwrap();
    assert_eq!(*seen.borrow().last().unwrap(), None);
    assert_eq!(seen.borrow().len(), 9);
}

#[test]
fn a_refused_change_is_not_indexed() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(NOTE), "text\n").unwrap();
    let vault = NoteChanges {
        root: dir.path().to_path_buf(),
        trash_root: dir.path().join(".carbide/trash"),
        index: |changed: &str| panic!("{changed} was indexed"),
    };

    assert!(vault.replace(NOTE, "new\n", Some(1)).is_err());
    assert!(vault.replace("missing.md", "new\n", None).is_err());
    assert!(vault.append(".git/config", "x", None).is_err());
}
