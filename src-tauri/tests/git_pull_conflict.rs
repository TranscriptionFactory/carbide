use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use git2::Repository;
use tempfile::TempDir;

use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::git::service::{
    git_auto_commit_inner, git_cancel_pull_inner, git_create_checkpoint_inner,
    git_diff_working, git_discard_all_inner, git_finish_pull_inner, git_mark_resolved_inner, git_pull,
    git_resolve_conflict_inner, git_restore_file_inner, git_stage_and_commit_inner,
    git_status_inner, GitConflictVersion, GitPullKind, GitRemoteResult,
};
use crate::features::search::db as search_db;

struct Diverged {
    dir: TempDir,
    root: String,
}

impl Diverged {
    fn path(&self, name: &str) -> PathBuf {
        Path::new(&self.root).join(name)
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.path(name)).unwrap()
    }

    fn head(&self) -> String {
        run_git(Path::new(&self.root), &["rev-parse", "HEAD"])
    }

    fn pull(&self, strategy: &str) -> GitRemoteResult {
        tauri::async_runtime::block_on(git_pull(self.root.clone(), Some(strategy.to_string())))
    }

    fn board(&self) -> WatchedBoard {
        WatchedBoard::load(self.dir.path().join("watched-board.json"))
    }

    fn conflicted(&self) -> Vec<String> {
        git_status_inner(self.root.clone())
            .unwrap()
            .files
            .into_iter()
            .filter(|file| file.status == "conflicted")
            .map(|file| file.path)
            .collect()
    }
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("git").current_dir(cwd).args(args).output().unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

fn configure(root: &Path) {
    let mut config = Repository::open(root).unwrap().config().unwrap();
    config.set_str("user.name", "Test").unwrap();
    config.set_str("user.email", "test@example.com").unwrap();
    config.set_bool("commit.gpgsign", false).unwrap();
    config.set_bool("rebase.autoStash", false).unwrap();
}

fn commit_files(root: &Path, files: &[(&str, Option<&str>)], message: &str) {
    for (name, content) in files {
        match content {
            Some(text) => fs::write(root.join(name), text).unwrap(),
            None => fs::remove_file(root.join(name)).unwrap(),
        }
    }
    run_git(root, &["add", "--all"]);
    run_git(root, &["commit", "--quiet", "-m", message]);
}

// `local` and `remote` each get one commit on top of the same base.
fn diverge(
    base: &[(&str, Option<&str>)],
    local: &[(&str, Option<&str>)],
    remote: &[(&str, Option<&str>)],
) -> Diverged {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let other = dir.path().join("other");
    run_git(dir.path(), &["init", "--quiet", "--bare", "-b", "main", "origin.git"]);
    run_git(dir.path(), &["clone", "--quiet", "origin.git", "vault"]);
    configure(&root);
    commit_files(&root, base, "base");
    run_git(&root, &["push", "--quiet", "origin", "HEAD:main"]);

    run_git(dir.path(), &["clone", "--quiet", "origin.git", "other"]);
    configure(&other);
    commit_files(&other, remote, "remote");
    run_git(&other, &["push", "--quiet", "origin", "HEAD:main"]);

    commit_files(&root, local, "local");
    let root = root.to_string_lossy().to_string();
    Diverged { dir, root }
}

fn diverged_note() -> Diverged {
    diverge(
        &[("note.md", Some("base\n")), ("other.md", Some("other\n"))],
        &[("note.md", Some("local\n"))],
        &[("note.md", Some("remote\n")), ("incoming.md", Some("incoming\n"))],
    )
}

fn conflicted_note() -> Diverged {
    let vault = diverged_note();
    let result = vault.pull("merge");
    assert!(!result.success);
    assert_eq!(vault.conflicted(), ["note.md"]);
    assert!(vault.read("note.md").contains("<<<<<<<"));
    vault
}

fn assert_refused<T: std::fmt::Debug>(outcome: Result<T, String>) {
    let error = outcome.unwrap_err();
    assert!(error.contains("Finish or cancel the pull first"), "unexpected error: {error}");
}

#[test]
fn committing_everything_during_a_conflicted_pull_never_records_the_markers() {
    let vault = conflicted_note();
    let head = vault.head();

    let outcome = git_stage_and_commit_inner(vault.root.clone(), "Update".into(), None);

    assert_eq!(vault.head(), head, "a commit was made: {outcome:?}");
    assert_eq!(vault.conflicted(), ["note.md"]);
    assert_refused(outcome);
}

#[test]
fn autocommit_during_a_conflicted_pull_never_records_the_markers() {
    let vault = conflicted_note();
    let head = vault.head();

    let outcome =
        git_auto_commit_inner(vault.root.clone(), "Update".into(), Some(vec!["note.md".into()]));

    assert_eq!(vault.head(), head, "a commit was made: {outcome:?}");
    assert_refused(outcome);
}

#[test]
fn a_checkpoint_during_a_conflicted_pull_never_records_the_markers() {
    let vault = conflicted_note();
    let head = vault.head();

    let outcome = git_create_checkpoint_inner(vault.root.clone(), "before agent turn");

    assert_eq!(vault.head(), head);
    assert_refused(outcome);
}

