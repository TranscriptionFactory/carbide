use std::fs;
use std::path::Path;

use crate::features::git::service::{
    git_diff_inner, git_diff_working, git_init_repo_inner, git_stage_and_commit_inner, GitDiff,
};

fn head(root: &str) -> String {
    let repo = git2::Repository::open(root).unwrap();
    let head = repo.revparse_single("HEAD").unwrap().id();
    head.to_string()
}

fn write(root: &Path, files: &[(&str, &[u8])]) {
    for (name, content) in files {
        fs::write(root.join(name), content).unwrap();
    }
}

// The working tree diff and the commit diff of the same change.
fn diffs(before: &[(&str, &[u8])], change: impl Fn(&Path)) -> [GitDiff; 2] {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().to_string();
    write(dir.path(), before);
    git_init_repo_inner(root.clone()).unwrap();
    let base = head(&root);
    change(dir.path());
    let working = git_diff_working(&root, None, Some(&base)).unwrap();
    git_stage_and_commit_inner(root.clone(), "edit".into(), None).unwrap();
    let committed = git_diff_inner(root.clone(), base, head(&root), None).unwrap();
    [working, committed]
}

fn hunks(diff: &GitDiff) -> Vec<(&str, Vec<&str>)> {
    diff.hunks
        .iter()
        .map(|hunk| {
            let lines = hunk
                .lines
                .iter()
                .filter(|line| line.content != hunk.header)
                .map(|line| line.content.as_str())
                .collect();
            (hunk.file_path.as_str(), lines)
        })
        .collect()
}

#[test]
fn each_hunk_holds_only_the_lines_of_its_own_file() {
    let before: &[(&str, &[u8])] =
        &[("a.md", b"a\n"), ("b.md", b"b\n"), ("c.md", b"c\n"), ("d.md", b"d")];
    for diff in diffs(before, |root| {
        write(root, &[("a.md", b"A\n"), ("c.md", b"C"), ("d.md", b"D"), ("e.md", b"e\n")]);
        fs::remove_file(root.join("b.md")).unwrap();
    }) {
        let marker = "\\ No newline at end of file";
        assert_eq!(
            hunks(&diff),
            [
                ("a.md", vec!["a\n", "A\n"]),
                ("b.md", vec!["b\n"]),
                ("c.md", vec!["c\n", "C", marker]),
                ("d.md", vec!["d", marker, "D", marker]),
                ("e.md", vec!["e\n"]),
            ]
        );
    }
}

#[test]
fn a_file_with_no_text_change_adds_no_line_to_the_hunk_before_it() {
    let before: &[(&str, &[u8])] = &[("a.md", b"a\n"), ("b.bin", &[0, 1, 2]), ("d.md", b"d\n")];
    for diff in diffs(before, |root| {
        write(root, &[("a.md", b"A\n"), ("b.bin", &[0, 9, 9]), ("c.md", b""), ("d.md", b"D\n")]);
    }) {
        assert_eq!(
            hunks(&diff),
            [("a.md", vec!["a\n", "A\n"]), ("b.bin", vec![]), ("d.md", vec!["d\n", "D\n"])]
        );
    }
}

#[test]
fn two_hunks_of_one_file_keep_their_own_lines() {
    let text = |first: &str, last: &str| format!("{first}\n{}{last}\n", "same\n".repeat(20));
    let before = text("one", "two");
    let after = text("ONE", "TWO");
    for diff in diffs(&[("a.md", before.as_bytes()), ("b.md", b"b\n")], |root| {
        write(root, &[("a.md", after.as_bytes()), ("b.md", b"B\n")]);
    }) {
        let same = "same\n";
        assert_eq!(
            hunks(&diff),
            [
                ("a.md", vec!["one\n", "ONE\n", same, same, same]),
                ("a.md", vec![same, same, same, "two\n", "TWO\n"]),
                ("b.md", vec!["b\n", "B\n"]),
            ]
        );
    }
}
