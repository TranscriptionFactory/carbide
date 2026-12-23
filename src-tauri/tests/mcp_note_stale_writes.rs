use std::path::{Path, PathBuf};

use serde_json::json;
use tempfile::TempDir;

use crate::features::mcp::shared_ops::{
    ensure_unchanged, read_note_at, CreateNoteArgs, CreateResult, NoteChanges, NoteEdit, OpError,
    WriteNoteArgs,
};
use crate::features::mcp::tools::notes::{self, with_mtime};
use crate::features::mcp::types::{ContentBlock, ToolResult};

const NOTE: &str = "note.md";

fn set_mtime(path: &Path, seconds: i64) {
    filetime::set_file_mtime(path, filetime::FileTime::from_unix_time(seconds, 0)).unwrap();
}

fn vault() -> (TempDir, PathBuf, NoteChanges<impl Fn(&str)>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(NOTE);
    std::fs::write(&path, "agent read this\n").unwrap();
    set_mtime(&path, 1_700_000_000);
    let changes = NoteChanges {
        root: dir.path().to_path_buf(),
        trash_root: dir.path().join(".carbide/trash"),
        index: |_: &str| {},
    };
    (dir, path, changes)
}

fn user_saves(path: &Path) {
    std::fs::write(path, "user saved this\nagent read this\n").unwrap();
    set_mtime(path, 1_700_000_100);
}

fn overwrite<I: Fn(&str)>(vault: &NoteChanges<I>, expected: Option<i64>) -> Result<i64, OpError> {
    let args = CreateNoteArgs {
        path: NOTE.into(),
        content: "agent text\n".into(),
        overwrite: true,
        expected_mtime: expected,
        ..Default::default()
    };
    match vault.create_or_overwrite(&args, || panic!("the note exists"))? {
        CreateResult::Overwritten { mtime_ms, .. } => Ok(mtime_ms),
        CreateResult::Created(_) => panic!("the note exists"),
    }
}

fn edit<I: Fn(&str)>(vault: &NoteChanges<I>, expected: Option<i64>) -> Result<i64, OpError> {
    let edit = NoteEdit {
        path: NOTE,
        old_string: "agent read this",
        new_string: "agent text",
        replace_all: false,
        expected_mtime: expected,
    };
    vault.edit(&edit).map(|edit| edit.mtime_ms)
}

fn each_change<I: Fn(&str)>(
    vault: &NoteChanges<I>,
    index: usize,
    expected: Option<i64>,
) -> Result<i64, OpError> {
    match index {
        0 => vault.replace(NOTE, "agent text\n", expected),
        1 => overwrite(vault, expected),
        2 => edit(vault, expected),
        3 => vault.append(NOTE, "agent text\n", expected),
        _ => vault.prepend(NOTE, "agent text\n", expected),
    }
}

const CHANGES: std::ops::Range<usize> = 0..5;

#[test]
fn a_change_is_refused_when_the_note_changed_after_the_read() {
    for change in CHANGES {
        let (_dir, path, vault) = vault();
        let read = read_note_at(&path).unwrap();
        user_saves(&path);
        let saved = std::fs::read_to_string(&path).unwrap();

        let result = each_change(&vault, change, Some(read.mtime_ms));

        assert_eq!(std::fs::read_to_string(&path).unwrap(), saved, "change {change}");
        let Err(OpError::Conflict(message)) = result else {
            panic!("change {change} was not refused as a conflict: {result:?}");
        };
        for part in [NOTE, "read_note", "Nothing was written", "1700000000000", "1700000100000"] {
            assert!(message.contains(part), "{part} is not in {message}");
        }
    }
}

#[test]
fn a_change_of_the_text_that_was_read_is_written_and_its_time_works_for_the_next_change() {
    for change in CHANGES {
        let (_dir, path, vault) = vault();
        let read = read_note_at(&path).unwrap();

        let written = each_change(&vault, change, Some(read.mtime_ms)).unwrap();

        assert!(std::fs::read_to_string(&path).unwrap().contains("agent text"), "change {change}");
        assert_eq!(written, read_note_at(&path).unwrap().mtime_ms, "change {change}");
        vault.append(NOTE, "next\n", Some(written)).unwrap();
    }
}

#[test]
fn a_change_with_no_expected_time_is_written() {
    for change in CHANGES {
        let (_dir, path, vault) = vault();
        user_saves(&path);

        each_change(&vault, change, None).unwrap();

        assert!(std::fs::read_to_string(&path).unwrap().contains("agent text"), "change {change}");
    }
}

#[test]
fn a_note_that_was_deleted_after_the_read_is_not_created_again() {
    for change in CHANGES {
        let (_dir, path, vault) = vault();
        let read = read_note_at(&path).unwrap();
        std::fs::remove_file(&path).unwrap();

        let result = each_change(&vault, change, Some(read.mtime_ms));

        assert!(matches!(result, Err(OpError::NotFound(_))), "change {change}: {result:?}");
        assert!(!path.exists(), "change {change}");
    }
}

#[test]
fn a_typed_proposal_is_checked_with_the_same_rule() {
    assert!(ensure_unchanged(NOTE, None, 2).is_ok());
    assert!(ensure_unchanged(NOTE, Some(2), 2).is_ok());
    assert!(matches!(ensure_unchanged(NOTE, Some(1), 2), Err(OpError::Conflict(_))));
}

#[test]
fn read_note_gives_the_time_in_a_block_that_is_not_note_text() {
    let result = with_mtime(ToolResult::text("# Note".into()), 1_700_000_000_123);

    let texts: Vec<&str> =
        result.content.iter().map(|ContentBlock::Text { text }| text.as_str()).collect();
    assert_eq!(texts[0], "# Note");
    assert!(texts[1].contains("mtime=1700000000123") && texts[1].contains("expected_mtime"));
    assert_eq!(with_mtime(ToolResult::error("no".into()), 1).content.len(), 1);
}

#[test]
fn each_tool_that_changes_the_text_of_a_note_accepts_an_optional_expected_mtime() {
    let defs = notes::tool_definitions();
    for name in ["create_note", "update_note", "edit_note", "append_note", "prepend_note"] {
        let schema = &defs.iter().find(|def| def.name == name).unwrap().input_schema;
        let expected = schema.properties.get("expected_mtime").unwrap_or_else(|| panic!("{name}"));
        assert_eq!(expected.prop_type, "integer", "{name}");
        assert!(!schema.required.contains(&"expected_mtime".to_string()), "{name}");
    }
    let args: WriteNoteArgs =
        serde_json::from_value(json!({ "vault_id": "v", "path": NOTE, "content": "" })).unwrap();
    assert_eq!(args.expected_mtime, None);
}
