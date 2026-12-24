//! Shared mutation/read operations for MCP and CLI surfaces.
//!
//! ## Index consistency policy: writes-complete-first, reads-fall-back
//!
//! Any mutation that affects link targets (rename, move, ...) follows this
//! contract:
//!
//! 1. Apply the filesystem mutation first — the source of truth is the disk,
//!    not the index.
//! 2. Before consulting the index for backlink sources, `index_upsert` the
//!    *new* path so a stale index entry does not silently mask a real source.
//!    See [`repair_links_for`].
//! 3. The link-rewrite pass reads every backlink source file fresh and writes
//!    it back atomically — index drift between the upsert and the rewrite is
//!    tolerated because the disk-side data is what we operate on.
//!
//! This policy is the canonical mitigation for the index-staleness failure
//! mode that drives 1.6 (link resolution misses), 2.4 (backlink repair gaps),
//! and 6.1 (suspected blocking reindex on `create_note`). New shared ops that
//! depend on the index for write decisions should follow the same pattern
//! rather than blocking on a full reindex.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

use crate::features::canvas::board_links::{is_board, rewrite_vault_boards};
use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::notes::edit_operation::{replacement_operations, NativeEditOperation};
use crate::features::notes::service::{
    self as notes_service, safe_vault_abs, MoveItem, MoveItemsArgs,
    NoteCreateArgs, NoteDeleteArgs, NoteMeta, NoteRenameArgs,
};
use crate::features::notes::trash;
use crate::features::search::db::{self as search_db, CachedNoteMeta};
use crate::features::search::hybrid;
use crate::features::search::link_rewrite::{self, LinkMoves};
use crate::features::search::model::{HybridSearchHit, SearchScope};
use crate::features::search::service as search_service;
use crate::features::search::service::SearchQueryInput;
use crate::features::search::text_extractor::{classify_file, FileCategory};
use crate::features::vault::service as vault_service;
use crate::features::watcher::service::{self as watcher_service, VaultFsEvent};
use crate::shared::note_lock::{lock_every_note, lock_note};
use crate::shared::vault_ignore::{load_vault_ignore_matcher, VaultIgnoreMatcher};
use crate::shared::{io_utils, storage};

#[derive(Debug)]
pub enum OpError {
    NotFound(String),
    BadRequest(String),
    Conflict(String),
    Internal(String),
}

/// Canonical description for a `vault_id` property that a tool can resolve from
/// the active vault when omitted. Kept as a single constant so every tool that
/// promises the fallback uses identical wording (asserted by the schema
/// consistency test).
pub const VAULT_ID_OPTIONAL_DESC: &str = "Optional. Vault identifier. Omit it to use the vault of this session, or the vault that is open in the app. list_vaults gives the identifiers.";

pub(crate) const NO_VAULT: &str =
    "No vault_id provided and no active vault is set; pass vault_id or open a vault first.";

/// Resolve an optional `vault_id` argument to a concrete vault id, falling back
/// to the active vault when the argument is absent or empty. Errors with a
/// clear message when neither is available, instead of a cryptic serde error.
pub fn resolve_vault_id(app: &AppHandle, vault_id: Option<String>) -> Result<String, OpError> {
    match vault_id.filter(|v| !v.trim().is_empty()) {
        Some(id) => Ok(id),
        None => {
            get_active_vault_id(app)?.ok_or_else(|| OpError::BadRequest(NO_VAULT.into()))
        }
    }
}

pub(crate) fn ensure_visible_path(path: &str) -> Result<(), OpError> {
    let hidden = Path::new(path).components().find_map(|component| match component {
        Component::Normal(name) => name.to_str().filter(|name| name.starts_with('.')),
        _ => None,
    });
    match hidden {
        Some(segment) => Err(OpError::BadRequest(format!(
            "cannot use \"{path}\": the segment \"{segment}\" starts with a dot. Note tools do not open hidden files or folders."
        ))),
        None => Ok(()),
    }
}

pub(crate) fn ensure_note_path(path: &str) -> Result<(), OpError> {
    ensure_visible_path(path)?;
    if classify_file(Path::new(path)) != FileCategory::Markdown {
        return Err(OpError::BadRequest(format!(
            "cannot use \"{path}\": the file is not a note. A note path ends in .md."
        )));
    }
    Ok(())
}

pub(crate) fn resolve_note_abs(root: &Path, path: &str) -> Result<PathBuf, OpError> {
    ensure_note_path(path)?;
    resolve_visible_abs(root, path)
}

fn resolve_visible_abs(root: &Path, path: &str) -> Result<PathBuf, OpError> {
    ensure_visible_path(path)?;
    let abs = safe_vault_abs(root, path).map_err(OpError::BadRequest)?;
    let root = notes_service::canonical_vault_root(root).map_err(OpError::BadRequest)?;
    match hidden_target_segment(&root, &abs) {
        Ok(None) => Ok(abs),
        Ok(Some(segment)) => Err(OpError::BadRequest(format!(
            "cannot use \"{path}\": it goes through a link to \"{segment}\", which starts with a dot. Note tools do not open hidden files or folders."
        ))),
        Err(BrokenLink) => Err(OpError::BadRequest(format!(
            "cannot use \"{path}\": it goes through a link to a file or folder that does not exist."
        ))),
    }
}

struct BrokenLink;

/// The hidden segment that `abs` leads to when each link in it is followed. The
/// folders that the vault and the target share do not count, because the vault
/// itself can be below a hidden folder.
fn hidden_target_segment(canonical_root: &Path, abs: &Path) -> Result<Option<String>, BrokenLink> {
    let target = nearest_real_path(abs)?;
    let shared = canonical_root
        .components()
        .zip(target.components())
        .take_while(|(a, b)| a == b)
        .count();
    Ok(target
        .components()
        .skip(shared)
        .map(|segment| segment.as_os_str().to_string_lossy())
        .find(|segment| segment.starts_with('.'))
        .map(|segment| segment.into_owned()))
}

/// The path of a new note does not exist yet, so its nearest folder counts.
fn nearest_real_path(abs: &Path) -> Result<PathBuf, BrokenLink> {
    for path in abs.ancestors() {
        if let Ok(real) = path.canonicalize() {
            return Ok(real);
        }
        if path.symlink_metadata().is_ok() {
            return Err(BrokenLink);
        }
    }
    Ok(abs.to_path_buf())
}

fn leads_to_visible(canonical_root: &Path, abs: &Path) -> bool {
    matches!(hidden_target_segment(canonical_root, abs), Ok(None))
}

pub(crate) fn ensure_move_paths(
    root: &Path,
    path: &str,
    to: &str,
    is_folder: bool,
) -> Result<(), OpError> {
    resolve_visible_abs(root, to)?;
    if is_folder {
        resolve_visible_abs(root, path)?;
    } else {
        resolve_note_abs(root, path)?;
    }
    Ok(())
}