#[test]
fn discard_during_a_pull_keeps_the_files_that_the_pull_added() {
    let vault = conflicted_note();

    let outcome = git_discard_all_inner(
        &vault.board(),
        vault.root.clone(),
        Some(vec!["incoming.md".into()]),
    );

    assert!(vault.path("incoming.md").exists(), "discard deleted a pulled note");
    assert_refused(outcome);
}

#[test]
fn restore_during_a_pull_leaves_the_note_unchanged() {
    let vault = conflicted_note();
    fs::remove_file(vault.path("other.md")).unwrap();
    let head = vault.head();

    let outcome = git_restore_file_inner(
        &vault.board(),
        vault.root.clone(),
        "other.md".into(),
        head,
        None,
    );

    assert!(!vault.path("other.md").exists(), "restore wrote before it refused");
    assert_refused(outcome);
}

#[test]
fn a_second_pull_still_names_the_conflicts() {
    let vault = conflicted_note();

    let result = vault.pull("merge");

    let error = result.error.unwrap();
    assert!(error.contains("Finish or cancel the pull first"), "unexpected error: {error}");
}

fn keep(vault: &Diverged, name: &str, version: GitConflictVersion) {
    git_resolve_conflict_inner(&vault.board(), vault.root.clone(), name.into(), version).unwrap();
}

fn pull_in_progress(vault: &Diverged) -> Option<GitPullKind> {
    git_status_inner(vault.root.clone()).unwrap().pull_in_progress
}

fn head_parents(vault: &Diverged) -> usize {
    let repo = Repository::open(&vault.root).unwrap();
    let head = repo.head().unwrap().peel_to_commit().unwrap();
    head.parent_count()
}

#[test]
fn a_conflicted_pull_reports_its_kind_and_each_file() {
    for (strategy, kind) in [("merge", GitPullKind::Merge), ("rebase", GitPullKind::Rebase)] {
        let vault = diverged_note();
        assert_eq!(pull_in_progress(&vault), None);

        let error = vault.pull(strategy).error.unwrap();

        assert!(error.contains("Choose a version for each file"), "{strategy}: {error}");
        assert_eq!(vault.conflicted(), ["note.md"], "{strategy}");
        assert_eq!(pull_in_progress(&vault), Some(kind));
    }
}

#[test]
fn each_version_means_the_same_computer_for_a_merge_and_a_rebase() {
    for strategy in ["merge", "rebase"] {
        for (version, expected) in
            [(GitConflictVersion::Mine, "local\n"), (GitConflictVersion::Theirs, "remote\n")]
        {
            let vault = diverged_note();
            vault.pull(strategy);

            keep(&vault, "note.md", version);
            assert_eq!(vault.read("note.md"), expected, "{strategy} {version:?}");
            assert!(vault.conflicted().is_empty());
            git_finish_pull_inner(vault.root.clone()).unwrap();

            assert_eq!(vault.read("note.md"), expected, "{strategy} {version:?}");
            assert_eq!(vault.read("incoming.md"), "incoming\n");
            assert_eq!(pull_in_progress(&vault), None);
            assert!(!git_status_inner(vault.root.clone()).unwrap().is_dirty);
            assert_eq!(head_parents(&vault), if strategy == "merge" { 2 } else { 1 });
        }
    }
}

#[test]
fn keeping_the_version_that_deleted_the_note_deletes_it() {
    for strategy in ["merge", "rebase"] {
        for (version, exists) in
            [(GitConflictVersion::Mine, false), (GitConflictVersion::Theirs, true)]
        {
            let vault = diverge(
                &[("note.md", Some("base\n")), ("other.md", Some("other\n"))],
                &[("note.md", None)],
                &[("note.md", Some("remote\n"))],
            );
            vault.pull(strategy);
            assert_eq!(vault.conflicted(), ["note.md"]);

            keep(&vault, "note.md", version);
            git_finish_pull_inner(vault.root.clone()).unwrap();

            assert_eq!(vault.path("note.md").exists(), exists, "{strategy} {version:?}");
        }
    }
}

#[test]
fn finish_refuses_while_a_file_has_a_conflict() {
    let vault = conflicted_note();
    let head = vault.head();

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("files with conflicts"), "{error}");
    assert_eq!(vault.head(), head);
}

#[test]
fn mark_resolved_refuses_markers_also_after_the_visual_editor_saved_them() {
    let vault = conflicted_note();
    let quoted = "\\<<<<<<< HEAD\n\nlocal\n";
    let nested = "local\n\n> > > > > > > abc123\n";
    for text in [vault.read("note.md").as_str(), quoted, nested] {
        fs::write(vault.path("note.md"), text).unwrap();
        let error = git_mark_resolved_inner(vault.root.clone(), "note.md".into()).unwrap_err();
        assert!(error.contains("still has conflict markers"), "{error}");
        assert_eq!(vault.conflicted(), ["note.md"]);
    }

    fs::write(vault.path("note.md"), "Title\n=======\n\nlocal and remote\n").unwrap();
    git_mark_resolved_inner(vault.root.clone(), "note.md".into()).unwrap();
    git_finish_pull_inner(vault.root.clone()).unwrap();
    assert_eq!(head_parents(&vault), 2);
    assert!(vault.read("note.md").contains("local and remote"));
}

