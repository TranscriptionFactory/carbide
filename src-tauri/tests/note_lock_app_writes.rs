use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::Duration;

use tempfile::TempDir;

use crate::features::bases::service::write_note_property;
use crate::features::mcp::shared_ops::NoteChanges;
use crate::features::notes::proposal_mutations::{apply_mutations, ProposalMutation};
use crate::features::notes::service::{
    file_meta, move_items_in_vault, save_if_unchanged, MoveConflictPolicy, MoveItem, MoveItemsArgs,
};
use crate::features::tasks::service::{
    add_task_to_file, update_task_due_date_in_file, update_task_state_in_file,
};
use crate::features::tasks::types::TaskStatus;
use crate::shared::io_utils::atomic_write;
use crate::shared::note_lock::{lock_every_note, lock_note};

const TEXT: &str = "- [ ] task\n";
const WAIT: Duration = Duration::from_millis(300);
const LIMIT: Duration = Duration::from_secs(20);

fn vault() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    std::fs::write(&path, TEXT).unwrap();
    (dir, path)
}

fn append(root: &Path, note: &str, line: &str) {
    let changes = NoteChanges {
        root: root.to_path_buf(),
        trash_root: root.join(".carbide/trash"),
        index: |_: &str| {},
    };
    changes.append(note, line, None).unwrap();
}

type AppWrite = fn(&Path, &Path) -> Result<(), String>;

const APP_WRITES: [(&str, AppWrite); 6] = [
    ("editor save", |_, path| {
        save_if_unchanged(path, None, || atomic_write(path, "saved\n")).map(|_| ())
    }),
    ("task state", |_, path| update_task_state_in_file(path, 1, TaskStatus::Done)),
    ("task due date", |_, path| update_task_due_date_in_file(path, 1, Some("2026-12-24"))),
    ("new task", |_, path| add_task_to_file(path, "second")),
    ("property", |root, _| write_note_property(root, "note.md", "color", "blue").map(|_| ())),
    ("proposal", |root, _| {
        let mutation = ProposalMutation {
            path: "note.md".into(),
            before: Some(TEXT.into()),
            after: Some("proposed\n".into()),
        };
        apply_mutations(root, &[mutation])
    }),
];

#[test]
fn each_app_write_waits_until_a_note_tool_is_done() {
    std::thread::scope(|scope| {
        for (name, write) in APP_WRITES {
            scope.spawn(move || {
                let (dir, path) = vault();
                let (done, on_done) = channel();
                let tool = lock_note(&path);
                let (root, note) = (dir.path().to_path_buf(), path.clone());
                std::thread::spawn(move || done.send(write(&root, &note)));

                assert_eq!(on_done.recv_timeout(WAIT), Err(RecvTimeoutError::Timeout), "{name}");
                assert_eq!(std::fs::read_to_string(&path).unwrap(), TEXT, "{name}");
                drop(tool);
                assert_eq!(on_done.recv_timeout(LIMIT), Ok(Ok(())), "{name}");
                assert_ne!(std::fs::read_to_string(&path).unwrap(), TEXT, "{name}");
            });
        }
    });
}

#[test]
fn a_note_tool_waits_between_the_time_check_and_the_write_of_an_editor_save() {
    let (dir, path) = vault();
    let expected = file_meta(&path).unwrap().0;
    let (appended, on_append) = channel();
    let root = dir.path().to_path_buf();

    save_if_unchanged(&path, Some(expected), || {
        std::thread::spawn(move || {
            append(&root, "note.md", "from the tool\n");
            let _ = appended.send(());
        });
        assert_eq!(on_append.recv_timeout(WAIT), Err(RecvTimeoutError::Timeout));
        atomic_write(&path, "saved\n")
    })
    .unwrap();

    on_append.recv_timeout(LIMIT).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "saved\nfrom the tool\n");
}

#[test]
fn an_editor_save_is_refused_when_the_note_changed_or_is_gone() {
    let (_dir, path) = vault();
    let save = |expected| save_if_unchanged(&path, expected, || panic!("the save must not run"));

    assert_eq!(save(Some(1)), Err("conflict:mtime_mismatch".to_string()));
    std::fs::remove_file(&path).unwrap();
    assert_eq!(save(Some(1)), Err("conflict:file_missing".to_string()));
}

fn move_folder(root: &Path, from: &str, target: &str) {
    let _locks = lock_every_note();
    let args = MoveItemsArgs {
        vault_id: "note-lock".into(),
        items: vec![MoveItem { path: from.into(), is_folder: true }],
        target_folder: target.into(),
        on_conflict: MoveConflictPolicy::Fail,
    };
    let results = move_items_in_vault(root, &root.join(".carbide/trash"), &args).unwrap();
    assert!(results[0].success, "{:?}", results[0].error);
}

#[test]
fn folder_moves_and_changes_of_notes_in_the_folder_do_not_stop_each_other() {
    const ROUNDS: usize = 20;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("inner")).unwrap();
    std::fs::create_dir(root.join("other")).unwrap();
    std::fs::write(root.join("inner/note.md"), "").unwrap();
    std::fs::write(root.join("still.md"), "").unwrap();
    let (done, on_done) = channel();

    let (moves, moved) = (root.clone(), done.clone());
    std::thread::spawn(move || {
        for _ in 0..ROUNDS {
            move_folder(&moves, "inner", "other");
            move_folder(&moves, "other/inner", "");
        }
        moved.send(()).unwrap();
    });
    let tools = root.clone();
    std::thread::spawn(move || {
        let changes = NoteChanges {
            root: tools.clone(),
            trash_root: tools.join(".carbide/trash"),
            index: |_: &str| {},
        };
        for _ in 0..ROUNDS {
            // The note is at one of the two paths, so one of these can be "not found".
            let _ = changes.append("inner/note.md", "line\n", None);
            let _ = changes.append("other/inner/note.md", "line\n", None);
            append(&tools, "still.md", "line\n");
        }
        done.send(()).unwrap();
    });

    for _ in 0..2 {
        on_done.recv_timeout(LIMIT).expect("a folder move and a note tool stopped each other");
    }
    assert_eq!(std::fs::read_to_string(root.join("still.md")).unwrap().lines().count(), ROUNDS);
    assert!(!root.join("other/inner").exists(), "a tool made the moved folder again");
}
