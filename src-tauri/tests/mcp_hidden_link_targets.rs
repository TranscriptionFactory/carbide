#![cfg(unix)]

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use crate::features::mcp::shared_ops::{
    ensure_move_paths, listable_notes, resolve_note_abs, OpError,
};
use crate::features::mcp::tools::git::note_version;
use crate::shared::vault_ignore::VaultIgnoreMatcher;

fn refusal<T: std::fmt::Debug>(result: Result<T, OpError>) -> String {
    match result {
        Err(OpError::BadRequest(message)) => message,
        other => panic!("expected a BadRequest refusal, got {other:?}"),
    }
}

fn write(path: &Path) {
    fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    fs::write(path, "body").expect("file");
}

struct Linked {
    temp: tempfile::TempDir,
}

impl Linked {
    fn new() -> Self {
        let temp = tempfile::tempdir().expect("tempdir");
        for path in [
            "vault/a.md",
            "vault/sub/b.md",
            "vault/.claude/x.md",
            "vault/.claude/deep/y.md",
            "outside/.secret/x.md",
            "outside/open/x.md",
        ] {
            write(&temp.path().join(path));
        }
        let vault = temp.path().join("vault");
        for (target, link) in [
            ("vault/.claude", "to_hidden"),
            ("vault/.claude/deep", "sub/below_hidden"),
            ("vault/.claude/x.md", "file.md"),
            ("outside/.secret", "outside_hidden"),
            ("outside/open", "open"),
            ("outside/open/x.md", "open_file.md"),
            ("vault/.claude/none.md", "broken.md"),
        ] {
            symlink(temp.path().join(target), vault.join(link)).expect("link");
        }
        Self { temp }
    }

    fn vault(&self) -> std::path::PathBuf {
        self.temp.path().join("vault")
    }
}

const HIDDEN: [&str; 6] = [
    "to_hidden/x.md",
    "to_hidden/new.md",
    "to_hidden/new/folder/note.md",
    "sub/below_hidden/y.md",
    "file.md",
    "outside_hidden/x.md",
];

#[test]
fn a_note_behind_a_link_to_a_hidden_folder_is_refused() {
    let linked = Linked::new();
    for path in HIDDEN {
        let message = refusal(resolve_note_abs(&linked.vault(), path));
        assert!(message.contains(&format!("\"{path}\"")), "{message}");
        assert!(message.contains("link") && message.contains("dot"), "{message}");
        let root = linked.vault();
        refusal(note_version(root.to_str().expect("utf-8"), path, "HEAD"));
    }
}

#[test]
fn a_broken_link_is_refused_so_that_no_write_makes_its_target() {
    let linked = Linked::new();
    let message = refusal(resolve_note_abs(&linked.vault(), "broken.md"));
    assert!(message.contains("does not exist"), "{message}");
}

#[test]
fn a_visible_link_and_a_new_note_stay_usable() {
    let linked = Linked::new();
    for path in ["a.md", "sub/b.md", "new.md", "new/folder/c.md", "open/x.md", "open/new.md", "open_file.md"] {
        resolve_note_abs(&linked.vault(), path).unwrap_or_else(|e| panic!("{path}: {e:?}"));
    }
}

#[test]
fn a_vault_and_its_linked_folder_below_one_hidden_folder_stay_usable() {
    let temp = tempfile::tempdir().expect("tempdir");
    write(&temp.path().join(".notes/vault/a.md"));
    write(&temp.path().join(".notes/shared/x.md"));
    let vault = temp.path().join(".notes/vault");
    symlink(temp.path().join(".notes/shared"), vault.join("shared")).expect("link");

    for path in ["a.md", "shared/x.md"] {
        resolve_note_abs(&vault, path).unwrap_or_else(|e| panic!("{path}: {e:?}"));
    }
}

#[test]
fn a_move_from_or_to_a_link_to_a_hidden_folder_is_refused() {
    let linked = Linked::new();
    for (path, to, is_folder) in [
        ("a.md", "to_hidden", false),
        ("to_hidden/x.md", "sub", false),
        ("to_hidden", "sub", true),
        ("sub", "outside_hidden", true),
    ] {
        refusal(ensure_move_paths(&linked.vault(), path, to, is_folder));
    }
    ensure_move_paths(&linked.vault(), "a.md", "open", false).expect("a visible linked folder");
}

#[test]
fn the_list_shows_only_what_the_note_tools_can_read() {
    let linked = Linked::new();
    let ignore = VaultIgnoreMatcher::default();
    let all = listable_notes(&linked.vault(), &ignore, None).expect("list");
    assert_eq!(all, ["a.md", "open/x.md", "open_file.md", "sub/b.md"]);
    refusal(listable_notes(&linked.vault(), &ignore, Some("to_hidden")));
}