#[test]
fn cancel_restores_the_commit_and_the_files_from_before_the_pull() {
    for strategy in ["merge", "rebase"] {
        let vault = diverged_note();
        let head = vault.head();
        vault.pull(strategy);
        keep(&vault, "note.md", GitConflictVersion::Theirs);

        git_cancel_pull_inner(vault.root.clone()).unwrap();

        assert_eq!(vault.head(), head, "{strategy}");
        assert_eq!(vault.read("note.md"), "local\n");
        assert!(!vault.path("incoming.md").exists());
        assert_eq!(pull_in_progress(&vault), None);
        assert_eq!(run_git(Path::new(&vault.root), &["branch", "--show-current"]), "main");
    }
}

#[test]
fn cancel_refuses_instead_of_losing_an_edit_made_during_the_pull() {
    for strategy in ["merge", "rebase"] {
        let vault = diverged_note();
        vault.pull(strategy);
        fs::write(vault.path("incoming.md"), "edited\n").unwrap();

        git_cancel_pull_inner(vault.root.clone()).unwrap_err();

        assert_eq!(vault.read("incoming.md"), "edited\n", "{strategy}");
        assert!(pull_in_progress(&vault).is_some());
    }
}

#[test]
fn an_edit_from_before_a_merge_survives_cancel_and_stays_out_of_the_merge() {
    for finish in [true, false] {
        let vault = diverged_note();
        fs::write(vault.path("other.md"), "draft\n").unwrap();
        vault.pull("merge");
        keep(&vault, "note.md", GitConflictVersion::Mine);

        if finish {
            git_finish_pull_inner(vault.root.clone()).unwrap();
        } else {
            git_cancel_pull_inner(vault.root.clone()).unwrap();
        }

        assert_eq!(vault.read("other.md"), "draft\n");
        assert_eq!(run_git(Path::new(&vault.root), &["show", "HEAD:other.md"]), "other");
    }
}

#[test]
fn finish_of_a_rebase_keeps_an_edit_made_during_the_pull() {
    let vault = diverged_note();
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("other.md"), "edited\n").unwrap();

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(pull_in_progress(&vault), None);
}

#[test]
fn finish_of_a_rebase_reports_the_conflict_of_the_next_commit() {
    let vault = diverged_note();
    commit_files(Path::new(&vault.root), &[("note.md", Some("local again\n"))], "local again");
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Theirs);

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("Choose a version for each file"), "{error}");
    assert_eq!(vault.conflicted(), ["note.md"]);
    keep(&vault, "note.md", GitConflictVersion::Mine);
    git_finish_pull_inner(vault.root.clone()).unwrap();
    assert_eq!(vault.read("note.md"), "local again\n");
}

#[test]
fn a_conflict_that_no_pull_made_offers_no_version_and_blocks_a_commit() {
    let vault = diverged_note();
    let root = Path::new(&vault.root);
    run_git(root, &["fetch", "--quiet"]);
    Command::new("git")
        .current_dir(root)
        .args(["cherry-pick", "origin/main"])
        .output()
        .unwrap();
    assert_eq!(vault.conflicted(), ["note.md"]);
    assert_eq!(pull_in_progress(&vault), None);

    git_resolve_conflict_inner(
        &vault.board(),
        vault.root.clone(),
        "note.md".into(),
        GitConflictVersion::Mine,
    )
    .unwrap_err();
    let error = git_stage_and_commit_inner(vault.root.clone(), "Update".into(), None).unwrap_err();
    assert!(error.contains("files with conflicts"), "{error}");
}

#[test]
fn resolving_a_path_outside_the_conflict_changes_nothing() {
    let vault = conflicted_note();
    for name in ["other.md", "../other/note.md"] {
        git_resolve_conflict_inner(
            &vault.board(),
            vault.root.clone(),
            name.into(),
            GitConflictVersion::Theirs,
        )
        .unwrap_err();
    }
    assert_eq!(vault.read("other.md"), "other\n");
}

fn committed(vault: &Diverged, name: &str) -> String {
    run_git(Path::new(&vault.root), &["show", &format!("HEAD:{name}")])
}

fn use_rebase_backend(vault: &Diverged, backend: &str) {
    run_git(Path::new(&vault.root), &["config", "rebase.backend", backend]);
}

fn rebase_with_two_conflicts() -> Diverged {
    let vault = diverged_note();
    commit_files(Path::new(&vault.root), &[("note.md", Some("local again\n"))], "local again");
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Theirs);
    vault
}

fn assert_cancel_keeps(vault: &Diverged, name: &str, text: &str) {
    let error = git_cancel_pull_inner(vault.root.clone()).unwrap_err();
    assert!(error.contains(name), "{error}");
    assert_eq!(vault.read(name), text);
    assert!(pull_in_progress(vault).is_some());
}

