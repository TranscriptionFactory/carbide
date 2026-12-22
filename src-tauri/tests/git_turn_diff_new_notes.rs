use std::fs;

use crate::features::git::service::{git_diff_working, git_init_repo_inner, git_stage_and_commit_inner, GitDiff};

fn vault() -> (tempfile::TempDir, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().to_string();
    fs::write(dir.path().join("note.md"), "start\n").unwrap();
    git_init_repo_inner(root.clone()).unwrap();
    let base = git2::Repository::open(&root)
        .unwrap()
        .revparse_single("HEAD")
        .unwrap()
        .id()
        .to_string();
    (dir, root, base)
}

fn added_lines(diff: &GitDiff, path: &str) -> Vec<String> {
    diff.hunks
        .iter()
        .filter(|hunk| hunk.file_path == path)
        .flat_map(|hunk| &hunk.lines)
        .filter(|line| line.new_line.is_some() && line.old_line.is_none())
        .map(|line| line.content.clone())
        .collect()
}

#[test]
fn a_new_note_is_in_the_diff_against_a_checkpoint() {
    let (dir, root, base) = vault();
    fs::write(dir.path().join("Summary.md"), "one\ntwo\n").unwrap();

    let diff = git_diff_working(&root, None, Some(&base)).unwrap();

    assert_eq!(added_lines(&diff, "Summary.md"), ["one\n", "two\n"]);
}

#[test]
fn a_new_note_in_a_new_folder_is_in_the_diff_by_its_own_path() {
    let (dir, root, base) = vault();
    fs::create_dir_all(dir.path().join("New/Deep")).unwrap();
    fs::write(dir.path().join("New/Deep/Summary.md"), "one\n").unwrap();

    let diff = git_diff_working(&root, None, Some(&base)).unwrap();

    assert_eq!(added_lines(&diff, "New/Deep/Summary.md"), ["one\n"]);
}

#[test]
fn a_new_note_stays_in_the_diff_when_a_commit_absorbs_it() {
    let (dir, root, base) = vault();
    fs::write(dir.path().join("Summary.md"), "one\n").unwrap();
    git_stage_and_commit_inner(root.clone(), "auto".into(), None).unwrap();

    let diff = git_diff_working(&root, None, Some(&base)).unwrap();

    assert_eq!(added_lines(&diff, "Summary.md"), ["one\n"]);
}

#[test]
fn a_diff_with_no_checkpoint_does_not_list_untracked_text() {
    let (dir, root, _base) = vault();
    fs::write(dir.path().join("Summary.md"), "one\n").unwrap();

    let diff = git_diff_working(&root, None, None).unwrap();

    assert!(added_lines(&diff, "Summary.md").is_empty());
}
