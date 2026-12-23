use std::fs;

use crate::features::git::service::{git_diff_inner, git_diff_working, git_init_repo_inner, git_stage_and_commit_inner, GitDiff};

type Line<'a> = (&'a str, &'a str, Option<u32>, Option<u32>);

const MARKER: Line = ("no_newline", "\\ No newline at end of file", None, None);

fn head(root: &str) -> String {
    let repo = git2::Repository::open(root).unwrap();
    let head = repo.revparse_single("HEAD").unwrap().id();
    head.to_string()
}

fn vault_with(before: &str) -> (tempfile::TempDir, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().to_string();
    fs::write(dir.path().join("note.md"), before).unwrap();
    git_init_repo_inner(root.clone()).unwrap();
    let base = head(&root);
    (dir, root, base)
}

fn body(diff: &GitDiff) -> Vec<Line<'_>> {
    diff.hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .filter(|line| line.line_type != "context" || line.old_line.is_some())
        .map(|line| (line.line_type.as_str(), line.content.as_str(), line.old_line, line.new_line))
        .collect()
}

fn assert_diff(before: &str, after: &str, expected: &[Line]) {
    let (dir, root, base) = vault_with(before);
    fs::write(dir.path().join("note.md"), after).unwrap();

    let working = git_diff_working(&root, None, Some(&base)).unwrap();
    assert_eq!(body(&working), expected, "working tree diff");

    git_stage_and_commit_inner(root.clone(), "edit".into(), None).unwrap();
    let committed = git_diff_inner(root.clone(), base, head(&root), None).unwrap();
    assert_eq!(body(&committed), expected, "commit diff");
}

#[test]
fn the_old_side_has_no_final_newline() {
    assert_diff(
        "one\ntwo",
        "one\ntwo\n",
        &[
            ("context", "one\n", Some(1), Some(1)),
            ("deletion", "two", Some(2), None),
            MARKER,
            ("addition", "two\n", None, Some(2)),
        ],
    );
}

#[test]
fn the_new_side_has_no_final_newline() {
    assert_diff(
        "one\r\ntwo\r\n",
        "one\r\ntwo",
        &[
            ("context", "one\r\n", Some(1), Some(1)),
            ("deletion", "two\r\n", Some(2), None),
            ("addition", "two", None, Some(2)),
            MARKER,
        ],
    );
}

#[test]
fn both_sides_have_no_final_newline_and_the_last_line_changed() {
    assert_diff(
        "one\ntwo",
        "one\ntwo\nthree",
        &[
            ("context", "one\n", Some(1), Some(1)),
            ("deletion", "two", Some(2), None),
            MARKER,
            ("addition", "two\n", None, Some(2)),
            ("addition", "three", None, Some(3)),
            MARKER,
        ],
    );
}

#[test]
fn both_sides_have_no_final_newline_and_the_last_line_is_context() {
    assert_diff(
        "one\ntwo",
        "ONE\ntwo",
        &[
            ("deletion", "one\n", Some(1), None),
            ("addition", "ONE\n", None, Some(1)),
            ("context", "two", Some(2), Some(2)),
            MARKER,
        ],
    );
}

#[test]
fn a_line_with_the_text_of_the_marker_stays_a_line() {
    assert_diff(
        "one\n",
        "one\n\\ No newline at end of file\n",
        &[
            ("context", "one\n", Some(1), Some(1)),
            ("addition", "\\ No newline at end of file\n", None, Some(2)),
        ],
    );
}