#[test]
fn finish_of_a_rebase_leaves_edits_to_other_notes_uncommitted() {
    let vault = diverge(
        &[
            ("note.md", Some("base\n")),
            ("my día.md", Some("other\n")),
            ("gone.md", Some("gone\n")),
        ],
        &[("note.md", Some("local\n"))],
        &[("note.md", Some("remote\n"))],
    );
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("my día.md"), "edited\n").unwrap();
    fs::remove_file(vault.path("gone.md")).unwrap();

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(pull_in_progress(&vault), None);
    assert_eq!(vault.read("my día.md"), "edited\n");
    assert!(!vault.path("gone.md").exists());
    assert_eq!(committed(&vault, "my día.md"), "other");
    assert_eq!(committed(&vault, "gone.md"), "gone");
    let mut changed: Vec<_> = git_status_inner(vault.root.clone())
        .unwrap()
        .files
        .into_iter()
        .map(|file| (file.path, file.status))
        .collect();
    changed.sort();
    assert_eq!(
        changed,
        [("gone.md".into(), "deleted".into()), ("my día.md".into(), "modified".into())]
    );
}

#[test]
fn cancel_after_a_finish_that_met_the_next_conflict_keeps_the_edit() {
    let vault = rebase_with_two_conflicts();
    fs::write(vault.path("other.md"), "edited\n").unwrap();

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("Choose a version for each file"), "{error}");
    assert_eq!(committed(&vault, "other.md"), "other");
    assert_cancel_keeps(&vault, "other.md", "edited\n");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    git_finish_pull_inner(vault.root.clone()).unwrap();
    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(committed(&vault, "other.md"), "other");
}

#[cfg(unix)]
#[test]
fn cancel_after_a_finish_that_a_hook_stopped_keeps_the_edit() {
    use crate::tests::executable_script::write_executable_script;
    let vault = diverged_note();
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    run_git(Path::new(&vault.root), &["config", "core.hooksPath", ".git/hooks"]);
    let hook = vault.path(".git/hooks/prepare-commit-msg");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    write_executable_script(&hook, "#!/bin/sh\necho refused by hook >&2\nexit 1\n");

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("refused by hook"), "{error}");
    assert_cancel_keeps(&vault, "other.md", "edited\n");
}

#[test]
fn finish_of_a_rebase_stops_when_a_later_commit_changes_an_edited_note() {
    for backend in ["merge", "apply"] {
        let vault = diverged_note();
        use_rebase_backend(&vault, backend);
        commit_files(Path::new(&vault.root), &[("other.md", Some("later\n"))], "later");
        vault.pull("rebase");
        keep(&vault, "note.md", GitConflictVersion::Mine);
        let head = vault.head();
        fs::write(vault.path("other.md"), "edited\n").unwrap();

        let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

        assert!(error.contains("other.md") && error.contains("new note"), "{backend}: {error}");
        assert_eq!(vault.head(), head);
        assert_cancel_keeps(&vault, "other.md", "edited\n");
        fs::write(vault.path("other.md"), "other\n").unwrap();
        git_finish_pull_inner(vault.root.clone()).unwrap();
        assert_eq!(vault.read("other.md"), "later\n");
    }
}

#[test]
fn finish_of_a_rebase_ignores_the_commits_that_are_already_replayed() {
    for backend in ["merge", "apply"] {
        let vault = diverge(
            &[("note.md", Some("base\n")), ("other.md", Some("other\n"))],
            &[("other.md", Some("earlier\n"))],
            &[("note.md", Some("remote\n"))],
        );
        use_rebase_backend(&vault, backend);
        commit_files(Path::new(&vault.root), &[("note.md", Some("local\n"))], "conflict");
        vault.pull("rebase");
        assert_eq!(vault.conflicted(), ["note.md"], "{backend}");
        keep(&vault, "note.md", GitConflictVersion::Mine);
        fs::write(vault.path("other.md"), "edited\n").unwrap();

        git_finish_pull_inner(vault.root.clone()).unwrap();

        assert_eq!(vault.read("other.md"), "edited\n", "{backend}");
        assert_eq!(committed(&vault, "other.md"), "earlier");
    }
}

#[test]
fn an_edit_to_a_resolved_note_becomes_part_of_its_resolution() {
    let vault = diverged_note();
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("note.md"), "local and remote\n").unwrap();

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(committed(&vault, "note.md"), "local and remote");
    assert!(!git_status_inner(vault.root.clone()).unwrap().is_dirty);
}

#[test]
fn cancel_sees_an_edit_that_an_interrupted_finish_left_hidden() {
    let vault = diverged_note();
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    fs::write(vault.path(".git/carbide-held-edits"), "other.md").unwrap();
    run_git(Path::new(&vault.root), &["update-index", "--assume-unchanged", "other.md"]);

    assert_cancel_keeps(&vault, "other.md", "edited\n");
}

