use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::Barrier;
use std::time::Duration;

use tempfile::TempDir;

use crate::features::mcp::cli_routes::set_task_status;
use crate::features::mcp::shared_ops::{rewrite_links_at, NoteChanges, NoteEdit, OpError};
use crate::features::search::link_rewrite::LinkMoves;
use crate::features::tasks::types::TaskStatus;
use crate::shared::note_lock::lock_every_note;

const CALLS: usize = 8;

fn note(content: &str) -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    std::fs::write(&path, content).unwrap();
    (dir, path)
}

fn changes(path: &Path) -> (NoteChanges<impl Fn(&str)>, String) {
    let folder = path.parent().unwrap();
    let changes = NoteChanges {
        root: folder.to_path_buf(),
        trash_root: folder.join(".carbide/trash"),
        index: |_: &str| {},
    };
    (changes, path.file_name().unwrap().to_string_lossy().into_owned())
}

fn append_at(path: &Path, content: &str) -> Result<i64, OpError> {
    let (changes, name) = changes(path);
    changes.append(&name, content, None)
}

fn prepend_at(path: &Path, content: &str) -> Result<i64, OpError> {
    let (changes, name) = changes(path);
    changes.prepend(&name, content, None)
}

fn ensure_frontmatter_at(path: &Path) -> Result<(), OpError> {
    let (changes, name) = changes(path);
    changes.ensure_frontmatter(&name)
}

fn edit_at(path: &Path, old_string: &str, new_string: &str) -> Result<usize, OpError> {
    let (changes, name) = changes(path);
    let edit = NoteEdit { path: &name, old_string, new_string, replace_all: false, expected_mtime: None };
    changes.edit(&edit).map(|edit| edit.replacements)
}

fn replace_note_at(
    path: &Path,
    content: &str,
    check: impl FnOnce(&str) -> Result<(), OpError>,
) -> Result<i64, OpError> {
    let (changes, name) = changes(path);
    changes.replace_checked(&name, content, check)
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

fn at_the_same_time(count: usize, call: impl Fn(usize) + Sync) {
    let start = Barrier::new(count);
    std::thread::scope(|scope| {
        for index in 0..count {
            let (start, call) = (&start, &call);
            scope.spawn(move || {
                start.wait();
                call(index);
            });
        }
    });
}

fn assert_each_line_once(content: &str, prefix: &str) {
    for index in 0..CALLS {
        let line = format!("{prefix}-{index}");
        assert_eq!(content.lines().filter(|found| *found == line).count(), 1, "{line} in {content}");
    }
}

#[test]
fn edits_of_one_note_at_the_same_time_all_reach_the_file() {
    let old: String = (0..CALLS).map(|index| format!("old-{index}\n")).collect();
    let (_dir, path) = note(&old);

    at_the_same_time(CALLS, |index| {
        edit_at(&path, &format!("old-{index}"), &format!("new-{index}")).unwrap();
    });

    assert_each_line_once(&read(&path), "new");
}

#[test]
fn the_second_of_two_edits_of_the_same_text_gets_an_error() {
    let (_dir, path) = note("draft\n");
    let (results, received) = channel();

    at_the_same_time(2, |index| {
        let result = edit_at(&path, "draft", &format!("text-{index}"));
        results.send(result.is_ok()).unwrap();
    });

    drop(results);
    assert_eq!(received.iter().filter(|edited| *edited).count(), 1);
}

#[test]
fn different_changes_of_one_note_at_the_same_time_all_reach_the_file() {
    let (_dir, path) = note("old\n[[target]]\n");
    let renamed = HashMap::from([("target.md".to_string(), "moved.md".to_string())]);
    let links = LinkMoves::new([], &renamed);

    at_the_same_time(5, |index| match index {
        0 => {
            append_at(&path, "appended\n").unwrap();
        }
        1 => {
            prepend_at(&path, "prepended\n").unwrap();
        }
        2 => ensure_frontmatter_at(&path).unwrap(),
        3 => assert_eq!(rewrite_links_at(&path, "note.md", "note.md", &links), Ok(true)),
        _ => {
            edit_at(&path, "old", "new").unwrap();
        }
    });

    let content = read(&path);
    for part in ["appended\n", "prepended\n", "title: \"note\"", "[[moved]]", "new\n"] {
        assert_eq!(content.matches(part).count(), 1, "{part} in {content}");
    }
}

#[test]
fn a_task_update_and_the_changes_of_the_note_tools_all_reach_the_file() {
    let (dir, path) = note("- [ ] task\n");

    at_the_same_time(CALLS + 1, |index| {
        if index == CALLS {
            set_task_status(dir.path(), "note.md", 1, TaskStatus::Done, |_| {}).unwrap();
        } else {
            append_at(&path, &format!("line-{index}\n")).unwrap();
        }
    });

    let content = read(&path);
    assert!(content.starts_with("- [x] task\n"), "{content}");
    assert_each_line_once(&content, "line");
}

#[test]
fn a_note_does_not_change_between_the_check_and_the_replacement() {
    let (_dir, path) = note("memory\n");
    let (appended, on_append) = channel();

    std::thread::scope(|scope| {
        replace_note_at(&path, "replaced\n", |_| {
            let path = &path;
            scope.spawn(move || {
                append_at(path, "appended\n").unwrap();
                let _ = appended.send(());
            });
            let waited = on_append.recv_timeout(Duration::from_millis(300));
            assert_eq!(waited, Err(RecvTimeoutError::Timeout), "the append did not wait");
            Ok(())
        })
        .unwrap();
    });

    assert_eq!(read(&path), "replaced\nappended\n");
}

#[test]
fn a_refused_replacement_leaves_the_note() {
    let (_dir, path) = note("other note\n");

    let result = replace_note_at(&path, "memory\n", |_| Err(OpError::Conflict("no".into())));

    assert!(matches!(result, Err(OpError::Conflict(_))));
    assert_eq!(read(&path), "other note\n");
}

#[test]
fn a_rename_waits_for_a_change_and_a_change_waits_for_a_rename() {
    let (_dir, path) = note("old\n");
    let (appended, on_append) = channel();

    std::thread::scope(|scope| {
        let renaming = lock_every_note();
        let path = &path;
        scope.spawn(move || {
            append_at(path, "appended\n").unwrap();
            appended.send(()).unwrap();
        });
        assert!(on_append.recv_timeout(Duration::from_millis(300)).is_err());
        drop(renaming);
        on_append.recv_timeout(Duration::from_secs(10)).unwrap();
    });

    assert_eq!(read(&path), "old\nappended\n");
}

#[cfg(unix)]
#[test]
fn changes_through_a_symbolic_link_and_the_real_path_all_reach_the_file() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("real")).unwrap();
    std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("linked")).unwrap();
    let path = dir.path().join("real/note.md");
    std::fs::write(&path, "").unwrap();
    let vault = NoteChanges {
        root: dir.path().to_path_buf(),
        trash_root: dir.path().join(".carbide/trash"),
        index: |_: &str| {},
    };

    at_the_same_time(CALLS, |index| {
        let target = if index % 2 == 0 { "real/note.md" } else { "linked/note.md" };
        vault.append(target, &format!("line-{index}\n"), None).unwrap();
    });

    assert_each_line_once(&read(&path), "line");
}
