use crate::features::canvas::watched_board::{parse_board, WatchedBoard};
use crate::features::notes::service::safe_vault_abs;
use crate::shared::note_lock::lock_note;
use git2::{
    build::CheckoutBuilder, Delta, DiffFindOptions, DiffFormat, DiffLineType, DiffOptions,
    IndexAddOption, ObjectType, Repository, RepositoryState, Signature, Sort, StatusOptions,
    StatusShow,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

pub(crate) const NOTHING_TO_COMMIT: &str = "nothing to commit";
const CHECKPOINT_PREFIX: &str = "Checkpoint:";
const CHECKPOINT_TAG_SLUG_MAX: usize = 40;

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitFileStatus {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitPullKind {
    Merge,
    Rebase,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitConflictVersion {
    Mine,
    Theirs,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitStatus {
    pub branch: String,
    pub is_dirty: bool,
    pub ahead: usize,
    pub behind: usize,
    pub has_remote: bool,
    pub has_upstream: bool,
    pub remote_url: Option<String>,
    pub pull_in_progress: Option<GitPullKind>,
    pub files: Vec<GitFileStatus>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub timestamp_ms: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitDiffLine {
    #[serde(rename = "type")]
    pub line_type: String,
    pub content: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitDiffHunk {
    pub file_path: String,
    pub header: String,
    pub lines: Vec<GitDiffLine>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitDiff {
    pub additions: usize,
    pub deletions: usize,
    pub hunks: Vec<GitDiffHunk>,
}

fn open_repo(vault_path: &str) -> Result<Repository, String> {
    Repository::open(vault_path).map_err(|e| format!("failed to open repo: {}", e))
}

// The mark of a held edit hides it from every status read, commit and restore.
// While a rebase is in progress the mark belongs to Finish and Cancel.
fn open_repo_with_visible_edits(vault_path: &str) -> Result<Repository, String> {
    let repo = open_repo(vault_path)?;
    if unfinished_pull(&repo) != Some(GitPullKind::Rebase) {
        release_held_edits(&repo, vault_path)?;
    }
    Ok(repo)
}

fn repo_index(repo: &Repository) -> Result<git2::Index, String> {
    repo.index()
        .map_err(|e| format!("failed to get index: {}", e))
}

fn default_signature() -> Result<Signature<'static>, String> {
    Signature::now("Carbide", "carbide@local")
        .map_err(|e| format!("failed to create signature: {}", e))
}

fn write_default_gitignore_if_missing(vault_path: &str) -> Result<(), String> {
    let gitignore_path = Path::new(vault_path).join(".gitignore");
    if gitignore_path.exists() {
        return Ok(());
    }

    crate::shared::io_utils::write_missing_file(
        &gitignore_path,
        "node_modules/\n.DS_Store\n*.tmp\n.env\nThumbs.db\n.carbide/\n",
    )
}

fn working_status_options() -> StatusOptions {
    let mut opts = StatusOptions::new();
    opts.show(StatusShow::IndexAndWorkdir);
    opts.include_untracked(true);
    opts.recurse_untracked_dirs(true);
    opts
}

fn status_string(s: git2::Status) -> &'static str {
    if s.is_conflicted() {
        "conflicted"
    } else if s.is_index_new() {
        "added"
    } else if s.is_wt_new() {
        "untracked"
    } else if s.is_wt_deleted() || s.is_index_deleted() {
        "deleted"
    } else if s.is_wt_modified()
        || s.is_index_modified()
        || s.is_wt_renamed()
        || s.is_index_renamed()
    {
        "modified"
    } else {
        "untracked"
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_has_repo(vault_path: String) -> Result<bool, String> {
    crate::shared::blocking::blocking("git_has_repo", move || git_has_repo_inner(vault_path)).await
}

pub fn git_has_repo_inner(vault_path: String) -> Result<bool, String> {
    log::info!("git_has_repo phase=begin vault_path={}", vault_path);
    Ok(Path::new(&vault_path).join(".git").exists())
}

#[tauri::command]
#[specta::specta]
pub async fn git_init_repo(vault_path: String) -> Result<(), String> {
    crate::shared::blocking::blocking("git_init_repo", move || git_init_repo_inner(vault_path))
        .await
}

pub fn git_init_repo_inner(vault_path: String) -> Result<(), String> {
    // First, so that a refused write leaves no repository without a commit.
    write_default_gitignore_if_missing(&vault_path)?;
    let repo = Repository::init(&vault_path).map_err(|e| format!("failed to init repo: {}", e))?;
    let mut index = repo_index(&repo)?;
    stage_all_files(&repo, &mut index)?;
    let (_, tree) = write_index_tree(&repo, &mut index)?;
    commit_tree(&repo, "Initial commit", &tree, None, None)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn git_status(vault_path: String) -> Result<GitStatus, String> {
    crate::shared::blocking::blocking("git_status", move || git_status_inner(vault_path)).await
}

pub fn git_status_inner(vault_path: String) -> Result<GitStatus, String> {
    log::info!("git_status phase=begin vault_path={}", vault_path);
    let repo = open_repo_with_visible_edits(&vault_path)?;

    let branch = match repo.head() {
        Ok(head) => head.shorthand().unwrap_or("HEAD").to_string(),
        Err(_) => "HEAD".to_string(),
    };

    let mut opts = working_status_options();

    let statuses = repo
        .statuses(Some(&mut opts))
        .map_err(|e| format!("failed to get status: {}", e))?;

    let files: Vec<GitFileStatus> = statuses
        .iter()
        .filter_map(|entry| {
            let path = entry.path()?.to_string();
            let status = entry.status();
            if status.is_ignored() {
                return None;
            }
            Some(GitFileStatus {
                path,
                status: status_string(status).to_string(),
            })
        })
        .collect();

    let is_dirty = !files.is_empty();

    let origin = repo.find_remote("origin").ok();
    let has_remote = origin.is_some();
    let remote_url = origin.and_then(|r| r.url().map(|u| u.to_string()));

    let (ahead, behind, has_upstream) = match compute_ahead_behind(&repo) {
        Ok((a, b)) => (a, b, true),
        Err(_) => (0, 0, false),
    };

    Ok(GitStatus {
        branch,
        is_dirty,
        ahead,
        behind,
        has_remote,
        has_upstream,
        remote_url,
        pull_in_progress: unfinished_pull(&repo),
        files,
    })
}

fn compute_ahead_behind(repo: &Repository) -> Result<(usize, usize), git2::Error> {
    let head = repo.head()?;
    let local_oid = head
        .target()
        .ok_or_else(|| git2::Error::from_str("HEAD has no target"))?;

    let branch_name = head
        .shorthand()
        .ok_or_else(|| git2::Error::from_str("no branch name"))?;

    let upstream_name = format!("refs/remotes/origin/{}", branch_name);
    let upstream_ref = repo.find_reference(&upstream_name)?;
    let upstream_oid = upstream_ref
        .target()
        .ok_or_else(|| git2::Error::from_str("upstream has no target"))?;

    repo.graph_ahead_behind(local_oid, upstream_oid)
}

// An absent path is ambiguous: the user deleted the note, or the path list went
// stale (a rename inside the autocommit debounce window). Only a caller that
// asked to commit a deletion may resolve it as one; autocommit skips instead,
// or it stages a deletion under an "Update:" message.
fn stage_selected_files(
    index: &mut git2::Index,
    vault_path: &str,
    paths: &[String],
    allow_delete: bool,
) -> Result<(), String> {
    for path in paths {
        let full = Path::new(vault_path).join(path);
        if full.exists() {
            index
                .add_path(Path::new(path))
                .map_err(|e| format!("failed to stage {}: {}", path, e))?;
            continue;
        }
        if !allow_delete {
            continue;
        }
        index
            .remove_path(Path::new(path))
            .map_err(|e| format!("failed to remove {}: {}", path, e))?;
    }
    Ok(())
}

fn stage_all_files(repo: &Repository, index: &mut git2::Index) -> Result<(), String> {
    index
        .add_all(["*"].iter(), IndexAddOption::DEFAULT, None)
        .map_err(|e| format!("failed to stage all: {}", e))?;

    let statuses = repo
        .statuses(None)
        .map_err(|e| format!("failed to get status: {}", e))?;
    for entry in statuses.iter() {
        if entry.status().is_wt_deleted() || entry.status().is_index_deleted() {
            if let Some(path) = entry.path() {
                let _ = index.remove_path(Path::new(path));
            }
        }
    }
    Ok(())
}

fn stage_commit_files(
    repo: &Repository,
    index: &mut git2::Index,
    vault_path: &str,
    files: Option<Vec<String>>,
    allow_delete: bool,
) -> Result<(), String> {
    match files {
        Some(paths) => stage_selected_files(index, vault_path, &paths, allow_delete),
        None => stage_all_files(repo, index),
    }
}

fn write_index_tree<'repo>(
    repo: &'repo Repository,
    index: &mut git2::Index,
) -> Result<(git2::Oid, git2::Tree<'repo>), String> {
    index
        .write()
        .map_err(|e| format!("failed to write index: {}", e))?;
    let tree_oid = index
        .write_tree()
        .map_err(|e| format!("failed to write tree: {}", e))?;
    let tree = repo
        .find_tree(tree_oid)
        .map_err(|e| format!("failed to find tree: {}", e))?;
    Ok((tree_oid, tree))
}

fn head_parent_commit(repo: &Repository) -> Option<git2::Commit<'_>> {
    repo.head().ok().and_then(|head| head.peel_to_commit().ok())
}

fn ensure_tree_has_changes(
    parent: Option<&git2::Commit<'_>>,
    tree_oid: git2::Oid,
) -> Result<(), String> {
    if let Some(parent_commit) = parent {
        if parent_commit.tree_id() == tree_oid {
            return Err(NOTHING_TO_COMMIT.to_string());
        }
    }
    Ok(())
}

// Two windows on one vault each run their own GitService, and serialization is
// per-instance. Committing with `Some("HEAD")` force-updates the ref, so the
// second writer orphans the first one's commit. Build the commit detached and
// move the ref with a compare-and-swap instead.
const CONCURRENT_COMMIT_ERROR: &str = "conflict:head_moved";
const COMMIT_RETRY_ATTEMPTS: usize = 3;

fn commit_ref_name(repo: &Repository) -> Result<String, String> {
    let head = repo
        .find_reference("HEAD")
        .map_err(|e| format!("failed to read HEAD: {}", e))?;
    Ok(head
        .symbolic_target()
        .map(str::to_string)
        .unwrap_or_else(|| "HEAD".to_string()))
}

fn commit_tree(
    repo: &Repository,
    message: &str,
    tree: &git2::Tree<'_>,
    parent: Option<&git2::Commit<'_>>,
    expected_head: Option<git2::Oid>,
) -> Result<String, String> {
    let sig = default_signature()?;
    let parents: Vec<&git2::Commit<'_>> = parent.into_iter().collect();
    let oid = repo
        .commit(None, &sig, &sig, message, tree, &parents)
        .map_err(|e| format!("failed to commit: {}", e))?;

    let ref_name = commit_ref_name(repo)?;
    let reflog = format!("commit: {}", message.lines().next().unwrap_or(message));
    let moved = match expected_head {
        Some(current) => repo
            .reference_matching(&ref_name, oid, true, current, &reflog)
            .map(|_| ()),
        None => repo.reference(&ref_name, oid, false, &reflog).map(|_| ()),
    };
    moved.map_err(|_| CONCURRENT_COMMIT_ERROR.to_string())?;
    Ok(oid.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn git_stage_and_commit(
    vault_path: String,
    message: String,
    files: Option<Vec<String>>,
) -> Result<String, String> {
    crate::shared::blocking::blocking("git_stage_and_commit", move || {
        git_stage_and_commit_inner(vault_path, message, files)
    })
    .await
}

pub fn git_stage_and_commit_inner(
    vault_path: String,
    message: String,
    files: Option<Vec<String>>,
) -> Result<String, String> {
    stage_and_commit_with_intent(vault_path, message, files, true)
}

#[tauri::command]
#[specta::specta]
pub async fn git_auto_commit(
    vault_path: String,
    message: String,
    files: Option<Vec<String>>,
) -> Result<String, String> {
    crate::shared::blocking::blocking("git_auto_commit", move || {
        git_auto_commit_inner(vault_path, message, files)
    })
    .await
}

// Autocommit's path list is captured up to 5 s before the commit runs, so a path
// that has since vanished is stale far more often than it is a real deletion.
pub fn git_auto_commit_inner(
    vault_path: String,
    message: String,
    files: Option<Vec<String>>,
) -> Result<String, String> {
    stage_and_commit_with_intent(vault_path, message, files, false)
}

fn stage_and_commit_with_intent(
    vault_path: String,
    message: String,
    files: Option<Vec<String>>,
    allow_delete: bool,
) -> Result<String, String> {
    let repo = open_repo_with_visible_edits(&vault_path)?;
    ensure_no_unfinished_pull(&repo)?;
    for _ in 0..COMMIT_RETRY_ATTEMPTS {
        match try_stage_and_commit(&repo, &vault_path, &message, files.clone(), allow_delete) {
            Err(err) if err == CONCURRENT_COMMIT_ERROR => continue,
            outcome => return outcome,
        }
    }
    Err(CONCURRENT_COMMIT_ERROR.to_string())
}

fn try_stage_and_commit(
    repo: &Repository,
    vault_path: &str,
    message: &str,
    files: Option<Vec<String>>,
    allow_delete: bool,
) -> Result<String, String> {
    let expected_head = head_parent_commit(repo).map(|commit| commit.id());
    let mut index = repo_index(repo)?;
    stage_commit_files(repo, &mut index, vault_path, files, allow_delete)?;
    let (tree_oid, tree) = write_index_tree(repo, &mut index)?;

    let parent = head_parent_commit(repo);
    if parent.as_ref().map(|commit| commit.id()) != expected_head {
        return Err(CONCURRENT_COMMIT_ERROR.to_string());
    }
    ensure_tree_has_changes(parent.as_ref(), tree_oid)?;
    commit_tree(repo, message, &tree, parent.as_ref(), expected_head)
}

#[tauri::command]
#[specta::specta]
pub async fn git_create_tag(
    vault_path: String,
    name: String,
    message: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("git_create_tag", move || {
        git_create_tag_inner(vault_path, name, message)
    })
    .await
}

pub fn git_create_tag_inner(
    vault_path: String,
    name: String,
    message: String,
) -> Result<(), String> {
    let repo = open_repo(&vault_path)?;
    let head = repo
        .head()
        .map_err(|e| format!("failed to resolve HEAD: {}", e))?;
    let target = head
        .peel(ObjectType::Commit)
        .map_err(|e| format!("failed to peel HEAD to commit: {}", e))?;
    let sig = default_signature()?;
    repo.tag(&name, &target, &sig, &message, false)
        .map_err(|e| format!("failed to create tag: {}", e))?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckpointOutcome {
    Created { sha: String, tag_warning: Option<String> },
    NothingToCheckpoint,
}

pub(crate) fn checkpoint_message(description: &str) -> String {
    format!("{} {}", CHECKPOINT_PREFIX, description)
}

pub(crate) fn checkpoint_tag_name(description: &str, now_ms: u128) -> String {
    let mut slug = String::new();
    let mut pending_dash = false;
    for ch in description.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            slug.push(ch);
        } else {
            pending_dash = true;
        }
    }
    let slug: String = slug
        .trim_matches('-')
        .chars()
        .take(CHECKPOINT_TAG_SLUG_MAX)
        .collect();
    let base = if slug.is_empty() { "checkpoint" } else { &slug };
    format!("checkpoint-{}-{}", base, now_ms)
}

// Mirrors GitService.create_checkpoint on the frontend: one commit of the whole
// tree under the checkpoint prefix, then a tag pointing at it. The commit is the
// anchor; a failed tag is reported but never turns a landed commit into an error.
pub(crate) fn git_create_checkpoint_inner(
    vault_path: String,
    description: &str,
) -> Result<CheckpointOutcome, String> {
    let message = checkpoint_message(description);
    let sha = match git_stage_and_commit_inner(vault_path.clone(), message.clone(), None) {
        Ok(sha) => sha,
        Err(e) if e == NOTHING_TO_COMMIT => return Ok(CheckpointOutcome::NothingToCheckpoint),
        Err(e) => return Err(e),
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tag = checkpoint_tag_name(description, now_ms);
    let tag_warning = git_create_tag_inner(vault_path, tag, message).err();
    Ok(CheckpointOutcome::Created { sha, tag_warning })
}

pub(crate) fn collect_git_log(
    vault_path: &str,
    file_path: Option<&str>,
    limit: usize,
) -> Result<Vec<GitCommit>, String> {
    let repo = open_repo(vault_path)?;

    match repo.head() {
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => return Ok(vec![]),
        Err(e) => return Err(format!("failed to read HEAD: {}", e)),
        Ok(_) => {}
    }

    let mut revwalk = repo
        .revwalk()
        .map_err(|e| format!("failed to create revwalk: {}", e))?;
    revwalk
        .push_head()
        .map_err(|e| format!("failed to push HEAD: {}", e))?;
    revwalk
        .set_sorting(Sort::TIME)
        .map_err(|e| format!("failed to set sorting: {}", e))?;

    let max_traversal = limit * 500;
    let mut traversed: usize = 0;
    let mut commits = Vec::new();

    for oid_result in revwalk {
        if commits.len() >= limit {
            break;
        }
        traversed += 1;
        if traversed > max_traversal {
            break;
        }

        let oid = oid_result.map_err(|e| format!("revwalk error: {}", e))?;
        let commit = repo
            .find_commit(oid)
            .map_err(|e| format!("failed to find commit: {}", e))?;

        if let Some(fp) = file_path {
            if !commit_touches_file(&repo, &commit, fp) {
                continue;
            }
        }
        commits.push(to_git_commit(commit));
    }

    Ok(commits)
}

#[tauri::command]
#[specta::specta]
pub async fn git_log(
    vault_path: String,
    file_path: Option<String>,
    limit: usize,
) -> Result<Vec<GitCommit>, String> {
    let task = tauri::async_runtime::spawn_blocking(move || {
        collect_git_log(&vault_path, file_path.as_deref(), limit)
    });
    match tokio::time::timeout(Duration::from_secs(10), task).await {
        Ok(join_result) => join_result
            .map_err(|error| format!("failed to join git log task: {}", error))?,
        Err(_) => Err("git log timed out after 10 seconds".to_string()),
    }
}

// Topological order ensures all child trails reach a commit before it is visited.
fn walk_path_history<F>(repo: &Repository, path: &str, mut visit: F) -> Result<(), String>
where
    F: FnMut(&git2::Commit<'_>, &BTreeSet<String>) -> bool,
{
    let head = match repo.head() {
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => return Ok(()),
        Err(e) => return Err(format!("failed to read HEAD: {}", e)),
        Ok(head) => head
            .peel_to_commit()
            .map_err(|e| format!("failed to read HEAD commit: {}", e))?
            .id(),
    };
    let mut revwalk = repo
        .revwalk()
        .map_err(|e| format!("failed to create revwalk: {}", e))?;
    revwalk
        .push(head)
        .map_err(|e| format!("failed to push HEAD: {}", e))?;
    revwalk
        .set_sorting(Sort::TIME | Sort::TOPOLOGICAL)
        .map_err(|e| format!("failed to set sorting: {}", e))?;

    let mut paths = HashMap::from([(head, BTreeSet::from([path.to_string()]))]);
    for oid_result in revwalk {
        let oid = oid_result.map_err(|e| format!("revwalk error: {}", e))?;
        let commit = repo
            .find_commit(oid)
            .map_err(|e| format!("failed to find commit: {}", e))?;
        let current = paths
            .remove(&oid)
            .expect("each ancestor receives its child paths");
        if !visit(&commit, &current) {
            break;
        }
        let tree = commit
            .tree()
            .map_err(|e| format!("failed to read tree: {}", e))?;
        for parent in commit.parents() {
            let parent_tree = parent
                .tree()
                .map_err(|e| format!("failed to read parent tree: {}", e))?;
            let parent_paths = paths.entry(parent.id()).or_insert_with(BTreeSet::new);
            for path in &current {
                parent_paths.insert(
                    renamed_from(repo, &tree, &parent_tree, path)?.unwrap_or_else(|| path.clone()),
                );
            }
        }
    }
    Ok(())
}

fn renamed_from(
    repo: &Repository,
    tree: &git2::Tree<'_>,
    parent_tree: &git2::Tree<'_>,
    path: &str,
) -> Result<Option<String>, String> {
    let appeared_here =
        tree.get_path(Path::new(path)).is_ok() && parent_tree.get_path(Path::new(path)).is_err();
    if !appeared_here {
        return Ok(None);
    }

    let mut diff = repo
        .diff_tree_to_tree(Some(parent_tree), Some(tree), None)
        .map_err(|e| format!("failed to diff rename history: {}", e))?;
    diff.find_similar(Some(DiffFindOptions::new().renames(true)))
        .map_err(|e| format!("failed to detect renames: {}", e))?;
    Ok(diff
        .deltas()
        .find(|d| d.status() == Delta::Renamed && d.new_file().path() == Some(Path::new(path)))
        .and_then(|d| d.old_file().path().map(|p| p.to_string_lossy().into_owned())))
}

pub(crate) fn collect_file_history(
    vault_path: &str,
    file_path: &str,
    limit: usize,
) -> Result<Vec<GitCommit>, String> {
    let repo = open_repo(vault_path)?;
    let mut commits = Vec::new();
    if limit == 0 {
        return Ok(commits);
    }
    walk_path_history(&repo, file_path, |commit, paths_here| {
        if paths_here
            .iter()
            .any(|path| commit_touches_file(&repo, commit, path))
        {
            commits.push(to_git_commit(commit.clone()));
        }
        commits.len() < limit
    })?;
    Ok(commits)
}

// The name `file_path` had at `commit_ref`. A ref outside HEAD's ancestry has no
// rename trail to follow, so the path is returned as given.
pub(crate) fn path_at_ref(
    repo: &Repository,
    file_path: &str,
    commit_ref: &str,
) -> Result<String, String> {
    let target = repo
        .revparse_single(commit_ref)
        .map_err(|e| format!("failed to find commit {}: {}", commit_ref, e))?
        .peel_to_commit()
        .map_err(|e| format!("failed to peel to commit: {}", e))?
        .id();

    let mut resolved = Ok(file_path.to_string());
    walk_path_history(repo, file_path, |commit, paths_here| {
        if commit.id() != target {
            return true;
        }
        resolved = commit
            .tree()
            .map_err(|e| format!("failed to read target tree: {}", e))
            .and_then(|tree| {
                let candidates: Vec<_> = paths_here
                    .iter()
                    .filter(|path| tree.get_path(Path::new(path)).is_ok())
                    .collect();
                match candidates.as_slice() {
                    [] => Err(format!("file {} not found at {}", file_path, commit_ref)),
                    [path] => Ok((*path).clone()),
                    _ => Err(format!(
                        "ambiguous rename resolution for {} at {}: {:?}",
                        file_path, commit_ref, candidates,
                    )),
                }
            });
        false
    })?;
    resolved
}

pub(crate) fn git_show_file_following_renames(
    vault_path: &str,
    file_path: &str,
    commit_ref: &str,
) -> Result<String, String> {
    let repo = open_repo(vault_path)?;
    let path_then = path_at_ref(&repo, file_path, commit_ref)?;
    read_blob_at_ref(&repo, &path_then, commit_ref)
}

fn commit_touches_file(repo: &Repository, commit: &git2::Commit, path: &str) -> bool {
    let tree = match commit.tree() {
        Ok(t) => t,
        Err(_) => return false,
    };

    if commit.parent_count() == 0 {
        return tree.get_path(Path::new(path)).is_ok();
    }

    let mut all_parents_differ = true;
    for i in 0..commit.parent_count() {
        let parent = match commit.parent(i) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let parent_tree = match parent.tree() {
            Ok(t) => t,
            Err(_) => continue,
        };

        let mut diff_opts = DiffOptions::new();
        diff_opts.pathspec(path);

        let diff =
            match repo.diff_tree_to_tree(Some(&parent_tree), Some(&tree), Some(&mut diff_opts)) {
                Ok(d) => d,
                Err(_) => continue,
            };

        if diff.stats().map(|s| s.files_changed()).unwrap_or(0) == 0 {
            all_parents_differ = false;
            break;
        }
    }

    all_parents_differ
}

fn to_git_commit(commit: git2::Commit<'_>) -> GitCommit {
    let hash = commit.id().to_string();
    let short_hash = hash[..7.min(hash.len())].to_string();

    GitCommit {
        hash,
        short_hash,
        author: commit.author().name().unwrap_or("Unknown").to_string(),
        timestamp_ms: commit.time().seconds() * 1000,
        message: commit.message().unwrap_or("").to_string(),
    }
}

fn resolve_tree_from_commit<'repo>(
    repo: &'repo Repository,
    commit_ref: &str,
) -> Result<git2::Tree<'repo>, String> {
    let obj = repo
        .revparse_single(commit_ref)
        .map_err(|e| format!("failed to find commit {}: {}", commit_ref, e))?;
    obj.peel(ObjectType::Tree)
        .map_err(|e| format!("failed to peel to tree: {}", e))?
        .into_tree()
        .map_err(|_| "not a tree".to_string())
}

fn build_diff_between_trees<'repo>(
    repo: &'repo Repository,
    tree_a: &'repo git2::Tree<'repo>,
    tree_b: &'repo git2::Tree<'repo>,
    file_path: Option<&str>,
) -> Result<git2::Diff<'repo>, String> {
    let mut diff_opts = DiffOptions::new();
    if let Some(path) = file_path {
        diff_opts.pathspec(path);
    }

    repo.diff_tree_to_tree(Some(tree_a), Some(tree_b), Some(&mut diff_opts))
        .map_err(|e| format!("failed to diff: {}", e))
}

fn line_type(origin: DiffLineType) -> &'static str {
    match origin {
        DiffLineType::Addition => "addition",
        DiffLineType::Deletion => "deletion",
        DiffLineType::ContextEOFNL | DiffLineType::AddEOFNL | DiffLineType::DeleteEOFNL => {
            "no_newline"
        }
        _ => "context",
    }
}

// libgit2 gives the end-of-file marker as "\n\\ No newline at end of file\n",
// with the line number of the line before it. The marker is not a line of the
// file, so it goes out with no line ends and no line numbers.
fn to_diff_line(line: &git2::DiffLine<'_>) -> GitDiffLine {
    let line_type = line_type(line.origin_value());
    let content = String::from_utf8_lossy(line.content());
    if line_type == "no_newline" {
        return GitDiffLine {
            line_type: line_type.to_string(),
            content: content.trim().to_string(),
            old_line: None,
            new_line: None,
        };
    }
    GitDiffLine {
        line_type: line_type.to_string(),
        content: content.into_owned(),
        old_line: line.old_lineno(),
        new_line: line.new_lineno(),
    }
}

fn abbreviated_hash(hash: &str) -> &str {
    if hash.len() >= 7 {
        &hash[..7]
    } else {
        hash
    }
}

// Boundaries between hunks are keyed on (file_path, header), not header alone:
// two files whose hunks happen to share identical header text (e.g. two
// single-line new files both printing "@@ -0,0 +1 @@") must not merge, and
// consecutive binary files must not collapse into one "[Binary file]" entry.
fn delta_path(delta: &git2::DiffDelta<'_>) -> String {
    delta
        .new_file()
        .path()
        .or_else(|| delta.old_file().path())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn collect_diff_hunks(diff: &git2::Diff<'_>) -> Result<Vec<GitDiffHunk>, String> {
    let mut hunks: Vec<GitDiffHunk> = Vec::new();

    diff.print(DiffFormat::Patch, |delta, hunk, line| {
        let file_path = delta_path(&delta);

        if delta.flags().is_binary() {
            let starts_new_hunk = hunks
                .last()
                .map(|h| h.file_path != file_path || h.header != "[Binary file]")
                .unwrap_or(true);
            if starts_new_hunk {
                hunks.push(GitDiffHunk {
                    file_path,
                    header: "[Binary file]".to_string(),
                    lines: Vec::new(),
                });
            }
            return true;
        }

        // The header lines of a file come before its first hunk.
        let Some(hunk_header) = hunk else {
            return true;
        };
        let header = String::from_utf8_lossy(hunk_header.header()).to_string();
        let starts_new_hunk = hunks
            .last()
            .map(|h| h.file_path != file_path || h.header != header)
            .unwrap_or(true);
        if starts_new_hunk {
            hunks.push(GitDiffHunk {
                file_path,
                header,
                lines: Vec::new(),
            });
        }

        if let Some(current_hunk) = hunks.last_mut() {
            current_hunk.lines.push(to_diff_line(&line));
        }

        true
    })
    .map_err(|e| format!("failed to print diff: {}", e))?;

    Ok(hunks)
}

#[tauri::command]
#[specta::specta]
pub async fn git_diff(
    vault_path: String,
    commit_a: String,
    commit_b: String,
    file_path: Option<String>,
) -> Result<GitDiff, String> {
    crate::shared::blocking::blocking("git_diff", move || {
        git_diff_inner(vault_path, commit_a, commit_b, file_path)
    })
    .await
}

pub fn git_diff_inner(
    vault_path: String,
    commit_a: String,
    commit_b: String,
    file_path: Option<String>,
) -> Result<GitDiff, String> {
    let repo = open_repo(&vault_path)?;
    let tree_a = resolve_tree_from_commit(&repo, &commit_a)?;
    let tree_b = resolve_tree_from_commit(&repo, &commit_b)?;
    let diff = build_diff_between_trees(&repo, &tree_a, &tree_b, file_path.as_deref())?;

    let stats = diff
        .stats()
        .map_err(|e| format!("failed to get diff stats: {}", e))?;
    let additions = stats.insertions();
    let deletions = stats.deletions();
    let hunks = collect_diff_hunks(&diff)?;

    Ok(GitDiff {
        additions,
        deletions,
        hunks,
    })
}

// `base_ref` anchors the diff to a specific commit (e.g. an agent turn's
// checkpoint sha) instead of whatever HEAD happens to be at read time. Without
// it, a commit landing between the checkpoint and this call (autocommit,
// another turn) silently shifts the base and truncates the diff — the base
// must be pinned by the caller, not inferred from HEAD, to make that failure
// mode impossible rather than merely unlikely.
pub(crate) fn git_diff_working(
    vault_path: &str,
    file_path: Option<&str>,
    base_ref: Option<&str>,
) -> Result<GitDiff, String> {
    let repo = open_repo_with_visible_edits(vault_path)?;

    let base_tree = match base_ref {
        Some(reference) => Some(resolve_tree_from_commit(&repo, reference)?),
        None => repo.head().ok().and_then(|h| h.peel_to_tree().ok()),
    };

    let mut diff_opts = DiffOptions::new();
    if let Some(path) = file_path {
        diff_opts.pathspec(path);
    }
    diff_opts.include_untracked(true);
    // The patch of an untracked file is empty without these. A checkpoint
    // commits every file, so what is untracked against one is new.
    if base_ref.is_some() {
        diff_opts.show_untracked_content(true);
        diff_opts.recurse_untracked_dirs(true);
    }

    let diff = repo
        .diff_tree_to_workdir_with_index(base_tree.as_ref(), Some(&mut diff_opts))
        .map_err(|e| format!("failed to diff working tree: {}", e))?;

    let stats = diff
        .stats()
        .map_err(|e| format!("failed to get diff stats: {}", e))?;
    let additions = stats.insertions();
    let deletions = stats.deletions();
    let hunks = collect_diff_hunks(&diff)?;

    Ok(GitDiff {
        additions,
        deletions,
        hunks,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn git_diff_working_tree(
    vault_path: String,
    file_path: Option<String>,
    base_ref: Option<String>,
) -> Result<GitDiff, String> {
    crate::shared::blocking::blocking("git_diff_working_tree", move || {
        git_diff_working_tree_inner(vault_path, file_path, base_ref)
    })
    .await
}

pub fn git_diff_working_tree_inner(
    vault_path: String,
    file_path: Option<String>,
    base_ref: Option<String>,
) -> Result<GitDiff, String> {
    git_diff_working(&vault_path, file_path.as_deref(), base_ref.as_deref())
}

#[tauri::command]
#[specta::specta]
pub async fn git_show_file_at_commit(
    vault_path: String,
    file_path: String,
    commit_hash: String,
) -> Result<String, String> {
    crate::shared::blocking::blocking("git_show_file_at_commit", move || {
        git_show_file_at_commit_inner(vault_path, file_path, commit_hash)
    })
    .await
}

pub fn git_show_file_at_commit_inner(
    vault_path: String,
    file_path: String,
    commit_hash: String,
) -> Result<String, String> {
    let repo = open_repo(&vault_path)?;
    read_blob_at_ref(&repo, &file_path, &commit_hash)
}

fn read_blob_at_ref(repo: &Repository, file_path: &str, commit_ref: &str) -> Result<String, String> {
    let obj = repo
        .revparse_single(commit_ref)
        .map_err(|e| format!("failed to find commit {}: {}", commit_ref, e))?;
    let commit = obj
        .peel_to_commit()
        .map_err(|e| format!("failed to peel to commit: {}", e))?;
    let tree = commit
        .tree()
        .map_err(|e| format!("failed to get tree: {}", e))?;

    let entry = tree
        .get_path(Path::new(file_path))
        .map_err(|e| format!("file not found at commit: {}", e))?;

    let blob = repo
        .find_blob(entry.id())
        .map_err(|e| format!("failed to read blob: {}", e))?;

    if blob.is_binary() {
        return Err("binary file cannot be displayed".to_string());
    }
    String::from_utf8(blob.content().to_vec())
        .map_err(|e| format!("file is not valid utf-8: {}", e))
}

#[tauri::command]
#[specta::specta]
pub async fn git_restore_file(
    app: AppHandle,
    vault_path: String,
    file_path: String,
    commit_hash: String,
    expected_content: Option<String>,
) -> Result<String, String> {
    crate::shared::blocking::blocking("git_restore_file", move || {
        git_restore_file_inner(
            &app.state::<WatchedBoard>(),
            vault_path,
            file_path,
            commit_hash,
            expected_content.as_deref(),
        )
    })
    .await
}

pub fn git_restore_file_inner(
    board: &WatchedBoard,
    vault_path: String,
    file_path: String,
    commit_hash: String,
    expected_content: Option<&str>,
) -> Result<String, String> {
    let abs = safe_vault_abs(Path::new(&vault_path), &file_path)?;
    let repo = open_repo_with_visible_edits(&vault_path)?;
    ensure_no_unfinished_pull(&repo)?;
    let lock = lock_note(&abs);
    ensure_matches_head(&repo, &vault_path, &file_path)?;
    let content = read_blob_at_ref(&repo, &file_path, &commit_hash)?;
    if abs.extension().is_some_and(|ext| ext == "canvas") {
        let expected =
            expected_content.ok_or("Open the board history to restore a checked revision")?;
        parse_board(content.as_bytes())?;
        board.save_local_board(&abs, &content, expected)?;
        return Ok(commit_hash);
    }

    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create directories: {}", e))?;
    }

    std::fs::write(&abs, &content).map_err(|e| format!("failed to write file: {}", e))?;
    drop(lock);

    let short_hash = abbreviated_hash(&commit_hash);
    let title = Path::new(&file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_path);
    let message = format!("Restore: {} to {}", title, short_hash);

    git_stage_and_commit_inner(vault_path, message, Some(vec![file_path]))
}

// A file must be checkpointed before restore replaces it. A deleted note
// has no working copy to protect.
fn ensure_matches_head(
    repo: &Repository,
    vault_path: &str,
    file_path: &str,
) -> Result<(), String> {
    if !Path::new(vault_path).join(file_path).exists() {
        return Ok(());
    }
    let status = repo
        .status_file(Path::new(file_path))
        .map_err(|e| format!("failed to read status for {}: {}", file_path, e))?;
    if !status.is_empty() {
        return Err(format!(
            "{} has uncommitted changes. Commit or discard them before restoring.",
            file_path
        ));
    }
    Ok(())
}

fn ensure_not_conflicted(repo: &Repository, file_path: &str) -> Result<(), String> {
    let status = repo
        .status_file(Path::new(file_path))
        .map_err(|e| format!("failed to read status for {}: {}", file_path, e))?;
    if status.is_conflicted() {
        return Err(format!(
            "{} has unresolved merge conflicts. Resolve them before discarding.",
            file_path
        ));
    }
    Ok(())
}

fn head_tree_has_path(repo: &Repository, file_path: &str) -> bool {
    head_parent_commit(repo)
        .and_then(|commit| commit.tree().ok())
        .is_some_and(|tree| tree.get_path(Path::new(file_path)).is_ok())
}

// Untracked and never-committed files have no HEAD blob to fall back to, so the
// only way to discard them is to delete them. This is the one place the project
// deletes user files outright; every caller must confirm first.
fn delete_never_committed(
    repo: &Repository,
    vault_path: &str,
    file_path: &str,
) -> Result<(), String> {
    let abs = Path::new(vault_path).join(file_path);
    if abs.exists() {
        std::fs::remove_file(&abs).map_err(|e| format!("failed to delete {}: {}", file_path, e))?;
    }

    let mut index = repo_index(repo)?;
    if index.get_path(Path::new(file_path), 0).is_some() {
        index
            .remove_path(Path::new(file_path))
            .map_err(|e| format!("failed to unstage {}: {}", file_path, e))?;
        index
            .write()
            .map_err(|e| format!("failed to write index: {}", e))?;
    }
    Ok(())
}

fn discard_one(repo: &Repository, vault_path: &str, file_path: &str) -> Result<(), String> {
    if !head_tree_has_path(repo, file_path) {
        return delete_never_committed(repo, vault_path, file_path);
    }

    let mut opts = CheckoutBuilder::new();
    opts.force().disable_pathspec_match(true).path(file_path);
    repo.checkout_head(Some(&mut opts))
        .map_err(|e| format!("failed to discard {}: {}", file_path, e))
}

fn changed_paths(repo: &Repository) -> Result<Vec<String>, String> {
    let mut opts = working_status_options();
    let statuses = repo
        .statuses(Some(&mut opts))
        .map_err(|e| format!("failed to get status: {}", e))?;
    Ok(statuses
        .iter()
        .filter(|entry| !entry.status().is_ignored())
        .filter_map(|entry| entry.path().map(|p| p.to_string()))
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn git_discard_file(
    app: AppHandle,
    vault_path: String,
    file_path: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("git_discard_file", move || {
        git_discard_file_inner(&app.state::<WatchedBoard>(), vault_path, file_path)
    })
    .await
}

fn git_discard_file_inner(
    board: &WatchedBoard,
    vault_path: String,
    file_path: String,
) -> Result<(), String> {
    git_discard_all_inner(board, vault_path, Some(vec![file_path])).map(|_| ())
}

#[tauri::command]
#[specta::specta]
pub async fn git_discard_all(
    app: AppHandle,
    vault_path: String,
    paths: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("git_discard_all", move || {
        git_discard_all_inner(&app.state::<WatchedBoard>(), vault_path, paths)
    })
    .await
}

pub fn git_discard_all_inner(
    board: &WatchedBoard,
    vault_path: String,
    paths: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let repo = open_repo_with_visible_edits(&vault_path)?;
    let targets = match paths {
        Some(explicit) => explicit,
        None => changed_paths(&repo)?,
    };

    for path in &targets {
        ensure_not_conflicted(&repo, path)?;
    }
    ensure_no_unfinished_pull(&repo)?;
    let absolute = targets
        .iter()
        .map(|p| safe_vault_abs(Path::new(&vault_path), p))
        .collect::<Result<Vec<_>, _>>()?;
    board
        .local_writes(&absolute, || {
            for path in &targets {
                discard_one(&repo, &vault_path, path)?;
            }
            Ok(targets)
        })?
        .ok_or_else(|| "This agent-managed canvas is watch-only".into())
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct GitRemoteResult {
    pub success: bool,
    pub message: Option<String>,
    pub error: Option<String>,
}

const GIT_REMOTE_TIMEOUT_SECS: u64 = 30;

fn git_cmd(vault_path: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(vault_path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

fn run_with_timeout(
    mut cmd: std::process::Command,
    timeout: std::time::Duration,
) -> Result<std::process::Output, String> {
    let child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn git: {}", e))?;

    let (tx, rx) = std::sync::mpsc::channel();

    let wait_thread = std::thread::spawn(move || {
        let result = child.wait_with_output();
        let _ = tx.send(());
        result
    });

    match rx.recv_timeout(timeout) {
        Ok(()) => wait_thread
            .join()
            .map_err(|_| "git process thread panicked".to_string())?
            .map_err(|e| format!("git process failed: {}", e)),
        Err(_) => Err(format!(
            "Git operation timed out after {}s. The remote may be unreachable or waiting for authentication.",
            timeout.as_secs()
        )),
    }
}

fn parse_remote_error(stderr: &str) -> Option<String> {
    if stderr.contains("Permission denied") || stderr.contains("publickey") {
        Some("Authentication failed. Check your SSH keys or credentials.".to_string())
    } else if stderr.contains("Could not resolve host") {
        Some("Could not connect to remote. Check your internet connection.".to_string())
    } else {
        None
    }
}

fn parse_push_error(stderr: &str) -> String {
    if let Some(msg) = parse_remote_error(stderr) {
        msg
    } else if stderr.contains("Repository not found") || stderr.contains("does not exist") {
        "Remote repository not found. Check the URL.".to_string()
    } else {
        stderr.trim().to_string()
    }
}

fn parse_pull_error(stderr: &str) -> String {
    if let Some(msg) = parse_remote_error(stderr) {
        msg
    } else if stderr.contains("local changes") || stderr.contains("unstaged changes") {
        "Commit your changes before syncing with remote.".to_string()
    } else if stderr.contains("not possible to fast-forward") {
        "Pull failed: local and remote have diverged. Try pulling with rebase or merging manually."
            .to_string()
    } else if stderr.contains("unrelated histories") {
        "Pull failed: repositories have unrelated histories.".to_string()
    } else {
        stderr.trim().to_string()
    }
}

fn is_valid_remote_url(url: &str) -> bool {
    let url = url.trim();
    url.starts_with("git@") || url.starts_with("https://") || url.starts_with("http://")
}

#[tauri::command]
#[specta::specta]
pub async fn git_push(vault_path: String) -> GitRemoteResult {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = git_cmd(&vault_path);
        cmd.args([
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=10",
            "push",
        ])
        .env("GIT_SSH_COMMAND", "ssh -o ConnectTimeout=10");

        let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);
        match run_with_timeout(cmd, timeout) {
            Ok(output) => {
                if output.status.success() {
                    GitRemoteResult {
                        success: true,
                        message: Some("Pushed successfully".to_string()),
                        error: None,
                    }
                } else {
                    GitRemoteResult {
                        success: false,
                        message: None,
                        error: Some(parse_push_error(&String::from_utf8_lossy(&output.stderr))),
                    }
                }
            }
            Err(e) => GitRemoteResult {
                success: false,
                message: None,
                error: Some(e),
            },
        }
    })
    .await
    .unwrap_or_else(|e| GitRemoteResult {
        success: false,
        message: None,
        error: Some(format!("task join error: {}", e)),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn git_fetch(vault_path: String) -> GitRemoteResult {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = git_cmd(&vault_path);
        cmd.args([
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=10",
            "fetch",
            "--quiet",
        ])
        .env("GIT_SSH_COMMAND", "ssh -o ConnectTimeout=10");

        let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);
        match run_with_timeout(cmd, timeout) {
            Ok(output) => {
                if output.status.success() {
                    GitRemoteResult {
                        success: true,
                        message: Some("Fetched successfully".to_string()),
                        error: None,
                    }
                } else {
                    GitRemoteResult {
                        success: false,
                        message: None,
                        error: Some(parse_pull_error(&String::from_utf8_lossy(&output.stderr))),
                    }
                }
            }
            Err(e) => GitRemoteResult {
                success: false,
                message: None,
                error: Some(e),
            },
        }
    })
    .await
    .unwrap_or_else(|e| GitRemoteResult {
        success: false,
        message: None,
        error: Some(format!("task join error: {}", e)),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn git_pull(vault_path: String, strategy: Option<String>) -> GitRemoteResult {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = open_repo_with_visible_edits(&vault_path)
            .and_then(|repo| ensure_no_unfinished_pull(&repo))
        {
            return remote_failure(error);
        }
        let selected_strategy = strategy.unwrap_or_else(|| "merge".to_string());
        let mut cmd = git_cmd(&vault_path);
        cmd.args([
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=10",
        ])
        .env("GIT_SSH_COMMAND", "ssh -o ConnectTimeout=10");

        match selected_strategy.as_str() {
            "rebase" => {
                cmd.args(["-c", "pull.rebase=true", "pull", "--rebase"]);
            }
            "ff_only" => {
                cmd.args(["-c", "pull.ff=only", "pull", "--ff-only"]);
            }
            _ => {
                cmd.args(["-c", "pull.rebase=false", "pull"]);
            }
        }

        let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);
        match run_with_timeout(cmd, timeout) {
            Ok(output) => {
                let stdout = String::from_utf8_lossy(&output.stdout);
                if vault_has_conflicts(&vault_path) {
                    return remote_failure(PULL_CONFLICTS.to_string());
                }
                if output.status.success() {
                    let message = if stdout.contains("Already up to date") {
                        "Already up to date"
                    } else {
                        "Pulled latest changes"
                    };
                    GitRemoteResult {
                        success: true,
                        message: Some(message.to_string()),
                        error: None,
                    }
                } else {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    let combined = format!("{}{}", stdout, stderr);
                    remote_failure(parse_pull_error(&combined))
                }
            }
            Err(e) => remote_failure(e),
        }
    })
    .await
    .unwrap_or_else(|e| remote_failure(format!("task join error: {}", e)))
}

const PULL_CONFLICTS: &str =
    "The pull has conflicts. Choose a version for each file in Source Control, then finish the pull.";
const UNFINISHED_PULL: &str =
    "The last pull is not finished. Finish or cancel the pull first in Source Control.";
const UNRESOLVED_CONFLICTS: &str =
    "The vault has files with conflicts. Resolve them first in Source Control.";
const NO_PULL_TO_FINISH: &str = "No pull is waiting to be finished.";

fn remote_failure(error: String) -> GitRemoteResult {
    GitRemoteResult {
        success: false,
        message: None,
        error: Some(error),
    }
}

fn unfinished_pull(repo: &Repository) -> Option<GitPullKind> {
    match repo.state() {
        RepositoryState::Merge => Some(GitPullKind::Merge),
        RepositoryState::Rebase
        | RepositoryState::RebaseInteractive
        | RepositoryState::RebaseMerge => Some(GitPullKind::Rebase),
        _ => None,
    }
}

fn has_conflicts(repo: &Repository) -> Result<bool, String> {
    let mut index = repo_index(repo)?;
    index
        .read(false)
        .map_err(|e| format!("failed to read index: {}", e))?;
    Ok(index.has_conflicts())
}

fn vault_has_conflicts(vault_path: &str) -> bool {
    open_repo(vault_path)
        .and_then(|repo| has_conflicts(&repo))
        .unwrap_or(false)
}

// `commit_tree` writes one parent and staging a conflicted file accepts its
// markers, so a commit here would record the markers and lose the merge.
fn ensure_no_unfinished_pull(repo: &Repository) -> Result<(), String> {
    if unfinished_pull(repo).is_some() {
        return Err(UNFINISHED_PULL.to_string());
    }
    if has_conflicts(repo)? {
        return Err(UNRESOLVED_CONFLICTS.to_string());
    }
    Ok(())
}

fn run_git_step(vault_path: &str, args: &[&str]) -> Result<(), String> {
    git_step_output(vault_path, args).map(|_| ())
}

fn git_step_output(vault_path: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = git_cmd(vault_path);
    cmd.arg("--literal-pathspecs");
    let has_identity = open_repo(vault_path)?.signature().is_ok();
    if !has_identity {
        cmd.args(["-c", "user.name=Carbide", "-c", "user.email=carbide@local"]);
    }
    cmd.args(args).env("GIT_EDITOR", "true");
    let output = run_with_timeout(cmd, Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let detail = if stderr.is_empty() {
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    } else {
        stderr
    };
    Err(format!("git {} failed: {}", args[0], detail))
}

// The visual editor can save a marker line as nested quotes (`> > > > > > >`)
// or escape it, so spaces and backslashes do not count.
fn is_conflict_marker(line: &str) -> bool {
    let compact: String = line
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\\')
        .take(7)
        .collect();
    compact == "<<<<<<<" || compact == ">>>>>>>"
}

fn ensure_no_markers(vault_path: &str, file_path: &str) -> Result<(), String> {
    let abs = safe_vault_abs(Path::new(vault_path), file_path)?;
    if !abs.is_file() {
        return Ok(());
    }
    let bytes = std::fs::read(&abs).map_err(|e| format!("failed to read {}: {}", file_path, e))?;
    if String::from_utf8_lossy(&bytes).lines().any(is_conflict_marker) {
        return Err(format!(
            "{} still has conflict markers. Remove the lines that start with <<<<<<<, |||||||, ======= and >>>>>>>.",
            file_path
        ));
    }
    Ok(())
}

fn conflict_entry(repo: &Repository, file_path: &str) -> Result<git2::IndexConflict, String> {
    repo_index(repo)?
        .conflict_get(Path::new(file_path))
        .map_err(|_| format!("{} has no conflict.", file_path))
}

fn write_conflicted_file(
    board: &WatchedBoard,
    vault_path: &str,
    file_path: &str,
    write: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let abs = safe_vault_abs(Path::new(vault_path), file_path)?;
    board
        .local_writes(&[abs], write)?
        .ok_or_else(|| "This agent-managed canvas is watch-only".into())
}

#[tauri::command]
#[specta::specta]
pub async fn git_resolve_conflict(
    app: AppHandle,
    vault_path: String,
    file_path: String,
    version: GitConflictVersion,
) -> Result<(), String> {
    crate::shared::blocking::blocking("git_resolve_conflict", move || {
        git_resolve_conflict_inner(&app.state::<WatchedBoard>(), vault_path, file_path, version)
    })
    .await
}

// A rebase replays the local commits on top of the remote, so git calls the
// remote version "ours" there.
pub fn git_resolve_conflict_inner(
    board: &WatchedBoard,
    vault_path: String,
    file_path: String,
    version: GitConflictVersion,
) -> Result<(), String> {
    let repo = open_repo_with_visible_edits(&vault_path)?;
    let pull = unfinished_pull(&repo).ok_or(NO_PULL_TO_FINISH)?;
    let conflict = conflict_entry(&repo, &file_path)?;
    let (side, kept) = match (pull, version) {
        (GitPullKind::Merge, GitConflictVersion::Mine)
        | (GitPullKind::Rebase, GitConflictVersion::Theirs) => ("--ours", conflict.our),
        _ => ("--theirs", conflict.their),
    };
    write_conflicted_file(board, &vault_path, &file_path, || {
        if kept.is_none() {
            return run_git_step(&vault_path, &["rm", "--force", "--quiet", "--", &file_path]);
        }
        run_git_step(&vault_path, &["checkout", side, "--", &file_path])?;
        run_git_step(&vault_path, &["add", "--force", "--", &file_path])
    })
}

#[tauri::command]
#[specta::specta]
pub async fn git_mark_resolved(vault_path: String, file_path: String) -> Result<(), String> {
    crate::shared::blocking::blocking("git_mark_resolved", move || {
        git_mark_resolved_inner(vault_path, file_path)
    })
    .await
}

pub fn git_mark_resolved_inner(vault_path: String, file_path: String) -> Result<(), String> {
    let repo = open_repo_with_visible_edits(&vault_path)?;
    conflict_entry(&repo, &file_path)?;
    ensure_no_markers(&vault_path, &file_path)?;
    run_git_step(&vault_path, &["add", "--all", "--force", "--", &file_path])
}

fn unstaged_edits(repo: &Repository) -> Result<Vec<String>, String> {
    let statuses = repo
        .statuses(Some(&mut working_status_options()))
        .map_err(|e| format!("failed to get status: {}", e))?;
    Ok(statuses
        .iter()
        .filter(|entry| {
            let status = entry.status();
            !status.is_conflicted() && (status.is_wt_modified() || status.is_wt_deleted())
        })
        .filter_map(|entry| entry.path().map(str::to_string))
        .collect())
}

// Git records the paths whose conflict was resolved since the last commit.
fn resolved_paths(vault_path: &str) -> Result<BTreeSet<String>, String> {
    let output = git_step_output(vault_path, &["ls-files", "--resolve-undo", "-z"])?;
    Ok(output
        .split('\0')
        .filter_map(|record| record.split_once('\t'))
        .map(|(_, path)| path.to_string())
        .collect())
}

// Git stages the changes that it merges, so HEAD does not separate them from an
// edit that the user staged. `AUTO_MERGE` is the tree of that merge. A commit
// removes it, and a git without the `ort` merge does not write it.
fn tree_of_the_stopped_pull(
    repo: &Repository,
    pull: GitPullKind,
) -> Result<git2::Tree<'_>, String> {
    match repo.find_reference("AUTO_MERGE") {
        Ok(merged) => merged.peel_to_tree(),
        Err(e) if e.code() == git2::ErrorCode::NotFound => match pull {
            GitPullKind::Merge => merged_tree_without_conflicts(repo),
            GitPullKind::Rebase => repo.head().and_then(|head| head.peel_to_tree()),
        },
        Err(e) => Err(e),
    }
    .map_err(|e| format!("failed to read the tree of the stopped pull: {}", e))
}

fn merged_tree_without_conflicts(repo: &Repository) -> Result<git2::Tree<'_>, git2::Error> {
    let local = repo.head()?.peel_to_commit()?;
    let remote = repo.find_reference("MERGE_HEAD")?.peel_to_commit()?;
    let mut merged = repo.merge_commits(&local, &remote, None)?;
    let conflicts = merged.conflicts()?.collect::<Result<Vec<_>, _>>()?;
    for entry in conflicts.into_iter().filter_map(|c| c.our.or(c.their).or(c.ancestor)) {
        merged.conflict_remove(Path::new(&*String::from_utf8_lossy(&entry.path)))?;
    }
    repo.find_tree(merged.write_tree_to(repo)?)
}

fn staged_edits(
    repo: &Repository,
    step: &git2::Tree<'_>,
    resolved: &BTreeSet<String>,
) -> Result<Vec<String>, String> {
    let index = repo_index(repo)?;
    let diff = repo
        .diff_tree_to_index(Some(step), Some(&index), None)
        .map_err(|e| format!("failed to diff the index: {}", e))?;
    Ok(diff
        .deltas()
        .filter(|delta| delta.status() != git2::Delta::Conflicted)
        .map(|delta| delta_path(&delta))
        .filter(|path| !resolved.contains(path))
        .collect())
}

fn unstage_edits(vault_path: &str, step: &git2::Tree<'_>, edits: &[String]) -> Result<(), String> {
    let source = format!("--source={}", step.id());
    run_git_on_paths(vault_path, &["restore", "--staged", &source], edits)
}

fn commits_to_replay(repo: &Repository) -> Result<Vec<String>, String> {
    let apply_dir = repo.path().join("rebase-apply");
    if apply_dir.exists() {
        return commits_in_patches(&apply_dir);
    }
    let todo = repo.path().join("rebase-merge/git-rebase-todo");
    if !todo.exists() {
        return Ok(Vec::new());
    }
    Ok(read_rebase_file(&todo)?
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            matches!(words.next(), Some("pick" | "p")).then(|| words.next())?
        })
        .map(str::to_string)
        .collect())
}

// The apply backend keeps one numbered patch for each commit. `next` is the
// stopped one, and the first line of a patch is `From <commit> <date>`.
fn commits_in_patches(apply_dir: &Path) -> Result<Vec<String>, String> {
    let patch_number = |name: &str| -> Result<usize, String> {
        let file = apply_dir.join(name);
        read_rebase_file(&file)?
            .trim()
            .parse()
            .map_err(|e| format!("{}: not a patch number: {}", file.display(), e))
    };
    let (stopped, last) = (patch_number("next")?, patch_number("last")?);
    (stopped + 1..=last)
        .map(|number| {
            let patch = apply_dir.join(format!("{:04}", number));
            read_rebase_file(&patch)?
                .strip_prefix("From ")
                .and_then(|rest| rest.split_whitespace().next())
                .map(str::to_string)
                .ok_or_else(|| format!("{}: the patch names no commit", patch.display()))
        })
        .collect()
}

fn read_rebase_file(file: &Path) -> Result<String, String> {
    std::fs::read(file)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .map_err(|e| format!("failed to read {}: {}", file.display(), e))
}

fn paths_to_replay(repo: &Repository, vault_path: &str) -> Result<BTreeSet<String>, String> {
    let commits = commits_to_replay(repo)?;
    if commits.is_empty() {
        return Ok(BTreeSet::new());
    }
    let mut args = vec!["log", "--no-walk", "--format=", "--name-only", "--no-renames", "-z"];
    args.extend(commits.iter().map(String::as_str));
    let output = git_step_output(vault_path, &args)?;
    Ok(output
        .split('\0')
        .map(|path| path.trim_start_matches('\n').to_string())
        .filter(|path| !path.is_empty())
        .collect())
}

fn ensure_replay_keeps_edits(
    repo: &Repository,
    vault_path: &str,
    edits: &BTreeSet<String>,
) -> Result<(), String> {
    if edits.is_empty() {
        return Ok(());
    }
    let replayed = paths_to_replay(repo, vault_path)?;
    let blocked: Vec<&str> =
        edits.iter().filter(|path| replayed.contains(*path)).map(String::as_str).collect();
    if blocked.is_empty() {
        return Ok(());
    }
    Err(format!(
        "These notes changed after the pull started, and a commit of this pull also changes them: {}. \
         Copy your changes to a new note, undo them in the original, then finish the pull.",
        blocked.join(", ")
    ))
}

fn run_git_on_paths(vault_path: &str, args: &[&str], paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let mut args = args.to_vec();
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    run_git_step(vault_path, &args)
}

fn held_edits_file(repo: &Repository) -> PathBuf {
    repo.path().join("carbide-held-edits")
}

pub(crate) fn has_held_edits(vault_root: &Path) -> bool {
    Repository::open(vault_root).is_ok_and(|repo| held_edits_file(&repo).exists())
}

fn listed_held_edits(file: &Path) -> Result<BTreeSet<String>, String> {
    if !file.exists() {
        return Ok(BTreeSet::new());
    }
    let listed = std::fs::read_to_string(file)
        .map_err(|e| format!("failed to read {}: {}", file.display(), e))?;
    Ok(listed.split('\0').map(str::to_string).collect())
}

// `rebase --continue` refuses unstaged edits. `assume-unchanged` hides them from
// that check and leaves them on disk; git still refuses to overwrite them. The
// mark also hides them from the status, so the file lists the paths to release
// if this process stops before the rebase does.
fn hold_edits(repo: &Repository, vault_path: &str, edits: &[String]) -> Result<(), String> {
    if edits.is_empty() {
        return Ok(());
    }
    let file = held_edits_file(repo);
    let mut listed = listed_held_edits(&file)?;
    listed.extend(edits.iter().cloned());
    let listed: Vec<String> = listed.into_iter().collect();
    std::fs::write(&file, listed.join("\0"))
        .map_err(|e| format!("failed to write {}: {}", file.display(), e))?;
    run_git_on_paths(vault_path, &["update-index", "--assume-unchanged"], edits)
}

// Two status reads can release at the same time, and git fails for the one that
// does not get the index lock.
static HELD_EDITS_RELEASE: Mutex<()> = Mutex::new(());

// A git process that outlives its timeout can write the marks back until its
// rebase ends, so the list stays until then.
fn release_held_edits(repo: &Repository, vault_path: &str) -> Result<(), String> {
    let _releasing = HELD_EDITS_RELEASE.lock().unwrap_or_else(PoisonError::into_inner);
    let file = held_edits_file(repo);
    let held = listed_held_edits(&file)?;
    if held.is_empty() {
        return Ok(());
    }
    let rebase_is_over = unfinished_pull(repo) != Some(GitPullKind::Rebase);
    let mut index = repo_index(repo)?;
    let reload = |index: &mut git2::Index| {
        index.read(true).map_err(|e| format!("failed to read index: {}", e))
    };
    reload(&mut index)?;
    let tracked: Vec<String> = held
        .into_iter()
        .filter(|path| index.get_path(Path::new(path), 0).is_some())
        .collect();
    run_git_on_paths(vault_path, &["update-index", "--no-assume-unchanged"], &tracked)?;
    reload(&mut index)?;
    if !rebase_is_over {
        return Ok(());
    }
    std::fs::remove_file(&file).map_err(|e| format!("failed to remove {}: {}", file.display(), e))
}

// An edit to a note that this step resolved is part of its resolution. Every
// other edit stays on disk, outside the replayed commit.
fn continue_rebase(repo: &Repository, vault_path: &str) -> Result<(), String> {
    let resolved = resolved_paths(vault_path)?;
    let step = tree_of_the_stopped_pull(repo, GitPullKind::Rebase)?;
    let staged = staged_edits(repo, &step, &resolved)?;
    let is_resolution = |path: &String| resolved.contains(path);
    let (resolutions, unstaged): (Vec<String>, Vec<String>) =
        unstaged_edits(repo)?.into_iter().partition(is_resolution);
    let edits: BTreeSet<String> = unstaged.into_iter().chain(staged.iter().cloned()).collect();
    ensure_replay_keeps_edits(repo, vault_path, &edits)?;
    for path in &resolutions {
        ensure_no_markers(vault_path, path)?;
    }
    unstage_edits(vault_path, &step, &staged)?;
    // A new note has no index entry now, and git cannot hold a path without one.
    let edits: Vec<String> =
        unstaged_edits(repo)?.into_iter().filter(|path| !is_resolution(path)).collect();
    run_git_on_paths(vault_path, &["add", "--update"], &resolutions)?;
    let outcome = hold_edits(repo, vault_path, &edits)
        .and_then(|()| run_git_step(vault_path, &["rebase", "--continue"]));
    let released = release_held_edits(repo, vault_path);
    outcome.and(released)
}

#[tauri::command]
#[specta::specta]
pub async fn git_finish_pull(vault_path: String) -> Result<(), String> {
    crate::shared::blocking::blocking("git_finish_pull", move || {
        git_finish_pull_inner(vault_path)
    })
    .await
}

pub fn git_finish_pull_inner(vault_path: String) -> Result<(), String> {
    let repo = open_repo(&vault_path)?;
    release_held_edits(&repo, &vault_path)?;
    let pull = unfinished_pull(&repo).ok_or(NO_PULL_TO_FINISH)?;
    if has_conflicts(&repo)? {
        return Err(UNRESOLVED_CONFLICTS.to_string());
    }
    let outcome = match pull {
        GitPullKind::Merge => run_git_step(&vault_path, &["commit", "--no-edit", "--quiet"]),
        GitPullKind::Rebase => continue_rebase(&repo, &vault_path),
    };
    if has_conflicts(&repo)? {
        return Err(PULL_CONFLICTS.to_string());
    }
    outcome
}

#[tauri::command]
#[specta::specta]
pub async fn git_cancel_pull(vault_path: String) -> Result<(), String> {
    crate::shared::blocking::blocking("git_cancel_pull", move || {
        git_cancel_pull_inner(vault_path)
    })
    .await
}

pub fn git_cancel_pull_inner(vault_path: String) -> Result<(), String> {
    let repo = open_repo(&vault_path)?;
    release_held_edits(&repo, &vault_path)?;
    let pull = unfinished_pull(&repo).ok_or(NO_PULL_TO_FINISH)?;
    if let Some(path) = edits_that_cancel_loses(&repo, &vault_path, pull)?.first() {
        return Err(format!(
            "{} changed after the pull started. Finish the pull to keep that change.",
            path
        ));
    }
    let command = match pull {
        GitPullKind::Merge => "merge",
        GitPullKind::Rebase => "rebase",
    };
    run_git_step(&vault_path, &[command, "--abort"])
}

// The two aborts reset every staged file without a check. `merge --abort` keeps
// an unstaged edit or refuses, and `rebase --abort` resets every tracked file.
fn edits_that_cancel_loses(
    repo: &Repository,
    vault_path: &str,
    pull: GitPullKind,
) -> Result<Vec<String>, String> {
    let step = tree_of_the_stopped_pull(repo, pull)?;
    let mut edits = staged_edits(repo, &step, &resolved_paths(vault_path)?)?;
    if pull == GitPullKind::Rebase {
        edits.extend(unstaged_edits(repo)?);
    }
    Ok(edits)
}

#[tauri::command]
#[specta::specta]
pub async fn git_add_remote(vault_path: String, url: String) -> Result<GitRemoteResult, String> {
    crate::shared::blocking::blocking("git_add_remote", move || {
        Ok(git_add_remote_inner(vault_path, url))
    })
    .await
}

pub fn git_add_remote_inner(vault_path: String, url: String) -> GitRemoteResult {
    if !is_valid_remote_url(&url) {
        return GitRemoteResult {
            success: false,
            message: None,
            error: Some(
                "Invalid remote URL. Must start with https://, http://, or git@".to_string(),
            ),
        };
    }

    let mut cmd = git_cmd(&vault_path);
    cmd.args(["remote", "add", "origin", &url]);

    let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);
    match run_with_timeout(cmd, timeout) {
        Ok(output) => {
            if output.status.success() {
                GitRemoteResult {
                    success: true,
                    message: Some("Remote added successfully".to_string()),
                    error: None,
                }
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                if stderr.contains("already exists") {
                    GitRemoteResult {
                        success: false,
                        message: None,
                        error: Some("Remote 'origin' already exists".to_string()),
                    }
                } else {
                    GitRemoteResult {
                        success: false,
                        message: None,
                        error: Some(stderr),
                    }
                }
            }
        }
        Err(e) => GitRemoteResult {
            success: false,
            message: None,
            error: Some(format!("Failed to add remote: {}", e)),
        },
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_set_remote_url(
    vault_path: String,
    url: String,
) -> Result<GitRemoteResult, String> {
    crate::shared::blocking::blocking("git_set_remote_url", move || {
        Ok(git_set_remote_url_inner(vault_path, url))
    })
    .await
}

pub fn git_set_remote_url_inner(vault_path: String, url: String) -> GitRemoteResult {
    if !is_valid_remote_url(&url) {
        return GitRemoteResult {
            success: false,
            message: None,
            error: Some(
                "Invalid remote URL. Must start with https://, http://, or git@".to_string(),
            ),
        };
    }

    let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);

    let has_origin = {
        let cmd = git_cmd(&vault_path);
        let mut check_cmd = cmd;
        check_cmd.args(["remote", "get-url", "origin"]);
        run_with_timeout(check_cmd, timeout)
            .map(|output| output.status.success())
            .unwrap_or(false)
    };

    let mut cmd = git_cmd(&vault_path);
    if has_origin {
        cmd.args(["remote", "set-url", "origin", &url]);
    } else {
        cmd.args(["remote", "add", "origin", &url]);
    }

    match run_with_timeout(cmd, timeout) {
        Ok(output) => {
            if output.status.success() {
                GitRemoteResult {
                    success: true,
                    message: Some(if has_origin {
                        "Remote updated successfully".to_string()
                    } else {
                        "Remote added successfully".to_string()
                    }),
                    error: None,
                }
            } else {
                GitRemoteResult {
                    success: false,
                    message: None,
                    error: Some(String::from_utf8_lossy(&output.stderr).trim().to_string()),
                }
            }
        }
        Err(e) => GitRemoteResult {
            success: false,
            message: None,
            error: Some(format!("Failed to update remote: {}", e)),
        },
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_push_with_upstream(vault_path: String, branch: String) -> GitRemoteResult {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = git_cmd(&vault_path);
        cmd.args([
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=10",
            "push",
            "-u",
            "origin",
            &branch,
        ])
        .env("GIT_SSH_COMMAND", "ssh -o ConnectTimeout=10");

        let timeout = std::time::Duration::from_secs(GIT_REMOTE_TIMEOUT_SECS);
        match run_with_timeout(cmd, timeout) {
            Ok(output) => {
                if output.status.success() {
                    GitRemoteResult {
                        success: true,
                        message: Some(format!("Pushed and tracking origin/{}", branch)),
                        error: None,
                    }
                } else {
                    GitRemoteResult {
                        success: false,
                        message: None,
                        error: Some(parse_push_error(&String::from_utf8_lossy(&output.stderr))),
                    }
                }
            }
            Err(e) => GitRemoteResult {
                success: false,
                message: None,
                error: Some(e),
            },
        }
    })
    .await
    .unwrap_or_else(|e| GitRemoteResult {
        success: false,
        message: None,
        error: Some(format!("task join error: {}", e)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn init_vault(files: &[(&str, &str)]) -> (TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        for (name, content) in files {
            fs::write(dir.path().join(name), content).unwrap();
        }
        git_init_repo_inner(root.clone()).unwrap();
        (dir, root)
    }

    fn watched_board(dir: &TempDir) -> WatchedBoard {
        WatchedBoard::load(dir.path().join(".git").join("watched-board.json"))
    }

    fn head_hash(root: &str) -> String {
        let repo = open_repo(root).unwrap();
        let hash = repo.head().unwrap().peel_to_commit().unwrap().id();
        hash.to_string()
    }

    fn read(root: &str, name: &str) -> String {
        fs::read_to_string(Path::new(root).join(name)).unwrap()
    }

    // Diverge HEAD and a detached commit on the same file, then merge so libgit2
    // writes real conflict stages into the index.
    fn conflict_note(dir: &TempDir, root: &str, name: &str) {
        let repo = open_repo(root).unwrap();
        let theirs = {
            let base = repo.head().unwrap().peel_to_commit().unwrap();
            let blob = repo.blob(b"theirs\n").unwrap();
            let mut builder = repo.treebuilder(Some(&base.tree().unwrap())).unwrap();
            builder.insert(name, blob, 0o100644).unwrap();
            let tree = repo.find_tree(builder.write().unwrap()).unwrap();
            let sig = default_signature().unwrap();
            repo.commit(None, &sig, &sig, "theirs", &tree, &[&base])
                .unwrap()
        };

        fs::write(dir.path().join(name), "ours\n").unwrap();
        git_stage_and_commit_inner(
            root.to_string(),
            "ours".to_string(),
            Some(vec![name.to_string()]),
        )
        .unwrap();

        let annotated = repo.find_annotated_commit(theirs).unwrap();
        repo.merge(&[&annotated], None, None).unwrap();
        assert!(repo.status_file(Path::new(name)).unwrap().is_conflicted());
    }

    // Restore writes the working file and commits the result, so refusing is
    // the only way uncommitted work survives the call.
    #[test]
    fn restore_refuses_when_the_working_file_differs_from_head() {
        let (dir, root) = init_vault(&[("note.md", "v1\n")]);
        let first = head_hash(&root);
        fs::write(dir.path().join("note.md"), "unsaved work\n").unwrap();

        let err = git_restore_file_inner(
            &watched_board(&dir),
            root.clone(),
            "note.md".to_string(),
            first,
            None,
        )
        .unwrap_err();

        assert!(err.contains("uncommitted changes"), "{err}");
        assert_eq!(read(&root, "note.md"), "unsaved work\n");
    }

    #[test]
    fn restore_rewrites_a_clean_working_file_from_an_older_commit() {
        let (dir, root) = init_vault(&[("note.md", "v1\n")]);
        let first = head_hash(&root);
        fs::write(dir.path().join("note.md"), "v2\n").unwrap();
        git_stage_and_commit_inner(
            root.clone(),
            "v2".to_string(),
            Some(vec!["note.md".to_string()]),
        )
        .unwrap();

        git_restore_file_inner(
            &watched_board(&dir),
            root.clone(),
            "note.md".to_string(),
            first,
            None,
        )
        .unwrap();

        assert_eq!(read(&root, "note.md"), "v1\n");
    }

    #[test]
    fn board_restore_preserves_later_commits_and_the_entire_index() {
        let first_board = r#"{"nodes":[],"edges":[],"version":1}"#;
        let later_board = r#"{"nodes":[],"edges":[],"version":2}"#;
        let name = "map.canvas";
        let (dir, root) = init_vault(&[(name, first_board), ("other.md", "original")]);
        let board = watched_board(&dir);
        let first = head_hash(&root);
        fs::write(dir.path().join(name), later_board).unwrap();
        let later = git_stage_and_commit_inner(root.clone(), "later".into(), None).unwrap();
        let repo = open_repo(&root).unwrap();
        fs::write(dir.path().join("other.md"), "staged").unwrap();
        let mut index = repo_index(&repo).unwrap();
        index.add_path(Path::new("other.md")).unwrap();
        index.write().unwrap();
        let index_path = repo.path().join("index");
        let before = fs::read(&index_path).unwrap();
        fs::write(dir.path().join("other.md"), "unstaged").unwrap();

        let restore =
            |base| git_restore_file_inner(&board, root.clone(), name.into(), first.clone(), base);
        assert!(restore(None).unwrap_err().contains("checked revision"));
        assert!(restore(Some(first_board))
            .unwrap_err()
            .contains("changed on disk"));
        board
            .issue(dir.path(), "vault".into(), name.into())
            .unwrap();
        assert!(restore(Some(later_board))
            .unwrap_err()
            .contains("watch-only"));
        assert_eq!(read(&root, name), later_board);
        assert!(git_discard_all_inner(
            &board,
            root.clone(),
            Some(vec!["other.md".into(), name.into()])
        )
        .unwrap_err()
        .contains("watch-only"));
        board.revoke().unwrap();

        assert_eq!(restore(Some(later_board)).unwrap(), first);
        assert_eq!(read(&root, name), first_board);
        assert!(restore(Some(first_board))
            .unwrap_err()
            .contains("uncommitted changes"));
        assert_eq!(read(&root, "other.md"), "unstaged");
        assert_eq!(head_hash(&root), later);
        assert_eq!(fs::read(index_path).unwrap(), before);
    }

    // Nothing on disk is nothing to lose, so recovering a deleted note still
    // works.
    #[test]
    fn restore_brings_back_a_note_deleted_from_the_working_tree() {
        let (dir, root) = init_vault(&[("note.md", "v1\n")]);
        let first = head_hash(&root);
        fs::write(dir.path().join("note.md"), "v2\n").unwrap();
        git_stage_and_commit_inner(
            root.clone(),
            "v2".to_string(),
            Some(vec!["note.md".to_string()]),
        )
        .unwrap();
        fs::remove_file(dir.path().join("note.md")).unwrap();

        git_restore_file_inner(
            &watched_board(&dir),
            root.clone(),
            "note.md".to_string(),
            first,
            None,
        )
        .unwrap();

        assert_eq!(read(&root, "note.md"), "v1\n");
    }

    #[test]
    fn discard_restores_a_modified_file_without_committing() {
        let (dir, root) = init_vault(&[("note.md", "original\n")]);
        fs::write(dir.path().join("note.md"), "edited\n").unwrap();
        let before = head_hash(&root);

        git_discard_file_inner(&watched_board(&dir), root.clone(), "note.md".to_string()).unwrap();

        assert_eq!(read(&root, "note.md"), "original\n");
        assert_eq!(head_hash(&root), before);
    }

    #[test]
    fn discard_deletes_an_untracked_file() {
        let (dir, root) = init_vault(&[("note.md", "original\n")]);
        fs::write(dir.path().join("scratch.md"), "draft\n").unwrap();
        let before = head_hash(&root);

        git_discard_file_inner(&watched_board(&dir), root.clone(), "scratch.md".to_string())
            .unwrap();

        assert!(!dir.path().join("scratch.md").exists());
        assert_eq!(head_hash(&root), before);
    }

    #[test]
    fn discard_deletes_a_staged_but_never_committed_file() {
        let (dir, root) = init_vault(&[("note.md", "original\n")]);
        fs::write(dir.path().join("scratch.md"), "draft\n").unwrap();
        let repo = open_repo(&root).unwrap();
        let mut index = repo_index(&repo).unwrap();
        index.add_path(Path::new("scratch.md")).unwrap();
        index.write().unwrap();
        drop(index);
        drop(repo);

        git_discard_file_inner(&watched_board(&dir), root.clone(), "scratch.md".to_string())
            .unwrap();

        assert!(!dir.path().join("scratch.md").exists());
        let repo = open_repo(&root).unwrap();
        let index = repo_index(&repo).unwrap();
        assert!(index.get_path(Path::new("scratch.md"), 0).is_none());
    }

    #[test]
    fn discard_restores_a_deleted_file() {
        let (dir, root) = init_vault(&[("note.md", "original\n")]);
        fs::remove_file(dir.path().join("note.md")).unwrap();
        let before = head_hash(&root);

        git_discard_file_inner(&watched_board(&dir), root.clone(), "note.md".to_string()).unwrap();

        assert_eq!(read(&root, "note.md"), "original\n");
        assert_eq!(head_hash(&root), before);
    }

    #[test]
    fn discard_refuses_a_conflicted_file() {
        let (dir, root) = init_vault(&[("note.md", "base\n")]);
        conflict_note(&dir, &root, "note.md");

        let before = read(&root, "note.md");
        let err = git_discard_file_inner(&watched_board(&dir), root.clone(), "note.md".to_string())
            .unwrap_err();

        assert!(err.contains("merge conflicts"), "unexpected error: {}", err);
        assert!(before.contains("<<<<<<<"), "merge left no conflict markers");
        assert_eq!(read(&root, "note.md"), before);
    }

    #[test]
    fn discard_all_without_paths_discards_every_change() {
        let (dir, root) = init_vault(&[("a.md", "a\n"), ("b.md", "b\n")]);
        fs::write(dir.path().join("a.md"), "edited\n").unwrap();
        fs::remove_file(dir.path().join("b.md")).unwrap();
        fs::write(dir.path().join("c.md"), "new\n").unwrap();
        let before = head_hash(&root);

        let mut discarded =
            git_discard_all_inner(&watched_board(&dir), root.clone(), None).unwrap();
        discarded.sort();

        assert_eq!(discarded, vec!["a.md", "b.md", "c.md"]);
        assert_eq!(read(&root, "a.md"), "a\n");
        assert_eq!(read(&root, "b.md"), "b\n");
        assert!(!dir.path().join("c.md").exists());
        assert_eq!(head_hash(&root), before);
    }

    #[test]
    fn discard_all_with_explicit_paths_leaves_other_changes_alone() {
        let (dir, root) = init_vault(&[("a.md", "a\n"), ("b.md", "b\n")]);
        fs::write(dir.path().join("a.md"), "edited a\n").unwrap();
        fs::write(dir.path().join("b.md"), "edited b\n").unwrap();

        let discarded = git_discard_all_inner(
            &watched_board(&dir),
            root.clone(),
            Some(vec!["a.md".to_string()]),
        )
        .unwrap();

        assert_eq!(discarded, vec!["a.md"]);
        assert_eq!(read(&root, "a.md"), "a\n");
        assert_eq!(read(&root, "b.md"), "edited b\n");
    }

    #[test]
    fn discard_all_rejects_the_batch_when_any_file_is_conflicted() {
        let (dir, root) = init_vault(&[("note.md", "base\n")]);
        conflict_note(&dir, &root, "note.md");

        fs::write(dir.path().join("other.md"), "untouched\n").unwrap();

        let err = git_discard_all_inner(
            &watched_board(&dir),
            root.clone(),
            Some(vec!["other.md".to_string(), "note.md".to_string()]),
        )
        .unwrap_err();

        assert!(err.contains("merge conflicts"), "unexpected error: {}", err);
        assert!(dir.path().join("other.md").exists());
    }

    fn hunks_for<'a>(diff: &'a GitDiff, file_path: &str) -> Vec<&'a GitDiffHunk> {
        diff.hunks
            .iter()
            .filter(|h| h.file_path == file_path)
            .collect()
    }

    #[test]
    fn single_file_diff_still_attributes_every_hunk_to_the_requested_path() {
        let (dir, root) = init_vault(&[("note.md", "one\ntwo\nthree\n")]);
        fs::write(dir.path().join("note.md"), "one\nedited\nthree\n").unwrap();

        let diff = git_diff_working(&root, Some("note.md"), None).unwrap();

        assert!(!diff.hunks.is_empty());
        assert!(diff.hunks.iter().all(|h| h.file_path == "note.md"));
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
    }

    #[test]
    fn two_modified_files_with_identical_hunk_headers_are_not_merged() {
        // Both files are single-line, changed at line 1 — the unified diff
        // hunk header ("@@ -1 +1 @@") depends only on line position/count,
        // not content, so it collides regardless of what the lines say.
        let (dir, root) = init_vault(&[("a.md", "one\n"), ("b.md", "two\n")]);
        fs::write(dir.path().join("a.md"), "alpha\n").unwrap();
        fs::write(dir.path().join("b.md"), "bravo\n").unwrap();

        let diff = git_diff_working(&root, None, None).unwrap();

        let a_hunks = hunks_for(&diff, "a.md");
        let b_hunks = hunks_for(&diff, "b.md");
        assert_eq!(a_hunks.len(), 1, "expected exactly one hunk for a.md");
        assert_eq!(b_hunks.len(), 1, "expected exactly one hunk for b.md");
        assert_eq!(
            a_hunks[0].header, b_hunks[0].header,
            "precondition: the two files' hunk headers must collide for this test to be meaningful"
        );
        assert!(a_hunks[0].lines.iter().any(|l| l.content.contains("alpha")));
        assert!(!a_hunks[0].lines.iter().any(|l| l.content.contains("bravo")));
        assert!(b_hunks[0].lines.iter().any(|l| l.content.contains("bravo")));
        assert!(!b_hunks[0].lines.iter().any(|l| l.content.contains("alpha")));
    }

    #[test]
    fn deleted_file_hunk_is_attributed_by_its_old_path() {
        let (dir, root) = init_vault(&[("gone.md", "will be deleted\n")]);
        fs::remove_file(dir.path().join("gone.md")).unwrap();

        let diff = git_diff_working(&root, None, None).unwrap();

        assert!(!diff.hunks.is_empty());
        assert!(diff.hunks.iter().all(|h| h.file_path == "gone.md"));
    }

    #[test]
    fn consecutive_binary_files_are_not_merged() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        fs::write(dir.path().join("a.bin"), [0u8, 1, 2, 3, 0, 4]).unwrap();
        fs::write(dir.path().join("b.bin"), [5u8, 6, 7, 8, 0, 9]).unwrap();
        git_init_repo_inner(root.clone()).unwrap();

        fs::write(dir.path().join("a.bin"), [9u8, 8, 7, 6, 0, 5]).unwrap();
        fs::write(dir.path().join("b.bin"), [1u8, 2, 3, 4, 0, 9]).unwrap();

        let diff = git_diff_working(&root, None, None).unwrap();

        let binary_hunks: Vec<&GitDiffHunk> = diff
            .hunks
            .iter()
            .filter(|h| h.header == "[Binary file]")
            .collect();
        let mut paths: Vec<&str> = binary_hunks.iter().map(|h| h.file_path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(paths, vec!["a.bin", "b.bin"]);
    }

    #[test]
    fn commit_range_diff_attributes_hunks_per_file() {
        let (dir, root) = init_vault(&[("a.md", "a\n"), ("b.md", "b\n")]);
        let commit_a = head_hash(&root);
        fs::write(dir.path().join("a.md"), "a edited\n").unwrap();
        fs::write(dir.path().join("b.md"), "b edited\n").unwrap();
        let commit_b_hash =
            git_stage_and_commit_inner(root.clone(), "edit both".to_string(), None).unwrap();

        let diff = git_diff_inner(root.clone(), commit_a, commit_b_hash, None).unwrap();

        assert_eq!(hunks_for(&diff, "a.md").len(), 1);
        assert_eq!(hunks_for(&diff, "b.md").len(), 1);
    }

    // The load-bearing invariant behind D2-1: a checkpoint-anchored diff must
    // stay correct even when a commit unrelated to the turn (e.g. the
    // autocommit reactor) lands on HEAD between the checkpoint and the
    // end-of-turn read. Anchoring to HEAD implicitly would silently truncate
    // the diff the moment that race fires; anchoring to an explicit base_ref
    // does not.
    #[test]
    fn base_ref_anchors_diff_through_an_intervening_commit() {
        let (dir, root) = init_vault(&[("note.md", "start\n")]);
        let checkpoint_sha = head_hash(&root);

        fs::write(dir.path().join("note.md"), "start\nturn edit\n").unwrap();

        // Simulates the autocommit reactor racing the agent turn and
        // committing the very file the turn just wrote.
        git_stage_and_commit_inner(
            root.clone(),
            "Checkpoint: autocommit note.md".to_string(),
            Some(vec!["note.md".to_string()]),
        )
        .unwrap();

        let default_diff = git_diff_working(&root, None, None).unwrap();
        assert!(
            hunks_for(&default_diff, "note.md").is_empty(),
            "demonstrates the hazard: an unanchored diff loses the turn's \
             edit once an unrelated commit absorbs it into HEAD"
        );

        let anchored_diff = git_diff_working(&root, None, Some(&checkpoint_sha)).unwrap();
        let note_hunks = hunks_for(&anchored_diff, "note.md");
        assert!(
            !note_hunks.is_empty(),
            "anchoring to the checkpoint sha must still see the turn's edit"
        );
        assert!(note_hunks
            .iter()
            .any(|h| h.lines.iter().any(|l| l.content.contains("turn edit"))));
    }

    fn head_tree_paths(root: &str) -> Vec<String> {
        let repo = open_repo(root).unwrap();
        let tree = repo.head().unwrap().peel_to_commit().unwrap().tree().unwrap();
        let mut paths = Vec::new();
        tree.walk(git2::TreeWalkMode::PreOrder, |_, entry| {
            if let Some(name) = entry.name() {
                paths.push(name.to_string());
            }
            git2::TreeWalkResult::Ok
        })
        .unwrap();
        paths
    }

    // W-A: the reactor queues "a.md", the user renames it inside the 5 s debounce
    // window, and the queued path now points at nothing. Resolving that as a
    // deletion is what staged a removal under an "Update:" message.
    #[test]
    fn auto_commit_skips_a_queued_path_whose_file_was_renamed_away() {
        let (dir, root) = init_vault(&[("a.md", "one\n")]);
        let before = head_hash(&root);

        fs::rename(dir.path().join("a.md"), dir.path().join("b.md")).unwrap();

        let err = git_auto_commit_inner(
            root.clone(),
            "Update: a (ts)".to_string(),
            Some(vec!["a.md".to_string()]),
        )
        .unwrap_err();

        assert_eq!(err, "nothing to commit");
        assert_eq!(head_hash(&root), before);
        assert!(
            head_tree_paths(&root).contains(&"a.md".to_string()),
            "autocommit must not stage a deletion for a path that merely went stale"
        );
    }

    #[test]
    fn stage_and_commit_removes_an_absent_path_when_deletion_is_intended() {
        let (dir, root) = init_vault(&[("a.md", "one\n"), ("keep.md", "keep\n")]);

        fs::remove_file(dir.path().join("a.md")).unwrap();

        git_stage_and_commit_inner(
            root.clone(),
            "Delete: a".to_string(),
            Some(vec!["a.md".to_string()]),
        )
        .unwrap();

        let paths = head_tree_paths(&root);
        assert!(!paths.contains(&"a.md".to_string()));
        assert!(paths.contains(&"keep.md".to_string()));
    }

    // W-D: `repo.commit(Some("HEAD"), ..)` force-updates the ref, so a second
    // window's commit silently orphans the first. The CAS must refuse instead.
    #[test]
    fn commit_refuses_to_move_head_from_an_unexpected_oid() {
        let (dir, root) = init_vault(&[("a.md", "one\n")]);
        let stale_head = head_hash(&root);

        fs::write(dir.path().join("a.md"), "two\n").unwrap();
        git_stage_and_commit_inner(
            root.clone(),
            "other window".to_string(),
            Some(vec!["a.md".to_string()]),
        )
        .unwrap();
        let other_window_head = head_hash(&root);
        assert_ne!(other_window_head, stale_head);

        let repo = open_repo(&root).unwrap();
        let mut index = repo_index(&repo).unwrap();
        fs::write(dir.path().join("a.md"), "three\n").unwrap();
        stage_selected_files(&mut index, &root, &["a.md".to_string()], false).unwrap();
        let (_, tree) = write_index_tree(&repo, &mut index).unwrap();
        let stale_parent = repo
            .find_commit(git2::Oid::from_str(&stale_head).unwrap())
            .unwrap();

        let err = commit_tree(
            &repo,
            "racing commit",
            &tree,
            Some(&stale_parent),
            Some(stale_parent.id()),
        )
        .unwrap_err();

        assert_eq!(err, CONCURRENT_COMMIT_ERROR);
        assert_eq!(
            head_hash(&root),
            other_window_head,
            "the other window's commit must still be HEAD"
        );
    }

    #[test]
    fn concurrent_commits_chain_instead_of_orphaning() {
        let (dir, root) = init_vault(&[("a.md", "one\n"), ("b.md", "one\n")]);

        fs::write(dir.path().join("a.md"), "two\n").unwrap();
        let first = git_auto_commit_inner(
            root.clone(),
            "Update: a".to_string(),
            Some(vec!["a.md".to_string()]),
        )
        .unwrap();

        fs::write(dir.path().join("b.md"), "two\n").unwrap();
        let second = git_auto_commit_inner(
            root.clone(),
            "Update: b".to_string(),
            Some(vec!["b.md".to_string()]),
        )
        .unwrap();

        let repo = open_repo(&root).unwrap();
        let second_commit = repo.find_commit(git2::Oid::from_str(&second).unwrap()).unwrap();
        assert_eq!(second_commit.parent(0).unwrap().id().to_string(), first);
        assert_eq!(head_hash(&root), second);
    }

    fn commit_file(dir: &TempDir, root: &str, name: &str, content: &str, message: &str) -> String {
        fs::write(dir.path().join(name), content).unwrap();
        git_stage_and_commit_inner(root.to_string(), message.to_string(), None).unwrap()
    }

    fn rename_and_commit(dir: &TempDir, root: &str, from: &str, to: &str) -> String {
        fs::rename(dir.path().join(from), dir.path().join(to)).unwrap();
        git_stage_and_commit_inner(root.to_string(), format!("rename {from} to {to}"), None)
            .unwrap()
    }

    fn history_messages(root: &str, path: &str, limit: usize) -> Vec<String> {
        collect_file_history(root, path, limit)
            .unwrap()
            .into_iter()
            .map(|c| c.message.trim().to_string())
            .collect()
    }

    fn renamed_note_vault() -> (TempDir, String, String, String) {
        let (dir, root) = init_vault(&[("old.md", "v1\n")]);
        let pre_rename = commit_file(&dir, &root, "old.md", "v2\n", "edit old");
        let rename = rename_and_commit(&dir, &root, "old.md", "new.md");
        commit_file(&dir, &root, "new.md", "v3\n", "edit new");
        (dir, root, pre_rename, rename)
    }

    #[test]
    fn file_history_returns_only_commits_touching_the_path_newest_first() {
        let (dir, root) = init_vault(&[("a.md", "a1\n"), ("b.md", "b1\n")]);
        commit_file(&dir, &root, "a.md", "a2\n", "a2");
        commit_file(&dir, &root, "b.md", "b2\n", "b2");
        commit_file(&dir, &root, "a.md", "a3\n", "a3");

        let messages = history_messages(&root, "a.md", 10);

        assert_eq!(messages.len(), 3, "{messages:?}");
        assert_eq!(messages[0], "a3");
        assert_eq!(messages[1], "a2");
        assert!(!messages.contains(&"b2".to_string()));
    }

    #[test]
    fn file_history_is_capped_at_limit() {
        let (dir, root) = init_vault(&[("a.md", "a1\n")]);
        commit_file(&dir, &root, "a.md", "a2\n", "a2");
        commit_file(&dir, &root, "a.md", "a3\n", "a3");

        let messages = history_messages(&root, "a.md", 2);

        assert_eq!(messages, vec!["a3".to_string(), "a2".to_string()]);
    }

    #[test]
    fn file_history_follows_a_rename_back_to_the_old_path() {
        let (_dir, root, _pre_rename, _rename) = renamed_note_vault();

        let messages = history_messages(&root, "new.md", 10);

        assert_eq!(messages.len(), 4, "{messages:?}");
        assert_eq!(messages[0], "edit new");
        assert_eq!(messages[1], "rename old.md to new.md");
        assert_eq!(messages[2], "edit old");
    }

    #[test]
    fn path_at_ref_resolves_through_a_rename_to_the_old_name() {
        let (_dir, root, pre_rename, rename) = renamed_note_vault();
        let repo = open_repo(&root).unwrap();

        assert_eq!(path_at_ref(&repo, "new.md", &pre_rename).unwrap(), "old.md");
        assert_eq!(path_at_ref(&repo, "new.md", &rename).unwrap(), "new.md");
    }

    #[test]
    fn path_at_ref_is_unchanged_when_never_renamed() {
        let (dir, root) = init_vault(&[("a.md", "a1\n")]);
        let first = head_hash(&root);
        commit_file(&dir, &root, "a.md", "a2\n", "a2");
        let repo = open_repo(&root).unwrap();

        assert_eq!(path_at_ref(&repo, "a.md", &first).unwrap(), "a.md");
    }

    #[test]
    fn show_file_following_renames_reads_old_content_at_pre_rename_ref() {
        let (_dir, root, pre_rename, _rename) = renamed_note_vault();

        let content = git_show_file_following_renames(&root, "new.md", &pre_rename).unwrap();

        assert_eq!(content, "v2\n");
    }

    #[test]
    fn show_file_following_renames_reports_unknown_ref_as_error() {
        let (_dir, root) = init_vault(&[("a.md", "a1\n")]);

        let err = git_show_file_following_renames(&root, "a.md", "no-such-ref").unwrap_err();

        assert!(err.contains("failed to find commit"), "{err}");
    }

    #[test]
    fn checkpoint_commits_everything_with_the_checkpoint_prefix_and_tags_it() {
        let (dir, root) = init_vault(&[("a.md", "a1\n")]);
        fs::write(dir.path().join("a.md"), "dirty\n").unwrap();
        fs::write(dir.path().join("untracked.md"), "new\n").unwrap();

        let outcome = git_create_checkpoint_inner(root.clone(), "agent: before edit").unwrap();

        let CheckpointOutcome::Created { sha, tag_warning } = outcome else {
            panic!("expected a created checkpoint, got {outcome:?}");
        };
        assert_eq!(tag_warning, None);
        assert_eq!(head_hash(&root), sha);
        let repo = open_repo(&root).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.message().unwrap(), "Checkpoint: agent: before edit");
        assert!(head.tree().unwrap().get_path(Path::new("untracked.md")).is_ok());
        let tags = repo.tag_names(Some("checkpoint-agent-before-edit-*")).unwrap();
        assert_eq!(tags.len(), 1);
    }

    #[test]
    fn checkpoint_reports_nothing_to_checkpoint_on_a_clean_tree() {
        let (_dir, root) = init_vault(&[("a.md", "a1\n")]);
        let before = head_hash(&root);

        let outcome = git_create_checkpoint_inner(root.clone(), "agent: noop").unwrap();

        assert_eq!(outcome, CheckpointOutcome::NothingToCheckpoint);
        assert_eq!(head_hash(&root), before);
    }

    #[test]
    fn checkpoint_tag_name_is_slugged_from_the_description() {
        assert_eq!(
            checkpoint_tag_name("Agent: Before Edit!!", 42),
            "checkpoint-agent-before-edit-42"
        );
        assert_eq!(checkpoint_tag_name("   ", 7), "checkpoint-checkpoint-7");
        let long = "x".repeat(60);
        assert_eq!(
            checkpoint_tag_name(&long, 1),
            format!("checkpoint-{}-1", "x".repeat(40))
        );
    }
}