#[test]
fn the_next_pull_shows_an_edit_that_an_interrupted_finish_left_hidden() {
    let vault = diverged_note();
    run_git(Path::new(&vault.root), &["config", "merge.autoStash", "false"]);
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    fs::write(vault.path(".git/carbide-held-edits"), "other.md\0removed.md").unwrap();
    run_git(Path::new(&vault.root), &["update-index", "--assume-unchanged", "other.md"]);
    assert_eq!(run_git(Path::new(&vault.root), &["status", "--porcelain"]), "");

    vault.pull("merge");

    assert!(!vault.path(".git/carbide-held-edits").exists());
    let files = git_status_inner(vault.root.clone()).unwrap().files;
    let shown: Vec<_> = files.iter().map(|file| (&file.path, &file.status)).collect();
    assert!(files.iter().any(|file| file.path == "other.md" && file.status == "modified"), "{shown:?}");
    assert_eq!(vault.read("other.md"), "edited\n");
    assert!(!vault.path(".git/carbide-held-edits").exists());
}

#[test]
fn cancel_keeps_a_new_note_at_the_path_of_a_note_that_the_pull_deleted() {
    let vault = diverge(
        &[("note.md", Some("base\n")), ("gone.md", Some("gone\n"))],
        &[("note.md", Some("local\n"))],
        &[("note.md", Some("remote\n")), ("gone.md", None)],
    );
    vault.pull("rebase");
    assert!(!vault.path("gone.md").exists());
    fs::write(vault.path("gone.md"), "written during the pull\n").unwrap();

    assert_cancel_keeps(&vault, "gone.md", "written during the pull\n");
}

#[test]
fn the_marker_message_names_each_marker_line() {
    let vault = conflicted_note();
    let error = git_mark_resolved_inner(vault.root.clone(), "note.md".into()).unwrap_err();
    for marker in ["<<<<<<<", "|||||||", "=======", ">>>>>>>"] {
        assert!(error.contains(marker), "{marker} is not in: {error}");
    }
}

const HELD_EDITS: &str = ".git/carbide-held-edits";

fn mark_held(vault: &Diverged, name: &str) {
    fs::write(vault.path(HELD_EDITS), name).unwrap();
    run_git(Path::new(&vault.root), &["update-index", "--assume-unchanged", name]);
}

// The state after git ended a rebase that Finish no longer watched.
fn held_edit_after_the_rebase() -> Diverged {
    let vault = diverged_note();
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    mark_held(&vault, "other.md");
    run_git(Path::new(&vault.root), &["-c", "core.editor=true", "rebase", "--continue"]);
    assert_eq!(Repository::open(&vault.root).unwrap().state(), git2::RepositoryState::Clean);
    assert_eq!(run_git(Path::new(&vault.root), &["status", "--porcelain"]), "");
    vault
}

fn changes(vault: &Diverged) -> Vec<(String, String)> {
    let files = git_status_inner(vault.root.clone()).unwrap().files;
    files.into_iter().map(|file| (file.path, file.status)).collect()
}

fn restore_other(vault: &Diverged) -> Result<String, String> {
    let head = vault.head();
    git_restore_file_inner(&vault.board(), vault.root.clone(), "other.md".into(), head, None)
}

#[test]
fn status_after_a_stopped_finish_shows_the_held_edit() {
    let vault = held_edit_after_the_rebase();

    assert_eq!(changes(&vault), [("other.md".to_string(), "modified".to_string())]);
    assert!(!vault.path(HELD_EDITS).exists());
}

#[test]
fn commits_after_a_stopped_finish_hold_the_held_edit() {
    type Commit = fn(String) -> bool;
    let commits: [(&str, Commit); 4] = [
        ("autocommit of a path", |root| {
            git_auto_commit_inner(root, "Update".into(), Some(vec!["other.md".into()])).is_ok()
        }),
        ("autocommit of all", |root| git_auto_commit_inner(root, "Update".into(), None).is_ok()),
        ("commit of all", |root| git_stage_and_commit_inner(root, "Update".into(), None).is_ok()),
        ("checkpoint", |root| git_create_checkpoint_inner(root, "before").is_ok()),
    ];
    for (name, commit) in commits {
        let vault = held_edit_after_the_rebase();

        assert!(commit(vault.root.clone()), "{name}");

        assert_eq!(committed(&vault, "other.md"), "edited", "{name}");
        assert_eq!(changes(&vault), [], "{name}");
    }
}

#[test]
fn restore_after_a_stopped_finish_does_not_overwrite_the_held_edit() {
    let vault = held_edit_after_the_rebase();
    let head = vault.head();

    let error = restore_other(&vault).unwrap_err();

    assert!(error.contains("other.md has uncommitted changes"), "{error}");
    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(vault.head(), head);
}

#[test]
fn discard_all_after_a_stopped_finish_names_the_held_edit() {
    let vault = held_edit_after_the_rebase();

    let discarded = git_discard_all_inner(&vault.board(), vault.root.clone(), None).unwrap();

    assert_eq!(discarded, ["other.md"]);
    assert_eq!(vault.read("other.md"), "other\n");
}

#[test]
fn the_working_diff_after_a_stopped_finish_shows_the_held_edit() {
    let vault = held_edit_after_the_rebase();

    let diff = git_diff_working(&vault.root, Some("other.md"), None).unwrap();

    assert_eq!((diff.additions, diff.deletions), (1, 1));
}