pub(crate) fn note_meta_in(root: &Path, path: &str) -> Result<NoteMeta, OpError> {
    resolve_note_abs(root, path)?;
    notes_service::build_note_meta(root, path, None).map_err(OpError::Internal)
}

fn resolve_note_path(app: &AppHandle, vault_id: &str, path: &str) -> Result<PathBuf, OpError> {
    let root = storage::vault_path(app, vault_id).map_err(OpError::Internal)?;
    resolve_note_abs(&root, path)
}

// --- Shared arg structs ---

#[derive(Default, Serialize, Deserialize)]
pub struct VaultPathArgs {
    pub vault_id: String,
    pub path: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct VaultIdArgs {
    pub vault_id: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct ListNotesArgs {
    pub vault_id: String,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

#[derive(Serialize)]
pub struct PaginatedResponse<T: Serialize> {
    pub items: Vec<T>,
    pub total: usize,
    pub limit: usize,
    pub offset: usize,
}

#[derive(Deserialize)]
pub struct SearchArgs {
    pub vault_id: String,
    pub query: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
pub struct CreateNoteArgs {
    pub vault_id: String,
    pub path: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub overwrite: bool,
    #[serde(default)]
    pub expected_mtime: Option<i64>,
}

#[derive(Default, Serialize, Deserialize)]
pub struct WriteNoteArgs {
    pub vault_id: String,
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub expected_mtime: Option<i64>,
}

#[derive(Deserialize)]
pub struct RenameArgs {
    pub vault_id: String,
    pub path: String,
    pub new_path: String,
}

#[derive(Deserialize)]
pub struct MoveArgs {
    pub vault_id: String,
    pub path: String,
    pub to: String,
}

#[derive(Deserialize)]
pub struct NotesForTagArgs {
    pub vault_id: String,
    pub tag: String,
}

// --- Service wrappers ---

pub struct NoteText {
    pub content: String,
    pub mtime_ms: i64,
}

pub fn read_note(app: &AppHandle, vault_id: &str, path: &str) -> Result<NoteText, OpError> {
    read_note_at(&resolve_note_path(app, vault_id, path)?)
}

/// Takes the time before the text: if a different program writes the note
/// between the two, the time is too old and the next change is refused.
pub(crate) fn read_note_at(abs: &Path) -> Result<NoteText, OpError> {
    let _lock = lock_note(abs);
    let mtime_ms = note_mtime(abs)?;
    let content = read_existing(abs)?;
    Ok(NoteText { content, mtime_ms })
}

fn note_mtime(abs: &Path) -> Result<i64, OpError> {
    notes_service::file_meta(abs)
        .map(|(mtime_ms, _, _)| mtime_ms)
        .map_err(|e| OpError::NotFound(format!("Failed to read note: {e}")))
}

fn read_existing(abs: &Path) -> Result<String, OpError> {
    std::fs::read_to_string(abs)
        .map_err(|e| OpError::NotFound(format!("Failed to read note: {}", e)))
}

pub(crate) fn ensure_unchanged(
    path: &str,
    expected_mtime: Option<i64>,
    current_mtime: i64,
) -> Result<(), OpError> {
    match expected_mtime {
        Some(expected) if expected != current_mtime => Err(OpError::Conflict(format!(
            "cannot change \"{path}\": the note changed after you read it (expected_mtime {expected}, current mtime {current_mtime}). Nothing was written. Call read_note to get the current text, then make the change again."
        ))),
        _ => Ok(()),
    }
}

/// The changes that the note tools make in one vault. Each change goes through
/// `change`, which holds the note lock over the check, the read and the write,
/// and calls `index` when the lock is free.
pub(crate) struct NoteChanges<Index: Fn(&str)> {
    pub root: PathBuf,
    pub trash_root: PathBuf,
    pub index: Index,
}

fn note_changes<'a>(
    app: &'a AppHandle,
    vault_id: &'a str,
) -> Result<NoteChanges<impl Fn(&str) + 'a>, OpError> {
    let (root, trash_root) =
        notes_service::vault_and_trash_roots(app, vault_id).map_err(OpError::Internal)?;
    Ok(NoteChanges {
        root,
        trash_root,
        index: move |path: &str| index_note(app, vault_id, path),
    })
}

pub(crate) fn index_note(app: &AppHandle, vault_id: &str, path: &str) {
    let (app, vault_id, note) = (app.clone(), vault_id.to_string(), path.to_string());
    index_in_time(path, move || search_service::index_upsert_note_inner(app, vault_id, note));
}

/// The writer thread of the index does nothing else while it loads a model, and
/// a first download takes minutes.
const INDEX_WAIT: Duration = Duration::from_secs(2);

/// The write is complete at this point, so the tool answers also when the index
/// is late or fails. A late update continues after the wait. An update reads the
/// note when it runs, and one thread runs them all, so the last update of a note
/// gives its present text in whatever order the updates arrive. The next sync of
/// the vault repairs a failed update.
pub(crate) fn index_in_time(
    path: &str,
    index: impl FnOnce() -> Result<(), String> + Send + 'static,
) {
    if let Err(error) = search_service::run_with_deadline(INDEX_WAIT, index) {
        log::warn!("{path} is written, but its index update is late or failed: {error}");
    }
}

/// Updates the notes one after the other, and waits while they go on. When one
/// update is late, the others continue after the wait. The moved notes do not
/// need the index for their repair, but a queued update of a different note can
/// hold a link that the index does not show yet.
pub(crate) fn index_each_in_time(
    paths: Vec<String>,
    index: impl Fn(&str) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let count = paths.len();
    let (done, on_done) = mpsc::channel();
    std::thread::spawn(move || {
        for path in paths {
            if let Err(error) = index(&path) {
                log::warn!("{path} is moved, but its index update failed: {error}");
            }
            let _ = done.send(());
        }
    });
    for _ in 0..count {
        on_done.recv_timeout(INDEX_WAIT).map_err(|_| {
            "the search index is late: a note that changed a short time before the move can keep its old link. Search for the old name to find it.".to_string()
        })?;
    }
    Ok(())
}

impl<Index: Fn(&str)> NoteChanges<Index> {
    pub(crate) fn change<T>(
        &self,
        path: &str,
        expected_mtime: Option<i64>,
        apply: impl FnOnce(&Path) -> Result<T, OpError>,
    ) -> Result<T, OpError> {
        let abs = resolve_note_abs(&self.root, path)?;
        let lock = lock_note(&abs);
        if expected_mtime.is_some() {
            ensure_unchanged(path, expected_mtime, note_mtime(&abs)?)?;
        }
        let result = apply(&abs)?;
        drop(lock);
        (self.index)(path);
        Ok(result)
    }

    pub(crate) fn replace(
        &self,
        path: &str,
        content: &str,
        expected_mtime: Option<i64>,
    ) -> Result<i64, OpError> {
        self.change(path, expected_mtime, |abs| {
            if !abs.exists() {
                return Err(OpError::NotFound("note not found".into()));
            }
            self.write_over(abs, path, content)
        })
    }

    /// Replaces a note only when `check` accepts its current text.
    pub(crate) fn replace_checked(
        &self,
        path: &str,
        content: &str,
        check: impl FnOnce(&str) -> Result<(), OpError>,
    ) -> Result<i64, OpError> {
        self.change(path, None, |abs| {
            check(&read_existing(abs)?)?;
            self.write_over(abs, path, content)
        })
    }

    pub(crate) fn create_or_overwrite(
        &self,
        args: &CreateNoteArgs,
        create: impl FnOnce() -> Result<NoteMeta, OpError>,
    ) -> Result<CreateResult, OpError> {
        self.change(&args.path, args.expected_mtime, |abs| {
            if !abs.exists() {
                return create().map(CreateResult::Created);
            }
            if !args.overwrite {
                return Err(OpError::Conflict("note already exists".into()));
            }
            Ok(CreateResult::Overwritten {
                path: args.path.clone(),
                mtime_ms: self.write_over(abs, &args.path, &args.content)?,
            })
        })
    }

    pub(crate) fn append(
        &self,
        path: &str,
        content: &str,
        expected_mtime: Option<i64>,
    ) -> Result<i64, OpError> {
        self.change(path, expected_mtime, |abs| {
            let mut new_content = read_existing(abs)?;
            if !new_content.ends_with('\n') && !new_content.is_empty() {
                new_content.push('\n');
            }
            new_content.push_str(content);
            write_text(abs, &new_content)
        })
    }

    pub(crate) fn prepend(
        &self,
        path: &str,
        content: &str,
        expected_mtime: Option<i64>,
    ) -> Result<i64, OpError> {
        self.change(path, expected_mtime, |abs| {
            write_text(abs, &prepend_after_frontmatter(&read_existing(abs)?, content))
        })
    }

    pub(crate) fn edit(&self, args: &NoteEdit) -> Result<AppliedEdit, OpError> {
        let NoteEdit { path, old_string, new_string, replace_all, expected_mtime } = *args;
        self.change(path, expected_mtime, |abs| {
            let existing = read_existing(abs)?;
            let replacements = if replace_all {
                existing.matches(old_string).count().max(1)
            } else {
                1
            };
            let updated = apply_edit(&existing, old_string, new_string, replace_all)?;
            let operations =
                replacement_operations(path, &existing, old_string, new_string, replace_all)
                    .map_err(OpError::BadRequest)?;
            let mtime_ms = self.write_over(abs, path, &updated)?;
            Ok(AppliedEdit { replacements, operations, mtime_ms })
        })
    }

    pub(crate) fn ensure_frontmatter(&self, path: &str) -> Result<(), OpError> {
        self.change(path, None, add_missing_frontmatter)
    }

    /// Writes text that removes old text. The old text goes to the trash first,
    /// so that the user can get it back.
    fn write_over(&self, abs: &Path, path: &str, content: &str) -> Result<i64, OpError> {
        let current = std::fs::read(abs).map_err(|e| {
            OpError::Internal(format!("cannot change {path}: cannot read the current text: {e}"))
        })?;
        if current != content.as_bytes() {
            trash::copy_to_trash(&self.trash_root, abs, path, storage::now_ms())
                .map_err(OpError::Internal)?;
        }
        write_text(abs, content)
    }
}

fn write_text(abs: &Path, content: &str) -> Result<i64, OpError> {
    io_utils::atomic_write(abs, content.as_bytes()).map_err(OpError::Internal)?;
    note_mtime(abs)
}

pub fn write_note(app: &AppHandle, args: &WriteNoteArgs) -> Result<i64, OpError> {
    note_changes(app, &args.vault_id)?.replace(&args.path, &args.content, args.expected_mtime)
}

pub fn replace_note(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
    content: &str,
    check: impl FnOnce(&str) -> Result<(), OpError>,
) -> Result<i64, OpError> {
    note_changes(app, vault_id)?.replace_checked(path, content, check)
}

pub fn append_to_note(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
    content: &str,
    expected_mtime: Option<i64>,
) -> Result<i64, OpError> {
    note_changes(app, vault_id)?.append(path, content, expected_mtime)
}

pub fn prepend_to_note(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
    content: &str,
    expected_mtime: Option<i64>,
) -> Result<i64, OpError> {
    note_changes(app, vault_id)?.prepend(path, content, expected_mtime)
}

pub(crate) fn prepend_after_frontmatter(existing: &str, content: &str) -> String {
    let (head, body) = existing.split_at(find_frontmatter_end(existing).unwrap_or(0));
    let mut result = String::with_capacity(existing.len() + content.len() + 2);
    result.push_str(head);
    if !head.is_empty() && !head.ends_with('\n') {
        result.push('\n');
    }
    result.push_str(content);
    if !content.ends_with('\n') {
        result.push('\n');
    }
    result.push_str(body);
    result
}

pub enum CreateResult {
    Created(NoteMeta),
    Overwritten { path: String, mtime_ms: i64 },
}

pub fn create_note(app: &AppHandle, args: &CreateNoteArgs) -> Result<CreateResult, OpError> {
    let create = || {
        notes_service::create_note_inner(
            NoteCreateArgs {
                vault_id: args.vault_id.clone(),
                note_path: args.path.clone(),
                initial_markdown: args.content.clone(),
            },
            app.clone(),
        )
        .map_err(OpError::Internal)
    };
    note_changes(app, &args.vault_id)?.create_or_overwrite(args, create)
}

/// Apply a unique-match string edit, mirroring the standard Edit contract:
/// `old_string` must occur exactly once unless `replace_all` is set. Pure and
/// side-effect free so the match semantics can be unit tested without a vault.
pub fn apply_edit(
    content: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> Result<String, OpError> {
    if old_string.is_empty() {
        return Err(OpError::BadRequest("old_string must not be empty".into()));
    }
    if old_string == new_string {
        return Err(OpError::BadRequest(
            "old_string and new_string are identical; nothing to change".into(),
        ));
    }

    let count = content.matches(old_string).count();
    if count == 0 {
        return Err(OpError::NotFound(describe_missing_old_string(
            content, old_string,
        )));
    }
    if count > 1 && !replace_all {
        return Err(OpError::BadRequest(format!(
            "old_string is not unique ({count} matches, at {}); add surrounding context to disambiguate or set replace_all=true",
            describe_match_lines(content, old_string)
        )));
    }

    let updated = if replace_all {
        content.replace(old_string, new_string)
    } else {
        content.replacen(old_string, new_string, 1)
    };
    Ok(updated)
}

/// Ordered so that each rung includes the ones above it, and so that line
/// endings are normalized before anything line-wise — otherwise a CRLF note
/// masks a trailing-space difference and gets misdiagnosed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EditDrift {
    LineEndings,
    TrailingWhitespace,
    Indentation,
    Punctuation,
}

const DRIFT_LADDER: [EditDrift; 4] = [
    EditDrift::LineEndings,
    EditDrift::TrailingWhitespace,
    EditDrift::Indentation,
    EditDrift::Punctuation,
];

/// Cap on the occurrence list, so an ambiguous match in a long note cannot push
/// the directive sentence past the tool-result truncation limit.
const MAX_REPORTED_LINES: usize = 10;

impl EditDrift {
    /// Label and guidance are always reported together, so they stay one match.
    fn describe(self) -> (&'static str, &'static str) {
        match self {
            EditDrift::LineEndings => (
                "line endings",
                "the note's lines end differently from the ones you sent",
            ),
            EditDrift::TrailingWhitespace => (
                "trailing whitespace",
                "keep the spaces at the end of each line",
            ),
            EditDrift::Indentation => (
                "leading indentation",
                "keep the note's leading indentation exactly",
            ),
            EditDrift::Punctuation => (
                "typographic punctuation",
                "the note uses curly quotes or dashes where old_string uses ASCII, or the reverse",
            ),
        }
    }

    fn apply(self, text: &str) -> String {
        match self {
            EditDrift::LineEndings => text.replace("\r\n", "\n"),
            EditDrift::TrailingWhitespace => {
                map_lines(text, |line| line.trim_end_matches([' ', '\t']))
            }
            EditDrift::Indentation => map_lines(text, |line| line.trim_start_matches([' ', '\t'])),
            EditDrift::Punctuation => to_ascii_punctuation(text),
        }
    }
}

fn map_lines(text: &str, transform: impl Fn(&str) -> &str) -> String {
    text.split('\n').map(transform).collect::<Vec<_>>().join("\n")
}

fn to_ascii_punctuation(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\u{2018}' | '\u{2019}' | '\u{201b}' | '\u{2032}' => out.push('\''),
            '\u{201c}' | '\u{201d}' | '\u{201f}' | '\u{2033}' => out.push('"'),
            '\u{2010}'..='\u{2015}' => out.push('-'),
            '\u{2026}' => out.push_str("..."),
            '\u{00a0}' | '\u{2007}' | '\u{202f}' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

/// A local model's near-miss is almost never arbitrary — it is trailing-space
/// drift, CRLF, re-indentation or a smart quote. Retrying the exact search under
/// progressively looser normalizations identifies *which*, so the report names
/// the difference instead of leaving the model to guess across its remaining
/// iterations. The near-match is only ever described, never applied: silently
/// fuzzy-editing someone's notes is worse than failing.
fn describe_missing_old_string(content: &str, old_string: &str) -> String {
    // Each rung builds on the previous one's output, so drift on two axes at
    // once still lands somewhere and the note is walked once per rung, not once
    // per rung *per prefix*.
    let mut haystack = content.to_string();
    let mut needle = old_string.to_string();
    for rung in DRIFT_LADDER {
        haystack = rung.apply(&haystack);
        needle = rung.apply(&needle);
        if needle.is_empty() {
            continue;
        }
        let count = haystack.matches(&needle).count();
        if count > 0 {
            return near_miss_message(rung, count);
        }
    }

    match find_similar_section(content, old_string) {
        Some(section) => similar_section_message(&section),
        None => "old_string was not found in the note, and nothing in it is close. \
                 The note may have changed — re-read it with read_note before editing again."
            .to_string(),
    }
}

/// Above this, the text is close enough that pointing at it is more useful than
/// declaring the note unrecognizable; below it, naming a region would send the
/// model to edit the wrong place.
const SECTION_MATCH_THRESHOLD: f64 = 0.9;
const MAX_EXCERPT_LINES: usize = 6;

struct SimilarSection {
    start_line: usize,
    end_line: usize,
    similarity: f64,
    text: String,
}

/// No normalization rung matched, so the text genuinely differs — the useful
/// answer is no longer *what* changed but *where*. Slide `old_string`'s own line
/// count as a window over the note and keep the best-scoring region.
fn find_similar_section(content: &str, old_string: &str) -> Option<SimilarSection> {
    let lines: Vec<&str> = content.lines().collect();
    let old_lines: Vec<&str> = old_string.lines().collect();
    if old_lines.is_empty() || old_lines.len() > lines.len() {
        return None;
    }

    let (start, similarity) = lines
        .windows(old_lines.len())
        .enumerate()
        .map(|(start, region)| (start, section_similarity(&old_lines, region)))
        .max_by(|a, b| a.1.total_cmp(&b.1))?;

    (similarity >= SECTION_MATCH_THRESHOLD).then(|| SimilarSection {
        start_line: start + 1,
        end_line: start + old_lines.len(),
        similarity,
        text: lines[start..start + old_lines.len()].join("\n"),
    })
}

/// Scored line against corresponding line rather than as one flat block. The
/// window already assumes line-for-line correspondence, and Jaro is quadratic in
/// the compared length — flattening makes the cost quadratic in the whole
/// window instead of in one line, which measured ~10x slower for no better
/// answer. Only the winning region is ever materialized as a string.
fn section_similarity(old_lines: &[&str], region: &[&str]) -> f64 {
    let total: f64 = old_lines
        .iter()
        .zip(region)
        .map(|(old, candidate)| strsim::jaro_winkler(old, candidate))
        .sum();
    total / old_lines.len() as f64
}

/// The directive comes before the excerpt: tool results are truncated head-only,
/// so anything the model must act on has to survive a long quote being cut.
fn similar_section_message(section: &SimilarSection) -> String {
    format!(
        "old_string was not found in the note. The closest text is lines {}-{} ({:.0}% similar) — \
         copy old_string from those lines exactly, or re-read the note with read_note if it has \
         changed since. Those lines are:\n{}",
        section.start_line,
        section.end_line,
        section.similarity * 100.0,
        excerpt(&section.text)
    )
}

fn excerpt(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = lines[..lines.len().min(MAX_EXCERPT_LINES)].join("\n");
    if lines.len() > MAX_EXCERPT_LINES {
        out.push_str("\n…");
    }
    out
}

fn near_miss_message(rung: EditDrift, count: usize) -> String {
    let (label, guidance) = rung.describe();
    let mut message = format!(
        "old_string was not found in the note. The same text is present but differs in {label} — \
         {guidance}. Re-read the note with read_note and copy old_string out of it exactly."
    );
    if count > 1 {
        message.push_str(&format!(
            " It appears that way in {count} places, so include enough surrounding context to make the match unique."
        ));
    }
    message
}

/// Start line of each occurrence, 1-based. A bare count tells the model only
/// that it failed; line numbers tell it where to look for disambiguating
/// context.
fn describe_match_lines(content: &str, needle: &str) -> String {
    let lines: Vec<String> = content
        .match_indices(needle)
        .map(|(offset, _)| (content[..offset].matches('\n').count() + 1).to_string())
        .collect();
    let shown = lines.len().min(MAX_REPORTED_LINES);
    let rest = lines.len() - shown;
    let list = lines[..shown].join(", ");
    if rest == 0 {
        format!("lines {list}")
    } else {
        format!("lines {list} and {rest} more")
    }
}

pub struct NoteEdit<'a> {
    pub path: &'a str,
    pub old_string: &'a str,
    pub new_string: &'a str,
    pub replace_all: bool,
    pub expected_mtime: Option<i64>,
}

#[derive(Debug)]
pub struct AppliedEdit {
    pub replacements: usize,
    pub operations: Vec<NativeEditOperation>,
    pub mtime_ms: i64,
}

pub fn edit_note(app: &AppHandle, vault_id: &str, edit: &NoteEdit) -> Result<AppliedEdit, OpError> {
    note_changes(app, vault_id)?.edit(edit)
}

pub fn move_note(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
    to: &str,
) -> Result<(String, LinkRepair), OpError> {
    let root = storage::vault_path(app, vault_id).map_err(OpError::Internal)?;
    let path = path.trim_end_matches('/');
    let source_abs = safe_vault_abs(&root, path).map_err(OpError::BadRequest)?;
    let is_folder = source_abs
        .metadata()
        .map_err(|e| OpError::NotFound(format!("source not found: {}", e)))?
        .is_dir();
    ensure_move_paths(&root, path, to, is_folder)?;

    let announce = |event| watcher_service::emit(app, event);
    let new_path = with_announced_move(announce, vault_id, path, is_folder, || {
        let _locks = lock_every_note();
        let result = notes_service::move_items_inner(
            MoveItemsArgs {
                vault_id: vault_id.to_string(),
                items: vec![MoveItem {
                    path: path.to_string(),
                    is_folder,
                }],
                target_folder: to.to_string(),
                on_conflict: notes_service::MoveConflictPolicy::Fail,
            },
            app.clone(),
        )
        .map_err(OpError::Internal)?
        .into_iter()
        .next()
        .ok_or_else(|| OpError::Internal("no move result".into()))?;

        if !result.success {
            return Err(OpError::Internal(
                result.error.unwrap_or_else(|| "move failed".into()),
            ));
        }
        Ok(result.new_path)
    })?;

    let path_map = if is_folder {
        build_folder_move_path_map(&root, path, &new_path)
    } else {
        HashMap::from([(path.to_string(), new_path.clone())])
    };

    let repair = repair_links_for(app, vault_id, &path_map);
    Ok((new_path, repair))
}

/// `run` gives the new path. The window must know about the move before the
/// watcher reports that the old path is gone, or it closes the tab of the note.
pub(crate) fn with_announced_move(
    announce: impl Fn(VaultFsEvent),
    vault_id: &str,
    path: &str,
    is_folder: bool,
    run: impl FnOnce() -> Result<String, OpError>,
) -> Result<String, OpError> {
    announce(VaultFsEvent::MoveStarted {
        vault_id: vault_id.to_string(),
        path: path.to_string(),
    });
    let moved = run();
    announce(VaultFsEvent::MoveEnded {
        vault_id: vault_id.to_string(),
        path: path.to_string(),
        new_path: moved.as_ref().ok().cloned(),
        is_folder,
    });
    moved
}

/// After a folder move from `old_root` → `new_root`, walk the new location
/// and build the `old_subpath → new_subpath` map for every note and board.
/// Backlinks point at specific paths, so every child needs its own entry.
fn build_folder_move_path_map(
    vault_root: &Path,
    old_root: &str,
    new_root: &str,
) -> HashMap<String, String> {
    let mut path_map = HashMap::new();
    let new_abs = vault_root.join(new_root);
    if !new_abs.is_dir() {
        return path_map;
    }

    for entry in WalkDir::new(&new_abs).into_iter().filter_map(Result::ok) {
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = match entry.path().strip_prefix(vault_root) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if !rel_str.ends_with(".md") && !is_board(entry.path()) {
            continue;
        }
        let suffix = match rel_str.strip_prefix(&format!("{}/", new_root)) {
            Some(s) => s,
            None => continue,
        };
        let old_child = format!("{}/{}", old_root, suffix);
        path_map.insert(old_child, rel_str);
    }

    path_map
}

pub fn delete_note(app: &AppHandle, vault_id: &str, path: &str) -> Result<(), OpError> {
    note_changes(app, vault_id)?.change(path, None, |_| {
        notes_service::delete_note_inner(
            NoteDeleteArgs {
                vault_id: vault_id.to_string(),
                note_id: path.to_string(),
            },
            app.clone(),
        )
        .map(|_| ())
        .map_err(OpError::Internal)
    })
}

/// The paths that the note tools accept. A blank folder, "/" and "." are the
/// root of the vault.
pub(crate) fn listable_notes(
    root: &Path,
    ignore_matcher: &VaultIgnoreMatcher,
    folder: Option<&str>,
) -> Result<Vec<String>, OpError> {
    let folder = folder.map(|folder| folder.trim().trim_matches('/')).unwrap_or_default();
    let folder = folder.strip_prefix("./").unwrap_or(folder);
    let is_root = folder.is_empty() || folder == ".";
    if !is_root {
        resolve_visible_abs(root, folder)?;
    }
    let canonical_root = notes_service::canonical_vault_root(root).map_err(OpError::Internal)?;
    let mut paths = notes_service::list_note_paths(root, ignore_matcher, |link| {
        leads_to_visible(&canonical_root, link)
    })
    .map_err(OpError::Internal)?;
    let prefix = format!("{folder}/");
    paths.retain(|path| {
        (is_root || path.starts_with(&prefix)) && ensure_note_path(path).is_ok()
    });
    Ok(paths)
}

/// The metadata of one page of notes. It comes from the index and never from the
/// note text: a read of an online-only file waits for the sync program.
pub(crate) fn note_page(
    root: &Path,
    paths: Vec<String>,
    limit: usize,
    offset: usize,
    cached_meta: impl FnOnce(&[String]) -> Option<HashMap<String, CachedNoteMeta>>,
) -> Result<PaginatedResponse<NoteMeta>, OpError> {
    let canonical_root = notes_service::canonical_vault_root(root).map_err(OpError::Internal)?;
    let total = paths.len();
    let page: Vec<String> = paths.into_iter().skip(offset).take(limit).collect();
    let cached = cached_meta(&page);
    let items = page
        .iter()
        .map(|path| notes_service::note_meta_from_index(&canonical_root, path, cached.as_ref()))
        .collect::<Result<_, _>>()
        .map_err(OpError::Internal)?;
    Ok(PaginatedResponse { items, total, limit, offset })
}

pub fn list_notes(
    app: &AppHandle,
    vault_id: &str,
    folder: Option<&str>,
    limit: usize,
    offset: usize,
) -> Result<PaginatedResponse<NoteMeta>, OpError> {
    let root = storage::vault_path(app, vault_id).map_err(OpError::Internal)?;
    let ignore_matcher =
        load_vault_ignore_matcher(app, vault_id, &root).map_err(OpError::Internal)?;
    let paths = listable_notes(&root, &ignore_matcher, folder)?;
    note_page(&root, paths, limit, offset, |page| {
        search_service::with_read_conn(app, vault_id, |conn| {
            search_db::get_cached_note_meta(conn, page)
        })
        .inspect_err(|error| log::warn!("list_notes gives file names as titles: {error}"))
        .ok()
    })
}

pub fn search_notes_db(
    app: &AppHandle,
    vault_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<crate::features::search::model::SearchHit>, OpError> {
    search_service::with_read_conn(app, vault_id, |conn| {
        search_db::search(conn, query, SearchScope::All, limit, None, true, None)
    })
    .map_err(OpError::Internal)
}

/// The search for an agent that asks for keywords, or that has no query vector.
pub fn search_notes_by_keywords(
    app: &AppHandle,
    vault_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<HybridSearchHit>, OpError> {
    let query = SearchQueryInput {
        raw: query.to_string(),
        text: query.to_string(),
        scope: SearchScope::All,
        path_filter: None,
    };
    search_service::with_read_conn(app, vault_id, |conn| {
        hybrid::context_keyword_search(conn, &query, limit, true)
    })
    .map_err(OpError::Internal)
}

/// On semantic failure falls back to keywords; the second tuple element carries
/// the fallback reason so callers can surface the degradation.
pub fn search_notes_hybrid(
    app: &AppHandle,
    vault_id: &str,
    query: &str,
    limit: usize,
) -> Result<(Vec<HybridSearchHit>, Option<String>), OpError> {
    match search_service::context_search_sync(app, vault_id, query, limit) {
        Ok(response) => Ok((
            response.hits,
            response.keyword_only.map(|reason| reason.to_string()),
        )),
        Err(err) => {
            log::warn!("semantic search unavailable, falling back to keywords: {err}");
            search_notes_by_keywords(app, vault_id, query, limit).map(|hits| (hits, Some(err)))
        }
    }
}

pub fn list_vaults(app: &AppHandle) -> Result<Vec<crate::shared::storage::Vault>, OpError> {
    vault_service::list_vaults_inner(app.clone()).map_err(OpError::Internal)
}

pub fn get_vault(
    app: &AppHandle,
    vault_id: &str,
) -> Result<crate::shared::storage::Vault, OpError> {
    let vaults = vault_service::list_vaults_inner(app.clone()).map_err(OpError::Internal)?;
    vaults
        .into_iter()
        .find(|v| v.id == vault_id)
        .ok_or_else(|| OpError::NotFound("Vault not found".into()))
}

pub fn get_active_vault_id(app: &AppHandle) -> Result<Option<String>, OpError> {
    vault_service::get_last_vault_id_inner(app.clone()).map_err(OpError::Internal)
}

pub fn reindex(app: &AppHandle, vault_id: &str) -> Result<(), OpError> {
    search_service::index_rebuild_inner(app.clone(), vault_id.to_string()).map_err(OpError::Internal)
}

pub fn note_tags(
    app: &AppHandle,
    vault_id: &str,
) -> Result<Vec<crate::features::search::model::TagInfo>, OpError> {
    search_service::with_read_conn(app, vault_id, |conn| search_db::list_all_tags(conn))
        .map_err(OpError::Internal)
}

pub fn notes_for_tag(app: &AppHandle, vault_id: &str, tag: &str) -> Result<Vec<String>, OpError> {
    search_service::with_read_conn(app, vault_id, |conn| {
        search_db::get_notes_for_tag(conn, tag)
    })
    .map_err(OpError::Internal)
}

pub fn note_properties(
    app: &AppHandle,
    vault_id: &str,
) -> Result<Vec<crate::features::search::model::PropertyInfo>, OpError> {
    search_service::with_read_conn(app, vault_id, |conn| search_db::list_all_properties(conn))
        .map_err(OpError::Internal)
}

pub fn note_outline(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
) -> Result<Vec<crate::features::search::model::NoteHeading>, OpError> {
    search_service::with_read_conn(app, vault_id, |conn| {
        search_db::get_note_headings(conn, path)
    })
    .map_err(OpError::Internal)
}

pub fn note_metadata(
    app: &AppHandle,
    vault_id: &str,
    path: &str,
) -> Result<NoteMetadataResult, OpError> {
    let root = storage::vault_path(app, vault_id).map_err(OpError::Internal)?;
    let meta = note_meta_in(&root, path)?;

    let stats =
        search_service::get_note_stats_inner(app.clone(), vault_id.to_string(), path.to_string()).ok();

    let tags_and_props = search_service::with_read_conn(app, vault_id, |conn| {
        let tags = search_db::get_note_tags(conn, path)?;
        let props = search_db::get_note_properties(conn, path)?;
        Ok((tags, props))
    })
    .ok();

    Ok(NoteMetadataResult {
        meta,
        stats,
        tags_and_props,
    })
}

pub struct NoteMetadataResult {
    pub meta: NoteMeta,
    pub stats: Option<crate::features::search::model::NoteStats>,
    pub tags_and_props: Option<(
        Vec<String>,
        std::collections::BTreeMap<String, (String, String)>,
    )>,
}


fn find_frontmatter_end(content: &str) -> Option<usize> {
    if !content.starts_with("---") {
        return None;
    }
    let mut lines = content.split_inclusive('\n');
    let mut end = lines.next()?.len();
    for line in lines {
        end += line.len();
        if line.trim() == "---" {
            return Some(end);
        }
    }
    None
}

pub(crate) fn yaml_quote(value: &str) -> String {
    serde_json::to_string(value).expect("strings serialize to JSON")
}

pub(crate) fn render_frontmatter(title: &str, date: &str) -> String {
    format!("---\ntitle: {}\ndate_created: {}\n---\n\n", yaml_quote(title), date)
}

pub fn ensure_frontmatter(app: &AppHandle, vault_id: &str, path: &str) -> Result<(), OpError> {
    note_changes(app, vault_id)?.ensure_frontmatter(path)
}

fn add_missing_frontmatter(abs: &Path) -> Result<(), OpError> {
    let existing = read_existing(abs)?;

    if find_frontmatter_end(&existing).is_some() {
        return Ok(());
    }

    let title = abs
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");

    let mtime_ms = notes_service::file_meta(abs)
        .map(|(m, _, _)| m)
        .unwrap_or(0);
    let date = storage::local_date_from_epoch_ms(mtime_ms).map_err(OpError::Internal)?;

    let new_content = format!("{}{}", render_frontmatter(title, &date), existing);

    io_utils::atomic_write(abs, new_content.as_bytes()).map_err(OpError::Internal)
}

pub fn rename_note_and_update_links(
    app: &AppHandle,
    vault_id: &str,
    old_path: &str,
    new_path: &str,
) -> Result<(String, LinkRepair), OpError> {
    resolve_note_path(app, vault_id, old_path)?;
    resolve_note_path(app, vault_id, new_path)?;
    let announce = |event| watcher_service::emit(app, event);
    with_announced_move(announce, vault_id, old_path, false, || {
        let _locks = lock_every_note();
        notes_service::rename_note_inner(
            NoteRenameArgs {
                vault_id: vault_id.to_string(),
                from: old_path.to_string(),
                to: new_path.to_string(),
            },
            app.clone(),
        )
        .map_err(OpError::Internal)?;
        Ok(new_path.to_string())
    })?;

    let mut path_map = HashMap::new();
    path_map.insert(old_path.to_string(), new_path.to_string());
    let repair = repair_links_for(app, vault_id, &path_map);

    Ok((format!("{} → {}", old_path, new_path), repair))
}

/// The result of a link repair. A problem names the note, or the step, that
/// kept an old link.
#[derive(Debug, Default)]
pub struct LinkRepair {
    pub updated: usize,
    pub problems: Vec<String>,
}

impl LinkRepair {
    fn record(&mut self, path: &str, result: Result<bool, String>) {
        match result {
            Ok(changed) => self.updated += usize::from(changed),
            Err(error) => self.record_problem(format!("{path}: {error}")),
        }
    }

    fn record_problem(&mut self, problem: String) {
        log::warn!("Link repair is not complete: {problem}");
        self.problems.push(problem);
    }
}

/// Rewrite the links for every `(old_path → new_path)` entry in `path_map`.
///
/// The caller has already committed the filesystem mutation by the time we get
/// here (writes-complete-first), so a problem is reported in the result and
/// does not stop the repair of the other notes.
///
/// To avoid silently missing sources when the index lags the write, we
/// `index_upsert_note` each *new* path before querying link sources. This makes
/// the new note discoverable by downstream readers even if the indexer
/// thread hasn't observed the rename yet. The wait has a limit, see
/// `index_each_in_time`. See the module docs.
pub fn repair_links_for(
    app: &AppHandle,
    vault_id: &str,
    path_map: &HashMap<String, String>,
) -> LinkRepair {
    let mut repair = LinkRepair::default();
    if path_map.is_empty() {
        return repair;
    }

    let (index_app, index_vault) = (app.clone(), vault_id.to_string());
    let indexed = index_each_in_time(path_map.values().cloned().collect(), move |path| {
        search_service::index_upsert_note_inner(
            index_app.clone(),
            index_vault.clone(),
            path.to_string(),
        )
    });
    if let Err(late) = indexed {
        repair.record_problem(late);
    }

    let lookup = storage::vault_path(app, vault_id).and_then(|vault_root| {
        search_service::with_read_conn(app, vault_id, |conn| {
            Ok((
                vault_root,
                link_rewrite::list_note_paths(conn)?,
                link_rewrite::find_link_sources(conn, path_map)?,
            ))
        })
    });
    match lookup {
        Ok((vault_root, note_paths, sources)) => {
            let links = LinkMoves::new(note_paths, path_map);
            let board_guard = app.state::<WatchedBoard>();
            repair_vault_links(&vault_root, &board_guard, &sources, path_map, &links, &mut repair);
        }
        Err(error) => repair.record_problem(format!("link lookup: {error}")),
    }
    repair
}

pub(crate) fn repair_vault_links(
    vault_root: &Path,
    board_guard: &WatchedBoard,
    sources: &[String],
    path_map: &HashMap<String, String>,
    links: &LinkMoves,
    repair: &mut LinkRepair,
) {
    repair_links_in(vault_root, sources, path_map, links, repair);
    let boards = rewrite_vault_boards(vault_root, board_guard, links);
    repair.updated += boards.updated;
    for problem in boards.failed.into_iter().chain(boards.skipped) {
        repair.record_problem(problem);
    }
}

pub(crate) fn repair_links_in(
    vault_root: &Path,
    sources: &[String],
    path_map: &HashMap<String, String>,
    links: &LinkMoves,
    repair: &mut LinkRepair,
) {
    let linking = sources.iter().map(|path| (path, path));
    for (old_path, new_path) in linking.chain(path_map) {
        if new_path.ends_with(".md") {
            let result = rewrite_links_at(&vault_root.join(new_path), old_path, new_path, links);
            repair.record(new_path, result);
        }
    }
}

/// `true` when the note had links to change.
pub(crate) fn rewrite_links_at(
    abs: &Path,
    old_path: &str,
    new_path: &str,
    links: &LinkMoves,
) -> Result<bool, String> {
    let _lock = lock_note(abs);
    let content = std::fs::read_to_string(abs).map_err(|e| e.to_string())?;
    let result = link_rewrite::rewrite_links(content, old_path, new_path, links);
    if result.changed {
        io_utils::atomic_write(abs, result.markdown.as_bytes())?;
    }
    Ok(result.changed)
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn apply_edit_replaces_unique_match() {
        let out = apply_edit("hello world", "world", "there", false).unwrap();
        assert_eq!(out, "hello there");
    }

    #[test]
    fn apply_edit_errors_when_not_found() {
        let err = apply_edit("hello world", "missing", "x", false);
        assert!(matches!(err, Err(OpError::NotFound(_))));
    }

    #[test]
    fn apply_edit_errors_on_ambiguous_match() {
        let err = apply_edit("a a a", "a", "b", false);
        assert!(matches!(err, Err(OpError::BadRequest(_))));
    }

    fn edit_error(content: &str, old_string: &str) -> String {
        match apply_edit(content, old_string, "REPLACED", false) {
            Err(OpError::NotFound(message)) | Err(OpError::BadRequest(message)) => message,
            other => panic!("expected a near-miss report, got {other:?}"),
        }
    }

    #[test]
    fn apply_edit_names_trailing_whitespace_drift() {
        let error = edit_error("- alpha  \n- beta\n", "- alpha\n- beta");

        assert!(error.contains("trailing whitespace"), "{error}");
        assert!(error.contains("read_note"), "{error}");
    }

    #[test]
    fn apply_edit_names_line_ending_drift() {
        let error = edit_error("alpha\r\nbeta\r\n", "alpha\nbeta");

        assert!(error.contains("line endings"), "{error}");
    }

    #[test]
    fn apply_edit_names_indentation_drift() {
        let error = edit_error("    let x = 1;\n    let y = 2;\n", "let x = 1;\nlet y = 2;");

        assert!(error.contains("leading indentation"), "{error}");
    }

    #[test]
    fn apply_edit_names_typographic_punctuation_drift() {
        let error = edit_error("the model\u{2019}s \u{201c}answer\u{201d}", "the model's \"answer\"");

        assert!(error.contains("typographic punctuation"), "{error}");
    }

    /// A near-miss is diagnosed, never applied — a fuzzy edit to someone's notes
    /// is worse than a failed one.
    #[test]
    fn apply_edit_never_applies_a_near_miss() {
        let content = "    let x = 1;\n    let y = 2;\n";
        let result = apply_edit(content, "let x = 1;\nlet y = 2;", "gone", false);

        assert!(matches!(result, Err(OpError::NotFound(_))));
    }

    #[test]
    fn apply_edit_reports_a_repeated_near_miss_as_ambiguous() {
        let error = edit_error("  foo\n  bar\n\n  foo\n  bar\n", "foo\nbar");

        assert!(error.contains("leading indentation"), "{error}");
        assert!(error.contains("surrounding context"), "{error}");
    }

    /// Nothing in the note resembles the text, so pointing at a region would
    /// only send the model to edit the wrong place.
    #[test]
    fn apply_edit_below_the_similarity_threshold_directs_a_re_read() {
        let error = edit_error("hello world", "nothing like this at all");

        assert!(error.contains("nothing in it is close"), "{error}");
        assert!(error.contains("read_note"), "{error}");
        assert!(!error.contains("similar"), "{error}");
    }

    /// Genuinely different text — no normalization rung can match it — so the
    /// useful answer is where the closest region is.
    #[test]
    fn apply_edit_locates_the_closest_region_by_similarity() {
        let content = "# Notes\n\nThe quick brown fox jumps over the lazy dog.\n\n## End\n";
        let error = edit_error(content, "The quick brown fox jumps over the lazy cat.");

        assert!(error.contains("lines 3-3"), "{error}");
        assert!(error.contains("% similar"), "{error}");
        assert!(error.contains("The quick brown fox"), "{error}");
    }

    /// Truncation is head-only, so the instruction has to precede the quote.
    #[test]
    fn apply_edit_puts_the_directive_before_the_excerpt() {
        let content = "# Notes\n\nThe quick brown fox jumps over the lazy dog.\n";
        let error = edit_error(content, "The quick brown fox jumps over the lazy cat.");

        let directive = error.find("copy old_string").expect("directive");
        let quote = error.find("The quick brown fox jumps over the lazy dog").expect("quote");
        assert!(directive < quote, "{error}");
    }

    #[test]
    fn apply_edit_bounds_the_reported_excerpt() {
        let body = (0..40)
            .map(|n| format!("line {n} of the note body"))
            .collect::<Vec<_>>()
            .join("\n");
        let old_string = (0..40)
            .map(|n| format!("line {n} of the note bodyy"))
            .collect::<Vec<_>>()
            .join("\n");

        let error = edit_error(&body, &old_string);

        assert!(error.contains('…'), "{error}");
        assert!(
            error.lines().count() <= MAX_EXCERPT_LINES + 3,
            "excerpt was not bounded: {error}"
        );
    }

    #[test]
    fn apply_edit_names_the_line_of_each_ambiguous_occurrence() {
        let error = edit_error("intro\nfoo\nbar\nfoo\n", "foo");

        assert!(error.contains("lines 2, 4"), "{error}");
    }

    #[test]
    fn apply_edit_caps_the_reported_occurrence_lines() {
        let content = "dup\n".repeat(15);
        let error = edit_error(&content, "dup");

        assert!(error.contains("and 5 more"), "{error}");
    }

    #[test]
    fn apply_edit_replace_all_rewrites_every_occurrence() {
        let out = apply_edit("a a a", "a", "b", true).unwrap();
        assert_eq!(out, "b b b");
    }

    #[test]
    fn apply_edit_replace_all_still_errors_when_absent() {
        let err = apply_edit("a a a", "z", "b", true);
        assert!(matches!(err, Err(OpError::NotFound(_))));
    }

    #[test]
    fn apply_edit_rejects_empty_old_string() {
        let err = apply_edit("content", "", "x", false);
        assert!(matches!(err, Err(OpError::BadRequest(_))));
    }

    #[test]
    fn apply_edit_rejects_noop_edit() {
        let err = apply_edit("content", "same", "same", false);
        assert!(matches!(err, Err(OpError::BadRequest(_))));
    }

    #[test]
    fn test_find_frontmatter_end_with_frontmatter() {
        let content = "---\ntitle: Hello\n---\n# Body";
        let pos = find_frontmatter_end(content).unwrap();
        assert_eq!(&content[pos..], "# Body");
    }

    #[test]
    fn test_find_frontmatter_end_no_frontmatter() {
        let content = "# Just a heading\nSome text";
        assert_eq!(find_frontmatter_end(content), None);
    }

    #[test]
    fn test_find_frontmatter_end_empty_frontmatter() {
        let content = "---\n---\nBody text";
        let pos = find_frontmatter_end(content).unwrap();
        assert_eq!(&content[pos..], "Body text");
    }

    #[test]
    fn test_find_frontmatter_end_multiline() {
        let content = "---\ntitle: Test\ndate: 2026-01-01\ntags: [a, b]\n---\nContent here";
        let pos = find_frontmatter_end(content).unwrap();
        assert_eq!(&content[pos..], "Content here");
    }

    #[test]
    fn test_format_epoch_ms_as_date() {
        assert_eq!(storage::format_epoch_ms_as_date(0), "1970-01-01");
        assert_eq!(storage::format_epoch_ms_as_date(1_748_131_200_000), "2025-05-25");
        assert_eq!(storage::format_epoch_ms_as_date(1_779_667_200_000), "2026-05-25");
    }

    #[test]
    fn build_folder_map_collects_every_md_child() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        let new_root = root.join("new_folder");
        std::fs::create_dir_all(new_root.join("sub")).expect("mkdir sub");
        std::fs::write(new_root.join("a.md"), "a").expect("a.md");
        std::fs::write(new_root.join("b.md"), "b").expect("b.md");
        std::fs::write(new_root.join("sub/c.md"), "c").expect("sub/c.md");
        std::fs::write(new_root.join("readme.txt"), "readme").expect("readme.txt");
        std::fs::write(new_root.join("plan.canvas"), "{}").expect("plan.canvas");

        let map = build_folder_move_path_map(root, "old_folder", "new_folder");

        assert_eq!(
            map.get("old_folder/a.md").map(String::as_str),
            Some("new_folder/a.md")
        );
        assert_eq!(
            map.get("old_folder/b.md").map(String::as_str),
            Some("new_folder/b.md")
        );
        assert_eq!(
            map.get("old_folder/sub/c.md").map(String::as_str),
            Some("new_folder/sub/c.md")
        );
        assert_eq!(
            map.get("old_folder/plan.canvas").map(String::as_str),
            Some("new_folder/plan.canvas")
        );
        assert_eq!(map.len(), 4, "only notes and boards have links");
    }

    #[test]
    fn build_folder_map_returns_empty_for_missing_new_root() {
        let temp = tempfile::tempdir().expect("tempdir");
        let map = build_folder_move_path_map(temp.path(), "old", "does_not_exist");
        assert!(map.is_empty());
    }
}
