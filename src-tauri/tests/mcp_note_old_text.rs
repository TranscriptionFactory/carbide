use std::path::{Path, PathBuf};

use tempfile::TempDir;

use crate::features::mcp::shared_ops::{
    CreateNoteArgs, NoteChanges, NoteEdit, OpError,
};
use crate::features::mcp::tools::notes;
use crate::features::notes::trash::{restore_from_trash, TRASH_GRACE_MS};

const NOTE: &str = "docs/note.md";
const OLD: &str = "old text of the user\n";

struct Vault {
    dir: TempDir,
    trash_root: PathBuf,
}

impl Vault {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("docs")).unwrap();
        std::fs::write(dir.path().join(NOTE), OLD).unwrap();
        let trash_root = dir.path().join(".carbide/trash");
        Vault { dir, trash_root }
    }

    fn root(&self) -> &Path {
        self.dir.path()
    }

    fn changes(&self) -> NoteChanges<impl Fn(&str)> {
        NoteChanges {
            root: self.root().to_path_buf(),
            trash_root: self.trash_root.clone(),
            index: |_: &str| {},
        }
    }

    fn text(&self) -> String {
        std::fs::read_to_string(self.root().join(NOTE)).unwrap()
    }

    fn trash_ids(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(&self.trash_root) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect()
    }
}

fn removes_old_text(vault: &Vault, index: usize) -> Result<i64, OpError> {
    let changes = vault.changes();
    match index {
        0 => changes.replace(NOTE, "new\n", None),
        1 => changes.replace_checked(NOTE, "new\n", |_| Ok(())),
        2 => changes
            .create_or_overwrite(
                &CreateNoteArgs {
                    path: NOTE.into(),
                    content: "new\n".into(),
                    overwrite: true,
                    ..Default::default()
                },
                || panic!("the note exists"),
            )
            .map(|_| 0),
        _ => changes
            .edit(&NoteEdit {
                path: NOTE,
                old_string: OLD,
                new_string: "new\n",
                replace_all: false,
                expected_mtime: None,
            })
            .map(|edit| edit.mtime_ms),
    }
}

const REPLACEMENTS: std::ops::Range<usize> = 0..4;

#[test]
fn the_text_that_a_tool_replaces_can_be_restored_next_to_the_new_text() {
    for change in REPLACEMENTS {
        let vault = Vault::new();

        removes_old_text(&vault, change).unwrap();

        assert_eq!(vault.text(), "new\n", "change {change}");
        let ids = vault.trash_ids();
        assert_eq!(ids.len(), 1, "change {change}");
        let restored = restore_from_trash(&vault.trash_root, vault.root(), &ids[0]).unwrap();
        assert_ne!(restored.path, NOTE, "the restore must not replace the new text");
        assert_eq!(std::fs::read_to_string(vault.root().join(&restored.path)).unwrap(), OLD);
        assert_eq!(vault.text(), "new\n", "change {change}");
    }
}

#[test]
fn a_note_is_not_changed_when_the_old_text_cannot_be_kept() {
    for change in REPLACEMENTS {
        let vault = Vault::new();
        std::fs::create_dir(vault.root().join(".carbide")).unwrap();
        std::fs::write(&vault.trash_root, "a file blocks the trash folder").unwrap();

        let Err(OpError::Internal(message)) = removes_old_text(&vault, change) else {
            panic!("change {change} wrote with no copy");
        };

        assert!(message.contains(NOTE) && message.contains("copy"), "{message}");
        assert_eq!(vault.text(), OLD, "change {change}");
    }
}

#[test]
fn each_of_two_replacements_keeps_its_own_old_text() {
    let vault = Vault::new();
    vault.changes().replace(NOTE, "second\n", None).unwrap();
    vault.changes().replace(NOTE, "third\n", None).unwrap();

    let mut kept: Vec<String> = vault
        .trash_ids()
        .iter()
        .map(|id| std::fs::read_to_string(vault.trash_root.join(id).join("payload")).unwrap())
        .collect();
    kept.sort();
    assert_eq!(kept, [OLD, "second\n"]);
}

#[test]
fn a_change_that_removes_no_text_or_is_refused_keeps_no_copy() {
    let vault = Vault::new();
    let changes = vault.changes();

    changes.replace(NOTE, OLD, None).unwrap();
    changes.append(NOTE, "more\n", None).unwrap();
    changes.prepend(NOTE, "first\n", None).unwrap();
    changes.ensure_frontmatter(NOTE).unwrap();
    assert!(changes.replace(NOTE, "new\n", Some(1)).is_err());
    assert!(changes.replace_checked(NOTE, "new\n", |_| Err(OpError::Conflict("no".into()))).is_err());

    assert!(vault.trash_ids().is_empty());
}

#[test]
fn a_replacement_keeps_the_bytes_of_a_note_that_is_not_utf8() {
    let vault = Vault::new();
    std::fs::write(vault.root().join(NOTE), b"caf\xe9\n").unwrap();

    vault.changes().replace(NOTE, "new\n", None).unwrap();

    let id = &vault.trash_ids()[0];
    assert_eq!(std::fs::read(vault.trash_root.join(id).join("payload")).unwrap(), b"caf\xe9\n");
}

#[test]
fn the_tool_texts_say_where_the_old_text_goes_and_for_how_long() {
    let days = format!("{} days", TRASH_GRACE_MS / (24 * 60 * 60 * 1000));
    let defs = notes::tool_definitions();
    for name in ["delete_note", "update_note", "create_note", "edit_note"] {
        let text = &defs.iter().find(|def| def.name == name).unwrap().description;
        assert!(text.contains("trash") && text.contains(&days), "{name}: {text}");
        assert!(!text.contains("Permanently"), "{name}: {text}");
    }
}