#[test]
fn no_operation_continues_when_the_held_edits_cannot_be_released() {
    let vault = held_edit_after_the_rebase();
    let head = vault.head();
    fs::write(vault.path(".git/index.lock"), "").unwrap();

    let errors = [
        git_status_inner(vault.root.clone()).map(drop).unwrap_err(),
        git_auto_commit_inner(vault.root.clone(), "Update".into(), None).unwrap_err(),
        restore_other(&vault).unwrap_err(),
        git_discard_all_inner(&vault.board(), vault.root.clone(), None).map(drop).unwrap_err(),
        git_diff_working(&vault.root, None, None).map(drop).unwrap_err(),
        vault.pull("rebase").error.unwrap(),
    ];

    for error in errors {
        assert!(error.contains("index.lock"), "{error}");
    }
    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(vault.head(), head);
    fs::remove_file(vault.path(".git/index.lock")).unwrap();
    assert_eq!(changes(&vault), [("other.md".to_string(), "modified".to_string())]);
}

#[test]
fn a_mark_that_git_writes_back_after_a_release_does_not_hide_the_edit() {
    let vault = rebase_with_two_conflicts();
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    git_finish_pull_inner(vault.root.clone()).unwrap_err();
    assert_eq!(pull_in_progress(&vault), Some(GitPullKind::Rebase));

    let root = Path::new(&vault.root);
    run_git(root, &["update-index", "--assume-unchanged", "other.md"]);
    keep(&vault, "note.md", GitConflictVersion::Mine);
    run_git(root, &["-c", "core.editor=true", "rebase", "--continue"]);

    assert_eq!(changes(&vault), [("other.md".to_string(), "modified".to_string())]);
}

#[test]
fn status_during_a_finish_leaves_the_held_edit_marked() {
    let vault = diverged_note();
    vault.pull("rebase");
    fs::write(vault.path("other.md"), "edited\n").unwrap();
    mark_held(&vault, "other.md");

    git_status_inner(vault.root.clone()).unwrap();

    let listed = run_git(Path::new(&vault.root), &["ls-files", "-v", "other.md"]);
    assert_eq!(listed, "h other.md");
    assert!(vault.path(HELD_EDITS).exists());
}

#[test]
fn status_reads_at_the_same_time_all_show_the_held_edit() {
    let vault = held_edit_after_the_rebase();
    let vault = &vault;

    std::thread::scope(|scope| {
        let reads: Vec<_> = (0..8).map(|_| scope.spawn(move || changes(vault))).collect();
        for read in reads {
            let shown = read.join().unwrap();
            assert_eq!(shown, [("other.md".to_string(), "modified".to_string())]);
        }
    });
}

#[test]
fn the_index_sync_finds_an_edit_while_the_held_edits_are_listed() {
    let vault = held_edit_after_the_rebase();
    let conn = search_db::open_search_db_at_path(&vault.dir.path().join("search.db")).unwrap();
    let sync = || {
        let cancel = AtomicBool::new(false);
        let root = Path::new(&vault.root);
        search_db::sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {}).unwrap()
    };
    sync();
    fs::write(vault.path("other.md"), "edited one more time\n").unwrap();

    sync();

    let body = search_db::get_fts_body(&conn, "other.md").unwrap();
    assert!(body.contains("one more time"), "{body}");
}

fn stage(vault: &Diverged, name: &str, text: &str) {
    fs::write(vault.path(name), text).unwrap();
    run_git(Path::new(&vault.root), &["add", "--", name]);
}

// The local commit changes the note in conflict and three paths that git merges
// without a conflict, so the stopped rebase has staged changes that git made.
fn pull_with_clean_changes(strategy: &str, backend: &str) -> Diverged {
    let vault = diverge(
        &[
            ("note.md", Some("base\n")),
            ("other.md", Some("other\n")),
            ("both.md", Some("1\n2\n3\n4\n5\n6\n7\n")),
            ("removed.md", Some("removed\n")),
        ],
        &[
            ("note.md", Some("local\n")),
            ("both.md", Some("1\n2\n3\n4\n5\n6\nlocal\n")),
            ("removed.md", None),
            ("added.md", Some("added\n")),
        ],
        &[("note.md", Some("remote\n")), ("both.md", Some("remote\n2\n3\n4\n5\n6\n7\n"))],
    );
    run_git(Path::new(&vault.root), &["config", "rebase.backend", backend]);
    vault.pull(strategy);
    assert_eq!(vault.conflicted(), ["note.md"]);
    vault
}

fn rebase_with_clean_changes(backend: &str) -> Diverged {
    pull_with_clean_changes("rebase", backend)
}

fn merge_with_clean_changes(has_merge_tree: bool) -> Diverged {
    let vault = pull_with_clean_changes("merge", "merge");
    let merge_tree = vault.path(".git/AUTO_MERGE");
    assert!(merge_tree.exists());
    if !has_merge_tree {
        fs::remove_file(merge_tree).unwrap();
    }
    vault
}

