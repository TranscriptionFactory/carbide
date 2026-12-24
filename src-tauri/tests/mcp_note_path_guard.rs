use std::fs;

use crate::features::mcp::shared_ops::{
    ensure_move_paths, ensure_note_path, ensure_visible_path, note_meta_in, resolve_note_abs, OpError,
};
use crate::features::notes::service::safe_vault_abs;

fn refusal<T: std::fmt::Debug>(result: Result<T, OpError>) -> String {
    match result {
        Err(OpError::BadRequest(message)) => message,
        other => panic!("expected a BadRequest refusal, got {other:?}"),
    }
}

#[test]
fn note_path_refuses_a_dot_segment_in_each_position() {
    for (path, segment) in [
        (".git/config", ".git"),
        (".git/notes.md", ".git"),
        (".carbide/plugins/evil/main.md", ".carbide"),
        ("a/.hidden/b.md", ".hidden"),
        ("a/.b.md", ".b.md"),
        (".env", ".env"),
    ] {
        let message = refusal(ensure_note_path(path));
        assert!(message.contains(&format!("\"{path}\"")), "{message}");
        assert!(message.contains(&format!("\"{segment}\"")), "{message}");
    }
}

#[test]
fn note_path_refuses_a_file_that_is_not_a_note() {
    for path in [
        "config.json",
        "a/script.sh",
        "board.canvas",
        "paper.pdf",
        "a/no_extension",
        "a/note.md.txt",
        "",
    ] {
        let message = refusal(ensure_note_path(path));
        assert!(message.contains(&format!("\"{path}\"")), "{message}");
        assert!(message.contains(".md"), "{message}");
    }
}

#[test]
fn note_path_accepts_notes() {
    for path in [
        "a.md",
        "Projects/2026/plan.md",
        "v1.2 notes.md",
        "a.b/c.md",
        "README.MD",
        "@linked/zotero/paper.md",
    ] {
        assert!(ensure_note_path(path).is_ok(), "{path}");
    }
}

#[test]
fn visible_path_accepts_folders_and_refuses_hidden_ones() {
    for path in ["", "Projects", "Projects/2026"] {
        assert!(ensure_visible_path(path).is_ok(), "{path}");
    }
    for path in [".git", "Projects/.obsidian", ".carbide/plugins"] {
        let message = refusal(ensure_visible_path(path));
        assert!(message.contains(&format!("\"{path}\"")), "{message}");
    }
}

#[test]
fn vault_below_a_hidden_directory_keeps_its_notes_reachable() {
    let temp = tempfile::tempdir().expect("tempdir");
    let vault = temp.path().join(".hidden/vault");
    fs::create_dir_all(&vault).expect("vault");
    fs::write(vault.join("a.md"), "body").expect("note");

    assert!(ensure_note_path("a.md").is_ok());
    let abs = safe_vault_abs(&vault, "a.md").expect("resolve");
    assert_eq!(fs::read_to_string(abs).expect("read"), "body");
}

#[cfg(unix)]
#[test]
fn note_in_a_linked_folder_is_accepted_and_resolves_to_its_source() {
    let temp = tempfile::tempdir().expect("tempdir");
    let vault = temp.path().join("vault");
    let source = temp.path().join("source");
    fs::create_dir_all(&vault).expect("vault");
    fs::create_dir_all(source.join("sub")).expect("source");
    fs::write(source.join("sub/linked.md"), "linked body").expect("note");
    std::os::unix::fs::symlink(&source, vault.join("Linked")).expect("symlink");

    let path = "Linked/sub/linked.md";
    assert!(ensure_note_path(path).is_ok());
    let abs = safe_vault_abs(&vault, path).expect("resolve");
    assert_eq!(fs::read_to_string(abs).expect("read"), "linked body");
}

#[test]
fn app_path_check_still_resolves_hidden_and_non_note_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().canonicalize().expect("canonical root");

    for path in [".git/config", ".claude/settings.json", "a/data.csv"] {
        assert_eq!(safe_vault_abs(&root, path).expect("resolve"), root.join(path));
    }
}

#[test]
fn reads_and_writes_resolve_only_notes_in_the_vault() {
    let temp = tempfile::tempdir().expect("tempdir");
    let vault = temp.path().join("vault");
    fs::create_dir_all(&vault).expect("vault");
    let outside = temp.path().join("x.md");

    for path in [
        "notes.txt",
        ".git/config",
        ".claude/x.md",
        "../x.md",
        outside.to_str().expect("utf-8 path"),
    ] {
        refusal(resolve_note_abs(&vault, path));
    }
    assert_eq!(
        resolve_note_abs(&vault, "a/b.md").expect("note"),
        vault.canonicalize().expect("canonical root").join("a/b.md")
    );
}

#[test]
fn metadata_refuses_paths_outside_the_vault() {
    let temp = tempfile::tempdir().expect("tempdir");
    let vault = temp.path().join("vault");
    fs::create_dir_all(&vault).expect("vault");
    let outside = temp.path().join("x.md");
    fs::write(&outside, "secret").expect("outside note");
    fs::write(vault.join("a.md"), "body").expect("note");

    for path in ["../x", "../x.md", outside.to_str().expect("utf-8 path")] {
        refusal(note_meta_in(&vault, path).map(|meta| meta.path));
    }
    assert_eq!(note_meta_in(&vault, "a.md").expect("metadata").path, "a.md");
}

#[test]
fn metadata_refuses_hidden_and_non_note_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    fs::create_dir_all(temp.path().join(".git")).expect("git dir");
    fs::write(temp.path().join(".git/config"), "[core]").expect("config");
    fs::write(temp.path().join("data.csv"), "a,b").expect("csv");

    for path in [".git/config", "data.csv"] {
        refusal(note_meta_in(temp.path(), path).map(|meta| meta.path));
    }
}

#[test]
fn move_refuses_a_file_that_is_not_a_note() {
    let vault = tempfile::tempdir().expect("tempdir");
    let message = refusal(ensure_move_paths(vault.path(), "a/data.csv", "b", false));
    assert!(message.contains("\"a/data.csv\""), "{message}");
}

#[test]
fn move_refuses_hidden_sources_and_targets() {
    let vault = tempfile::tempdir().expect("tempdir");
    for (path, to, is_folder) in [
        (".git", "b", true),
        ("a/.b.md", "b", false),
        ("a.md", ".git/hooks", false),
        ("folder", ".carbide/plugins", true),
    ] {
        refusal(ensure_move_paths(vault.path(), path, to, is_folder));
    }
}

#[test]
fn move_accepts_notes_and_folders() {
    let vault = tempfile::tempdir().expect("tempdir");
    assert!(ensure_move_paths(vault.path(), "a.md", "", false).is_ok());
    assert!(ensure_move_paths(vault.path(), "a.md", "b/c", false).is_ok());
    assert!(ensure_move_paths(vault.path(), "folder", "b", true).is_ok());
}
