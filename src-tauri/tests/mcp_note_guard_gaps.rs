use std::fs;
use std::path::Path;

use git2::{Repository, Signature};

use crate::features::mcp::cli_routes::set_task_status;
use crate::features::mcp::shared_ops::{listable_notes, OpError};
use crate::features::mcp::tools::git::note_version;
use crate::features::notes::service::{build_note_meta, NoteMeta};
use crate::features::tasks::types::TaskStatus;

const TASK: &str = "- [ ] task\n";

fn refusal<T: std::fmt::Debug>(result: Result<T, OpError>) -> String {
    match result {
        Err(OpError::BadRequest(message)) => message,
        other => panic!("expected a BadRequest refusal, got {other:?}"),
    }
}

fn vault_with(files: &[(&str, &str)]) -> tempfile::TempDir {
    let vault = tempfile::tempdir().expect("tempdir");
    for (path, content) in files {
        let abs = vault.path().join(path);
        fs::create_dir_all(abs.parent().expect("parent")).expect("folder");
        fs::write(abs, content).expect("file");
    }
    vault
}

fn commit_all(root: &Path) -> String {
    let repo = Repository::init(root).expect("init");
    let mut index = repo.index().expect("index");
    index
        .add_all(["*"], git2::IndexAddOption::FORCE, None)
        .expect("add");
    let tree = repo
        .find_tree(index.write_tree().expect("write tree"))
        .expect("tree");
    let author = Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &author, &author, "first", &tree, &[])
        .expect("commit")
        .to_string()
}

fn metas(root: &Path, paths: &[&str]) -> Vec<NoteMeta> {
    paths
        .iter()
        .map(|path| build_note_meta(root, path, None).expect("meta"))
        .collect()
}

fn paths(notes: Vec<NoteMeta>) -> Vec<String> {
    notes.into_iter().map(|note| note.path).collect()
}

#[test]
fn task_update_refuses_hidden_and_non_note_files_and_leaves_them_unchanged() {
    for path in [".claude/x.md", "a/.hidden/b.md", "notes.txt"] {
        let vault = vault_with(&[(path, TASK)]);

        let message = refusal(set_task_status(vault.path(), path, 1, TaskStatus::Done, |path| {
            panic!("{path} was indexed")
        }));

        assert!(message.contains(&format!("\"{path}\"")), "{message}");
        assert_eq!(fs::read_to_string(vault.path().join(path)).unwrap(), TASK);
    }
}

#[test]
fn task_update_changes_a_task_in_a_note() {
    let vault = vault_with(&[("a/tasks.md", TASK)]);

    let mut indexed = None;
    set_task_status(vault.path(), "a/tasks.md", 1, TaskStatus::Done, |path| {
        indexed = Some((path.to_string(), fs::read_to_string(vault.path().join(path)).unwrap()));
    })
    .expect("update");

    let content = fs::read_to_string(vault.path().join("a/tasks.md")).unwrap();
    assert_eq!(content.trim_end(), "- [x] task");
    assert_eq!(
        indexed,
        Some(("a/tasks.md".to_string(), content)),
        "the index reads the note after the write"
    );
}

#[test]
fn note_version_refuses_tracked_files_that_are_not_visible_notes() {
    let vault = vault_with(&[
        (".env", "TOKEN=1"),
        (".claude/x.md", "hidden"),
        ("data.csv", "a,b"),
    ]);
    let commit = commit_all(vault.path());
    let root = vault.path().to_str().unwrap();

    for path in [".env", ".claude/x.md", "data.csv"] {
        let message = refusal(note_version(root, path, &commit));
        assert!(message.contains(&format!("\"{path}\"")), "{message}");
    }
}

#[test]
fn note_version_refuses_a_path_that_leaves_the_vault() {
    let vault = vault_with(&[("a.md", "body")]);
    let commit = commit_all(vault.path());

    refusal(note_version(vault.path().to_str().unwrap(), "../a.md", &commit));
}

#[test]
fn note_version_reads_a_note_whose_folder_is_gone_from_disk() {
    let vault = vault_with(&[("old/a.md", "body")]);
    let commit = commit_all(vault.path());
    fs::rename(vault.path().join("old"), vault.path().join("new")).expect("move");

    let content = note_version(vault.path().to_str().unwrap(), "old/a.md", &commit);

    assert_eq!(content.expect("version"), "body");
}

#[test]
fn list_leaves_out_notes_that_the_note_tools_refuse() {
    let files = [".claude/x.md", "a/.hidden/b.md", "a/.c.md", "a/d.md", "e.md"];
    let vault = vault_with(&files.map(|path| (path, "body")));

    let all = listable_notes(metas(vault.path(), &files), None).expect("list");
    let in_folder = listable_notes(metas(vault.path(), &files), Some("a")).expect("list");

    assert_eq!(paths(all), ["a/d.md", "e.md"]);
    assert_eq!(paths(in_folder), ["a/d.md"]);
}

#[test]
fn list_refuses_a_hidden_folder() {
    for folder in [".claude", "a/.hidden/"] {
        let message = refusal(listable_notes(Vec::new(), Some(folder)));
        assert!(message.contains(&format!("\"{folder}\"")), "{message}");
    }
}