#[test]
fn cancel_of_a_merge_refuses_when_an_edit_was_staged_in_a_terminal() {
    for has_merge_tree in [true, false] {
        for (name, text) in [
            ("other.md", "edited\n"),
            ("both.md", "edited\n"),
            ("removed.md", "written again\n"),
            ("new.md", "new\n"),
        ] {
            for resolve_first in [true, false] {
                let vault = merge_with_clean_changes(has_merge_tree);
                if resolve_first {
                    keep(&vault, "note.md", GitConflictVersion::Mine);
                }
                stage(&vault, name, text);

                assert_cancel_keeps(&vault, name, text);
            }
        }
    }
}

#[test]
fn cancel_of_a_merge_refuses_when_a_deletion_was_staged_in_a_terminal() {
    let vault = merge_with_clean_changes(true);
    run_git(Path::new(&vault.root), &["rm", "--quiet", "other.md"]);

    let error = git_cancel_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("other.md"), "{error}");
    assert!(!vault.path("other.md").exists());
    assert_eq!(pull_in_progress(&vault), Some(GitPullKind::Merge));
}

#[test]
fn finish_of_a_merge_keeps_the_staged_edit_that_cancel_refused_to_lose() {
    let vault = merge_with_clean_changes(true);
    keep(&vault, "note.md", GitConflictVersion::Mine);
    stage(&vault, "other.md", "edited\n");
    assert_cancel_keeps(&vault, "other.md", "edited\n");

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(committed(&vault, "other.md"), "edited");
    assert_eq!(head_parents(&vault), 2);
}

#[test]
fn cancel_of_a_merge_does_not_take_the_changes_of_git_for_an_edit() {
    for has_merge_tree in [true, false] {
        for resolution in [None, Some("local and remote\n")] {
            let vault = merge_with_clean_changes(has_merge_tree);
            if let Some(text) = resolution {
                stage(&vault, "note.md", text);
                assert!(vault.conflicted().is_empty());
            }

            git_cancel_pull_inner(vault.root.clone()).unwrap();

            assert_eq!(pull_in_progress(&vault), None);
            assert_eq!(vault.read("note.md"), "local\n");
            assert_eq!(vault.read("both.md"), "1\n2\n3\n4\n5\n6\nlocal\n");
            assert_eq!(vault.read("added.md"), "added\n");
            assert!(!vault.path("removed.md").exists());
        }
    }
}

#[cfg(unix)]
#[test]
fn cancel_continues_after_a_hook_stopped_a_merge_that_had_no_conflict() {
    use crate::tests::executable_script::write_executable_script;
    let vault = diverge(
        &[("note.md", Some("base\n"))],
        &[("note.md", Some("local\n"))],
        &[("incoming.md", Some("incoming\n"))],
    );
    run_git(Path::new(&vault.root), &["config", "core.hooksPath", ".git/hooks"]);
    let hook = vault.path(".git/hooks/commit-msg");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    write_executable_script(&hook, "#!/bin/sh\nexit 1\n");
    vault.pull("merge");
    assert_eq!(pull_in_progress(&vault), Some(GitPullKind::Merge));

    git_cancel_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(pull_in_progress(&vault), None);
    assert!(!vault.path("incoming.md").exists());
}

#[test]
fn cancel_of_a_rebase_refuses_when_an_edit_was_staged_in_a_terminal() {
    for backend in ["merge", "apply"] {
        for (name, text) in [
            ("other.md", "edited\n"),
            ("both.md", "edited\n"),
            ("removed.md", "written again\n"),
            ("new.md", "new\n"),
        ] {
            for resolve_first in [true, false] {
                let vault = rebase_with_clean_changes(backend);
                if resolve_first {
                    keep(&vault, "note.md", GitConflictVersion::Mine);
                }
                stage(&vault, name, text);

                assert_cancel_keeps(&vault, name, text);
            }
        }
    }
}

#[test]
fn cancel_of_a_rebase_refuses_when_a_deletion_was_staged_in_a_terminal() {
    let vault = rebase_with_clean_changes("merge");
    run_git(Path::new(&vault.root), &["rm", "--quiet", "other.md"]);

    let error = git_cancel_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("other.md"), "{error}");
    assert!(!vault.path("other.md").exists());
    assert!(pull_in_progress(&vault).is_some());
}

#[test]
fn cancel_of_a_rebase_does_not_take_the_changes_of_git_for_an_edit() {
    for backend in ["merge", "apply"] {
        for resolution in [None, Some("local and remote\n")] {
            let vault = rebase_with_clean_changes(backend);
            if let Some(text) = resolution {
                stage(&vault, "note.md", text);
                assert!(vault.conflicted().is_empty());
            }

            git_cancel_pull_inner(vault.root.clone()).unwrap();

            assert_eq!(pull_in_progress(&vault), None);
            assert_eq!(vault.read("note.md"), "local\n", "{backend}");
            assert_eq!(vault.read("added.md"), "added\n");
            assert!(!vault.path("removed.md").exists());
        }
    }
}

#[test]
fn cancel_continues_after_a_commit_in_a_terminal_during_a_rebase() {
    let vault = rebase_with_clean_changes("merge");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    run_git(Path::new(&vault.root), &["commit", "--quiet", "-m", "resolved"]);

    git_cancel_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(vault.read("both.md"), "1\n2\n3\n4\n5\n6\nlocal\n");
}

#[cfg(unix)]
#[test]
fn cancel_continues_after_a_hook_stopped_a_commit_that_had_no_conflict() {
    use crate::tests::executable_script::write_executable_script;
    for refused in ["added.md", "later.md"] {
        let vault = diverge(
            &[("note.md", Some("base\n"))],
            &[("note.md", Some("local\n")), ("added.md", Some("added\n"))],
            &[("note.md", Some("remote\n"))],
        );
        let root = Path::new(&vault.root);
        commit_files(root, &[("later.md", Some("later\n"))], "later");
        vault.pull("rebase");
        keep(&vault, "note.md", GitConflictVersion::Mine);
        run_git(root, &["config", "core.hooksPath", ".git/hooks"]);
        let hook = vault.path(".git/hooks/prepare-commit-msg");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        let script = format!(
            "#!/bin/sh\nif git diff --cached --name-only HEAD | grep -q {refused}; then echo refused by hook >&2; exit 1; fi\n"
        );
        write_executable_script(&hook, &script);
        let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();
        assert!(error.contains("refused by hook"), "{refused}: {error}");

        git_cancel_pull_inner(vault.root.clone()).unwrap_or_else(|e| panic!("{refused}: {e}"));

        assert_eq!(vault.read("later.md"), "later\n");
        assert_eq!(vault.read("note.md"), "local\n");
    }
}

#[test]
fn cancel_after_a_finish_that_met_the_next_conflict_keeps_a_staged_edit() {
    for (name, text) in [("other.md", "edited\n"), ("new.md", "new\n")] {
        let vault = rebase_with_two_conflicts();
        stage(&vault, name, text);

        let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

        assert!(error.contains("Choose a version for each file"), "{error}");
        let _ = git_cancel_pull_inner(vault.root.clone());
        assert_eq!(vault.read(name), text);
    }
}

fn staged_changes(vault: &Diverged) -> String {
    run_git(Path::new(&vault.root), &["diff", "--cached", "--name-status", "HEAD"])
}

#[test]
fn finish_of_a_rebase_commits_the_resolution_and_leaves_staged_edits_uncommitted() {
    let vault = rebase_with_clean_changes("merge");
    stage(&vault, "note.md", "local and remote\n");
    stage(&vault, "other.md", "edited\n");
    stage(&vault, "both.md", "edited too\n");
    stage(&vault, "new.md", "new\n");

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(pull_in_progress(&vault), None);
    assert_eq!(committed(&vault, "note.md"), "local and remote");
    assert_eq!(committed(&vault, "added.md"), "added");
    assert_eq!(committed(&vault, "other.md"), "other");
    assert_eq!(committed(&vault, "both.md"), "remote\n2\n3\n4\n5\n6\nlocal");
    assert_eq!(vault.read("other.md"), "edited\n");
    assert_eq!(vault.read("both.md"), "edited too\n");
    assert_eq!(vault.read("new.md"), "new\n");
    assert_eq!(staged_changes(&vault), "");
    let mut changed: Vec<_> = changes(&vault).into_iter().map(|(path, _)| path).collect();
    changed.sort();
    assert_eq!(changed, ["both.md", "new.md", "other.md"]);
}

#[test]
fn finish_of_a_rebase_leaves_a_staged_deletion_uncommitted() {
    let vault = rebase_with_clean_changes("merge");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    run_git(Path::new(&vault.root), &["rm", "--quiet", "other.md"]);

    git_finish_pull_inner(vault.root.clone()).unwrap();

    assert_eq!(committed(&vault, "other.md"), "other");
    assert_eq!(changes(&vault), [("other.md".to_string(), "deleted".to_string())]);
}

#[test]
fn finish_of_a_rebase_changes_nothing_when_a_staged_edit_cannot_be_unstaged() {
    let vault = rebase_with_clean_changes("merge");
    stage(&vault, "note.md", "local and remote\n");
    stage(&vault, "other.md", "edited\n");
    let head = vault.head();
    let staged = staged_changes(&vault);
    fs::write(vault.path(".git/index.lock"), "").unwrap();

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    fs::remove_file(vault.path(".git/index.lock")).unwrap();
    assert!(error.contains("git restore failed"), "{error}");
    assert_eq!(vault.head(), head);
    assert_eq!(staged_changes(&vault), staged);
    assert!(!vault.path(HELD_EDITS).exists());
    assert_cancel_keeps(&vault, "other.md", "edited\n");
}

#[test]
fn finish_of_a_rebase_stops_when_a_later_commit_changes_a_note_with_a_staged_edit() {
    let vault = diverged_note();
    commit_files(Path::new(&vault.root), &[("other.md", Some("later\n"))], "later");
    vault.pull("rebase");
    keep(&vault, "note.md", GitConflictVersion::Mine);
    stage(&vault, "other.md", "edited\n");
    let staged = staged_changes(&vault);

    let error = git_finish_pull_inner(vault.root.clone()).unwrap_err();

    assert!(error.contains("other.md"), "{error}");
    assert!(error.contains("Copy your changes to a new note, undo them in the original"), "{error}");
    assert_eq!(staged_changes(&vault), staged);
    assert_cancel_keeps(&vault, "other.md", "edited\n");
}
