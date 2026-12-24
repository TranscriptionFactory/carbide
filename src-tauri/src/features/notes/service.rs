use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::search::db as search_db;
use crate::features::search::service as search_service;
use crate::features::vault::link_approval;
use super::trash::{self, RestoredEntry, TrashListEntry, TrashedEntry};
use crate::shared::buffer::{open_note, save_note};
use crate::features::search::service::NoteTextIndex;
use crate::shared::constants;
use crate::shared::io_utils;
use crate::shared::note_lock::{lock_every_note, lock_note};
use crate::shared::storage;
use crate::shared::vault_ignore;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Component;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Type)]
pub struct NoteMeta {
    pub id: String,
    pub path: String,
    pub name: String,
    pub title: String,
    pub blurb: String,
    pub mtime_ms: i64,
    pub ctime_ms: i64,
    pub size_bytes: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_a: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FileMeta {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub size_bytes: i64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct NoteDoc {
    pub meta: NoteMeta,
    pub markdown: String,
}

#[derive(Debug, Deserialize, Type)]
pub struct NoteWriteArgs {
    pub vault_id: String,
    pub note_id: String,
    pub markdown: String,
    pub expected_mtime_ms: Option<i64>,
    // Callers that read the search index right after saving (types UI, plugin
    // RPC) opt into waiting for the upsert to commit; the editor save path
    // defaults to fire-and-forget.
    pub wait_for_index: Option<bool>,
}

fn parse_safe_relative_path(path: &str) -> Result<PathBuf, String> {
    let rel = PathBuf::from(path);
    if rel.is_absolute() {
        return Err("note path must be relative".to_string());
    }
    if rel.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::CurDir | Component::Prefix(_) | Component::RootDir
        )
    }) {
        return Err("note path contains invalid segments".to_string());
    }
    Ok(rel)
}

pub(crate) fn canonical_vault_root(vault_root: &Path) -> Result<PathBuf, String> {
    vault_root.canonicalize().map_err(|e| e.to_string())
}

fn resolve_under_vault_root(vault_root: &Path, rel: &Path) -> Result<PathBuf, String> {
    let base = canonical_vault_root(vault_root)?;
    Ok(base.join(rel))
}

pub(crate) fn safe_vault_abs(vault_root: &Path, note_rel: &str) -> Result<PathBuf, String> {
    let rel = parse_safe_relative_path(note_rel)?;
    resolve_under_vault_root(vault_root, &rel)
}

pub(crate) fn safe_vault_abs_for_write(
    vault_root: &Path,
    note_rel: &str,
) -> Result<PathBuf, String> {
    let rel = parse_safe_relative_path(note_rel)?;
    let base = canonical_vault_root(vault_root)?;
    resolve_under_vault_root(&base, &rel)
}

pub(crate) fn safe_vault_rename_target_abs(
    vault_root: &Path,
    target_rel: &str,
) -> Result<PathBuf, String> {
    let rel = parse_safe_relative_path(target_rel)?;
    let leaf = rel
        .file_name()
        .ok_or("note path must include a leaf name")?;
    let parent_rel = rel.parent().unwrap_or_else(|| Path::new(""));

    let base = vault_root
        .canonicalize()
        .unwrap_or_else(|_| vault_root.to_path_buf());

    let parent_abs = if parent_rel.as_os_str().is_empty() {
        base.clone()
    } else {
        let parent_norm = storage::normalize_relative_path(parent_rel);
        safe_vault_abs(vault_root, &parent_norm)?
    };

    let target_abs = parent_abs.join(leaf);
    if !target_abs.starts_with(&base) {
        return Err("note path escapes vault".to_string());
    }

    Ok(target_abs)
}

fn name_from_rel_path(rel_path: &str) -> String {
    let leaf = rel_path.rsplit('/').next().unwrap_or(rel_path);
    leaf.strip_suffix(".md").unwrap_or(leaf).to_string()
}

fn resolve_folder_abs(root: &Path, folder_path: &str) -> Result<PathBuf, String> {
    if folder_path.is_empty() {
        Ok(root.to_path_buf())
    } else {
        safe_vault_abs(root, folder_path)
    }
}

fn ensure_directory(path: &Path, message: &str) -> Result<(), String> {
    if path.is_dir() {
        Ok(())
    } else {
        Err(message.to_string())
    }
}

pub(crate) fn extract_title(path: &Path) -> String {
    extract_title_from_head(&read_head_text(path), path)
}

fn extract_title_from_head(head: &str, path: &Path) -> String {
    for line in head.lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        if let Some(rest) = l.strip_prefix("# ") {
            let t = rest.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
        break;
    }

    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}

const BLURB_MAX_CHARS: usize = 80;

pub(crate) fn extract_blurb_from_content(markdown: &str) -> String {
    let body = skip_frontmatter(markdown);

    if let Some(desc) = extract_frontmatter_description(markdown) {
        return truncate_blurb(&desc);
    }

    extract_first_paragraph(body)
}

fn frontmatter_block(text: &str) -> Option<&str> {
    if !text.starts_with("---\n") && !text.starts_with("---\r\n") {
        return None;
    }
    let start = if text.starts_with("---\r\n") { 5 } else { 4 };
    let end = text.find("\n---\n").or_else(|| {
        let pos = text.find("\n---")?;
        if pos + 4 >= text.len() {
            Some(pos)
        } else {
            None
        }
    })?;
    if end < start {
        return None;
    }
    Some(&text[start..end])
}

pub(crate) fn extract_frontmatter_str_field(text: &str, key: &str) -> Option<String> {
    let block = frontmatter_block(text)?;
    let prefix = format!("{key}:");
    for line in block.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix(prefix.as_str()) {
            let val = rest.trim().trim_matches('"').trim_matches('\'');
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn extract_frontmatter_description(text: &str) -> Option<String> {
    extract_frontmatter_str_field(text, "description")
}

fn read_head_text(path: &Path) -> String {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return String::new(),
    };
    let mut buf = vec![0u8; 8192];
    let n = file.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    String::from_utf8_lossy(&buf).into_owned()
}

fn extract_color_icon_type_from_head(
    head: &str,
) -> (Option<String>, Option<String>, Option<String>) {
    if head.is_empty() {
        return (None, None, None);
    }
    (
        extract_frontmatter_str_field(head, "color"),
        extract_frontmatter_str_field(head, "icon"),
        extract_frontmatter_str_field(head, "type"),
    )
}

fn skip_frontmatter(text: &str) -> &str {
    if !text.starts_with("---\n") && !text.starts_with("---\r\n") {
        return text;
    }
    if let Some(end) = text.find("\n---\n") {
        return &text[end + 5..];
    }
    let end_pos = text.find("\n---");
    match end_pos {
        Some(pos) if pos + 4 >= text.len() => "",
        _ => text,
    }
}

fn extract_first_paragraph(body: &str) -> String {
    let mut result = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !result.is_empty() {
                break;
            }
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        if !result.is_empty() {
            result.push(' ');
        }
        result.push_str(trimmed);
        if result.len() >= BLURB_MAX_CHARS {
            break;
        }
    }
    truncate_blurb(&result)
}

fn strip_markdown_formatting(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        match chars[i] {
            '\\' if i + 1 < len => {
                out.push(chars[i + 1]);
                i += 2;
            }
            '[' => {
                if let Some(close_bracket) = chars[i + 1..].iter().position(|&c| c == ']') {
                    let label_end = i + 1 + close_bracket;
                    let label: String = chars[i + 1..label_end].iter().collect();
                    if label_end + 1 < len && chars[label_end + 1] == '(' {
                        if let Some(close_paren) =
                            chars[label_end + 2..].iter().position(|&c| c == ')')
                        {
                            out.push_str(&label);
                            i = label_end + 2 + close_paren + 1;
                            continue;
                        }
                    }
                    out.push('[');
                    i += 1;
                } else {
                    out.push('[');
                    i += 1;
                }
            }
            '`' => {
                i += 1;
                while i < len && chars[i] != '`' {
                    out.push(chars[i]);
                    i += 1;
                }
                if i < len {
                    i += 1;
                }
            }
            '*' | '_' => {
                i += 1;
                while i < len && chars[i] == chars[i - 1] {
                    i += 1;
                }
            }
            '~' if i + 1 < len && chars[i + 1] == '~' => {
                i += 2;
            }
            _ => {
                out.push(chars[i]);
                i += 1;
            }
        }
    }

    out
}

fn truncate_blurb(text: &str) -> String {
    let stripped = strip_markdown_formatting(text);
    let trimmed = stripped.trim();
    if trimmed.len() <= BLURB_MAX_CHARS {
        return trimmed.to_string();
    }
    let mut end = BLURB_MAX_CHARS;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    if let Some(space) = trimmed[..end].rfind(' ') {
        format!("{}…", &trimmed[..space])
    } else {
        format!("{}…", &trimmed[..end])
    }
}

pub(crate) fn file_meta(path: &Path) -> Result<(i64, i64, i64), String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let size = meta.len() as i64;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let ctime = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(mtime);
    Ok((mtime, ctime, size))
}

pub(crate) fn build_note_meta(
    root: &Path,
    rel_path: &str,
    cached_titles: Option<&std::collections::HashMap<String, String>>,
) -> Result<NoteMeta, String> {
    let abs = safe_vault_abs(root, rel_path)?;
    let head = read_head_text(&abs);
    let title = cached_titles
        .and_then(|m| m.get(rel_path).cloned())
        .unwrap_or_else(|| extract_title_from_head(&head, &abs));
    let blurb = extract_blurb_from_content(&head);
    let (color, icon, is_a) = extract_color_icon_type_from_head(&head);
    let (mtime_ms, ctime_ms, size_bytes) = file_meta(&abs)?;

    Ok(NoteMeta {
        id: rel_path.to_string(),
        path: rel_path.to_string(),
        name: name_from_rel_path(rel_path),
        title,
        blurb,
        mtime_ms,
        ctime_ms,
        size_bytes,
        color,
        icon,
        is_a,
    })
}

/// Builds listing metadata without ever reading the note file.
///
/// `stat` returns placeholder metadata for an online-only (dataless) file, but
/// `read` parks the caller until the sync daemon materialises it — which is how a
/// vault on OneDrive froze the app. So this stats each entry and takes everything
/// else from the index, using (mtime, size) as the freshness check. A stale or
/// missing row degrades to the filename, never to a read.
///
/// That degradation persists until something refetches the listing — a folder
/// navigation or a watcher-driven `refresh_tree`. Nothing currently refetches on
/// `index_progress`; it only feeds the status bar. So a first-open listing can
/// show filenames until the user navigates. Browse-mode vaults never index at
/// all, so they stay filename-only.
/// `canonical_root` must already be canonicalised. Resolving it per entry would
/// mean one `realpath` per note on the vault root, and on a File Provider mount
/// each of those traverses the provider extension — costlier than the `stat` this
/// function exists to keep cheap.
pub(crate) fn note_meta_from_index(
    canonical_root: &Path,
    rel_path: &str,
    cached: Option<&HashMap<String, search_db::CachedNoteMeta>>,
) -> Result<NoteMeta, String> {
    let abs = canonical_root.join(parse_safe_relative_path(rel_path)?);
    let (mtime_ms, ctime_ms, size_bytes) = file_meta(&abs)?;

    let name = name_from_rel_path(rel_path);
    let fresh = cached
        .and_then(|map| map.get(rel_path))
        .filter(|meta| meta.mtime_ms == mtime_ms && meta.size_bytes == size_bytes);

    let (title, blurb, color, icon, is_a) = match fresh {
        Some(meta) => (
            meta.title.clone(),
            meta.content_snippet.clone().unwrap_or_default(),
            meta.color.clone(),
            meta.icon.clone(),
            meta.is_a.clone(),
        ),
        None => (name.clone(), String::new(), None, None, None),
    };

    Ok(NoteMeta {
        id: rel_path.to_string(),
        path: rel_path.to_string(),
        name,
        title,
        blurb,
        mtime_ms,
        ctime_ms,
        size_bytes,
        color,
        icon,
        is_a,
    })
}

pub(crate) fn folder_note_candidate(root: &Path, folder_rel: &str) -> Option<String> {
    let leaf = folder_rel.rsplit('/').next()?;
    let candidate = format!("{}/{}.md", folder_rel, leaf);
    root.join(&candidate).is_file().then_some(candidate)
}

#[tauri::command]
#[specta::specta]
pub async fn list_notes(app: AppHandle, vault_id: String) -> Result<Vec<NoteMeta>, String> {
    crate::shared::blocking::blocking("list_notes", move || list_notes_inner(app, vault_id)).await
}

pub fn list_notes_inner(app: AppHandle, vault_id: String) -> Result<Vec<NoteMeta>, String> {
    log::info!("Listing notes vault_id={}", vault_id);
    let root = storage::vault_path(&app, &vault_id).map_err(|e| {
        log::error!("Failed to resolve vault path for {}: {}", vault_id, e);
        e
    })?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;
    list_note_paths(&root, &ignore_matcher, |_| true)?
        .iter()
        .map(|path| build_note_meta(&root, path, None))
        .collect()
}

/// The sorted paths of the notes, from the folder entries only. `follows` tells
/// if the walk goes to the target of a link.
pub(crate) fn list_note_paths(
    root: &Path,
    ignore_matcher: &vault_ignore::VaultIgnoreMatcher,
    follows: impl Fn(&Path) -> bool,
) -> Result<Vec<String>, String> {
    let mut paths = Vec::new();

    for entry in WalkDir::new(root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(root, e.path(), e.file_type().is_dir())
                && (!e.path_is_symlink() || follows(e.path()))
        })
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if !entry.file_type().is_file() {
            continue;
        }
        if p.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }

        let rel = p.strip_prefix(root).map_err(|e| e.to_string())?;
        paths.push(storage::normalize_relative_path(rel));
    }

    paths.sort();
    Ok(paths)
}

#[tauri::command]
#[specta::specta]
pub async fn find_notes_by_name(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("find_notes_by_name", move || {
        find_notes_by_name_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn find_notes_by_name_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let needle = trimmed.to_lowercase();
    let cap = limit.unwrap_or(10).clamp(1, 50);

    let root = storage::vault_path(&app, &vault_id)?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;

    let mut out = Vec::with_capacity(cap);
    for entry in WalkDir::new(&root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(&root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if stem.is_empty() {
            continue;
        }
        let basename_match = stem == needle
            || stem.starts_with(&needle)
            || stem.contains(&needle);
        if !basename_match {
            continue;
        }
        let rel = path.strip_prefix(&root).map_err(|e| e.to_string())?;
        let rel = storage::normalize_relative_path(rel);
        out.push(rel);
        if out.len() >= cap {
            break;
        }
    }
    Ok(out)
}

#[tauri::command]
#[specta::specta]
pub async fn read_note(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<NoteDoc, String> {
    crate::shared::blocking::blocking("read_note", move || read_note_inner(app, vault_id, note_id))
        .await
}

pub fn read_note_inner(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<NoteDoc, String> {
    log::debug!("read_note phase=begin vault_id={} note_id={}", vault_id, note_id);
    let root = storage::vault_path(&app, &vault_id)?;
    let markdown = open_note(&root, &note_id)?;

    Ok(NoteDoc {
        meta: build_note_meta(&root, &note_id, None)?,
        markdown,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn write_note(args: NoteWriteArgs, app: AppHandle) -> Result<i64, String> {
    crate::shared::blocking::blocking("write_note", move || write_note_inner(args, app)).await
}

/// Holds the note lock over the time check and the write, and returns the new time.
pub(crate) fn save_if_unchanged(
    abs: &Path,
    expected_mtime_ms: Option<i64>,
    save: impl FnOnce() -> Result<(), String>,
) -> Result<i64, String> {
    save_and_queue(abs, expected_mtime_ms, save, |_| ()).map(|(mtime_ms, ())| mtime_ms)
}

/// `queue` gets the new time and runs under the same lock, so the index queue has
/// the writes of a note in the order of the disk. It must not wait.
pub(crate) fn save_and_queue<T>(
    abs: &Path,
    expected_mtime_ms: Option<i64>,
    save: impl FnOnce() -> Result<(), String>,
    queue: impl FnOnce(i64) -> T,
) -> Result<(i64, T), String> {
    let _lock = lock_note(abs);
    if let Some(expected) = expected_mtime_ms {
        match file_meta(abs) {
            Ok((disk_mtime, _, _)) if disk_mtime != expected => {
                return Err("conflict:mtime_mismatch".to_string());
            }
            Err(_) => {
                return Err("conflict:file_missing".to_string());
            }
            _ => {}
        }
    }
    save()?;
    let (mtime_ms, _, _) = file_meta(abs)?;
    Ok((mtime_ms, queue(mtime_ms)))
}

pub fn write_note_inner(args: NoteWriteArgs, app: AppHandle) -> Result<i64, String> {
    log::debug!(
        "Writing note vault_id={} note_id={}",
        args.vault_id,
        args.note_id
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    let abs = safe_vault_abs_for_write(&root, &args.note_id)?;

    save_if_unchanged(&abs, args.expected_mtime_ms, || {
        save_note(&app.state::<WatchedBoard>(), &abs, &args.markdown)
    })
}

#[derive(Serialize, Type)]
pub struct WriteAndIndexResult {
    pub new_mtime: i64,
    pub blurb: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn write_and_index_note(
    args: NoteWriteArgs,
    app: AppHandle,
) -> Result<WriteAndIndexResult, String> {
    crate::shared::blocking::blocking("write_and_index_note", move || {
        write_and_index_note_inner(args, app)
    })
    .await
}

pub fn write_and_index_note_inner(
    args: NoteWriteArgs,
    app: AppHandle,
) -> Result<WriteAndIndexResult, String> {
    log::debug!(
        "Write+index note vault_id={} note_id={}",
        args.vault_id,
        args.note_id
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    let abs = safe_vault_abs_for_write(&root, &args.note_id)?;

    let index = NoteTextIndex::open(&app, &args.vault_id, &args.note_id)?;
    // The writer emits metadata-changed post-commit for this upsert; the save
    // reply depends only on the file write.
    let (new_mtime, index_reply) = save_and_queue(
        &abs,
        args.expected_mtime_ms,
        || save_note(&app.state::<WatchedBoard>(), &abs, &args.markdown),
        |mtime_ms| index.queue(args.markdown.clone(), Some(mtime_ms)),
    )?;
    if args.wait_for_index.unwrap_or(false) {
        index_reply.recv().map_err(|e| e.to_string())??;
    }
    let blurb = extract_blurb_from_content(&args.markdown);
    let color = extract_frontmatter_str_field(&args.markdown, "color");
    let icon = extract_frontmatter_str_field(&args.markdown, "icon");

    Ok(WriteAndIndexResult {
        new_mtime,
        blurb,
        color,
        icon,
    })
}

#[derive(Debug, Deserialize, Type)]
pub struct NoteCreateArgs {
    pub vault_id: String,
    pub note_path: String,
    pub initial_markdown: String,
}

#[tauri::command]
#[specta::specta]
pub async fn create_note(args: NoteCreateArgs, app: AppHandle) -> Result<NoteMeta, String> {
    crate::shared::blocking::blocking("create_note", move || {
        let root = storage::vault_path(&app, &args.vault_id)?;
        let _lock = lock_note(&safe_vault_abs(&root, &args.note_path)?);
        create_note_inner(args, app)
    })
    .await
}

pub fn create_note_inner(args: NoteCreateArgs, app: AppHandle) -> Result<NoteMeta, String> {
    log::info!(
        "Creating note vault_id={} note_path={}",
        args.vault_id,
        args.note_path
    );
    // P3.3 instrumentation: this path does NOT perform a synchronous reindex
    // (FTS upsert happens later, when the editor saves). The 300s timeout
    // reported in 2026-05-28_bugs_triaged.md #6.1 must come from elsewhere
    // (transport, disk slowness, antivirus) — log per-phase timings so a
    // recurrence has actionable data.
    let t_start = std::time::Instant::now();
    let root = storage::vault_path(&app, &args.vault_id)?;
    let t_resolved = t_start.elapsed();
    let abs = safe_vault_abs_for_write(&root, &args.note_path)?;
    let dir = abs.parent().ok_or("invalid note path")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if abs.exists() {
        return Err("note already exists".to_string());
    }
    let bytes_len = args.initial_markdown.len();
    let t_pre_write = t_start.elapsed();
    io_utils::atomic_write(&abs, args.initial_markdown.as_bytes())?;
    let t_written = t_start.elapsed();
    let note = build_note_meta(&root, &args.note_path, None)?;
    invalidate_note_parent_folder_cache(&args.vault_id, &note.path);
    emit_metadata_changed(
        &app,
        MetadataChangedEvent::Upsert {
            vault_id: args.vault_id,
            path: note.path.clone(),
        },
    );
    let t_total = t_start.elapsed();
    log::debug!(
        "create_note timing path={} bytes={bytes_len} resolve={}ms pre_write={}ms write={}ms total={}ms",
        note.path,
        t_resolved.as_millis(),
        t_pre_write.as_millis(),
        (t_written - t_pre_write).as_millis(),
        t_total.as_millis()
    );
    Ok(note)
}

#[derive(Debug, Deserialize, Type)]
pub struct WriteImageAssetArgs {
    pub vault_id: String,
    pub note_path: String,
    pub mime_type: String,
    pub file_name: Option<String>,
    pub bytes: Vec<u8>,
    #[serde(default)]
    pub custom_filename: Option<String>,
    #[serde(default)]
    pub attachment_folder: Option<String>,
    #[serde(default)]
    pub target_folder: Option<String>,
    #[serde(default)]
    pub save_to_target_folder: bool,
    #[serde(default)]
    pub subfolder: Option<String>,
}

fn image_extension(mime_type: &str, file_name: Option<&str>) -> String {
    let from_name = file_name
        .and_then(|name| Path::new(name).extension())
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .filter(|ext| !ext.is_empty());
    if let Some(ext) = from_name {
        return ext;
    }

    match mime_type.to_ascii_lowercase().as_str() {
        "image/jpeg" => "jpg".to_string(),
        "image/png" => "png".to_string(),
        "image/gif" => "gif".to_string(),
        "image/webp" => "webp".to_string(),
        "image/bmp" => "bmp".to_string(),
        "image/svg+xml" => "svg".to_string(),
        _ => "png".to_string(),
    }
}

fn sanitize_stem(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c.to_ascii_lowercase());
            continue;
        }

        if !out.ends_with('-') {
            out.push('-');
        }
    }

    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "image".to_string()
    } else {
        trimmed
    }
}

// Checked-then-written without a lock (TOCTOU): acceptable for a single-user desktop app.
pub(crate) fn filename_candidates(filename: &str) -> impl Iterator<Item = String> + '_ {
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);
    let ext = path.extension().and_then(|e| e.to_str());
    std::iter::once(filename.to_string()).chain(suffixed_name_candidates(stem, ext))
}

pub(crate) fn folder_name_candidates(name: &str) -> impl Iterator<Item = String> + '_ {
    std::iter::once(name.to_string()).chain(suffixed_name_candidates(name, None))
}

fn suffixed_name_candidates<'a>(
    stem: &'a str,
    ext: Option<&'a str>,
) -> impl Iterator<Item = String> + 'a {
    let with_suffix = move |suffix: String| match ext {
        Some(ext) => format!("{stem}-{suffix}.{ext}"),
        None => format!("{stem}-{suffix}"),
    };
    (2..10_000u32)
        .map(move |counter| with_suffix(counter.to_string()))
        .chain(std::iter::once_with(move || {
            with_suffix(storage::now_ms().to_string())
        }))
}

/// Claims a free name in `dir` by creating it with O_EXCL, so concurrent
/// writers can never be handed the same name. The caller overwrites the
/// empty placeholder and must remove it if that write fails.
pub(crate) fn reserve_unique_filename(dir: &Path, filename: &str) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for candidate in filename_candidates(filename) {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(&candidate))
        {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err(format!("no free filename for {filename}"))
}

#[tauri::command]
#[specta::specta]
pub async fn write_image_asset(
    args: WriteImageAssetArgs,
    app: AppHandle,
) -> Result<String, String> {
    crate::shared::blocking::blocking("write_image_asset", move || {
        write_image_asset_inner(args, app)
    })
    .await
}

pub(crate) fn asset_dir(args: &WriteImageAssetArgs) -> Result<PathBuf, String> {
    let attachment_folder = args.attachment_folder.as_deref().unwrap_or(".assets");
    if attachment_folder.contains('/')
        || attachment_folder.contains('\\')
        || attachment_folder.starts_with("..")
    {
        return Err("invalid attachment folder name".to_string());
    }

    let mut dir = if args.save_to_target_folder {
        args.target_folder
            .as_deref()
            .map(str::trim)
            .filter(|folder| !folder.is_empty())
            .map(PathBuf::from)
            .unwrap_or_default()
    } else {
        match args
            .target_folder
            .as_deref()
            .map(str::trim)
            .filter(|folder| !folder.is_empty())
        {
            Some(target_folder) => PathBuf::from(target_folder).join(attachment_folder),
            None => PathBuf::from(attachment_folder),
        }
    };

    if let Some(subfolder) = args.subfolder.as_deref() {
        let subfolder = subfolder.trim();
        if subfolder.is_empty()
            || subfolder == "."
            || subfolder == ".."
            || subfolder.contains('/')
            || subfolder.contains('\\')
        {
            return Err("invalid asset subfolder name".to_string());
        }
        dir = dir.join(subfolder);
    }
    Ok(dir)
}

pub(crate) fn custom_asset_filename(
    args: &WriteImageAssetArgs,
    custom_filename: &str,
) -> Result<String, String> {
    if args.save_to_target_folder {
        if custom_filename.trim().is_empty()
            || custom_filename == "."
            || custom_filename == ".."
            || custom_filename.contains('/')
            || custom_filename.contains('\\')
            || custom_filename.contains('\0')
        {
            return Err("invalid custom filename".to_string());
        }
        return Ok(custom_filename.to_string());
    }

    let sanitized = custom_filename.replace('/', "").replace('\\', "");
    let sanitized = sanitized.trim_start_matches('.');
    if sanitized.is_empty() {
        return Err("invalid custom filename".to_string());
    }
    let has_extension = Path::new(sanitized)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| !e.is_empty());
    if has_extension {
        Ok(sanitized.to_string())
    } else {
        let ext = image_extension(&args.mime_type, args.file_name.as_deref());
        Ok(format!("{}.{}", sanitized, ext))
    }
}

pub fn write_image_asset_inner(
    args: WriteImageAssetArgs,
    app: AppHandle,
) -> Result<String, String> {
    log::debug!(
        "Writing image asset vault_id={} note_path={}",
        args.vault_id,
        args.note_path
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    let _ = safe_vault_abs_for_write(&root, &args.note_path)?;

    let note_rel = PathBuf::from(&args.note_path);
    let note_stem = note_rel
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("image");

    let asset_dir = asset_dir(&args)?;

    let filename = if let Some(custom_filename) = args.custom_filename.as_deref() {
        custom_asset_filename(&args, custom_filename)?
    } else {
        let source_stem = args
            .file_name
            .as_deref()
            .and_then(|name| Path::new(name).file_stem())
            .and_then(|stem| stem.to_str())
            .unwrap_or(note_stem);
        let ext = image_extension(&args.mime_type, args.file_name.as_deref());
        if args.subfolder.is_some() {
            format!("{}.{}", sanitize_stem(source_stem), ext)
        } else {
            format!(
                "{}-{}.{}",
                sanitize_stem(source_stem),
                storage::now_ms(),
                ext
            )
        }
    };

    let probe = storage::normalize_relative_path(&asset_dir.join(&filename));
    let probe_abs = safe_vault_abs_for_write(&root, &probe)?;
    let dir_abs = probe_abs.parent().ok_or("invalid asset path")?;
    let filename = reserve_unique_filename(dir_abs, &filename)?;
    let abs = dir_abs.join(&filename);

    if let Err(error) = io_utils::atomic_write(&abs, args.bytes) {
        let _ = std::fs::remove_file(&abs);
        return Err(error);
    }

    Ok(storage::normalize_relative_path(&asset_dir.join(filename)))
}

#[derive(Debug, Deserialize, Type)]
pub struct NoteRenameArgs {
    pub vault_id: String,
    pub from: String,
    pub to: String,
}

pub(crate) fn rename_with_temp_path(from_abs: &Path, to_abs: &Path) -> Result<(), String> {
    if from_abs == to_abs {
        return Ok(());
    }

    let from_parent = from_abs.parent().ok_or("invalid source path")?;
    let from_name = from_abs
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("invalid source filename")?;

    let mut temp_abs = from_parent.join(format!(".{}.rename.{}.tmp", from_name, storage::now_ms()));
    let mut attempt = 0usize;
    while temp_abs.exists() {
        attempt += 1;
        temp_abs = from_parent.join(format!(
            ".{}.rename.{}.{}.tmp",
            from_name,
            storage::now_ms(),
            attempt
        ));
    }

    std::fs::rename(from_abs, &temp_abs).map_err(|e| e.to_string())?;

    if let Err(step_two_error) = std::fs::rename(&temp_abs, to_abs) {
        let rollback_error = std::fs::rename(&temp_abs, from_abs).err();
        if let Some(rollback_error) = rollback_error {
            return Err(format!(
                "rename failed: {}; rollback failed: {}",
                step_two_error, rollback_error
            ));
        }
        return Err(step_two_error.to_string());
    }

    Ok(())
}

pub fn copy_file_bytes(from: &Path, to: &Path, overwrite: bool) -> Result<(), String> {
    let source = from.canonicalize().map_err(|e| e.to_string())?;
    if to.canonicalize().ok().as_ref() == Some(&source) {
        return Err("source and destination are the same file".to_string());
    }
    if to.exists() && !overwrite {
        return Err("file already exists".to_string());
    }
    let parent = to.parent().ok_or("invalid destination path")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut input = std::fs::File::open(&source).map_err(|e| e.to_string())?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut staged).map_err(|e| e.to_string())?;
    let permissions = std::fs::metadata(to)
        .or_else(|_| std::fs::metadata(&source))
        .map_err(|e| e.to_string())?
        .permissions();
    staged
        .as_file()
        .set_permissions(permissions)
        .map_err(|e| e.to_string())?;
    staged.as_file().sync_all().map_err(|e| e.to_string())?;
    if overwrite {
        staged.persist(to).map_err(|e| e.error.to_string())?;
    } else {
        staged.persist_noclobber(to).map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                "file already exists".to_string()
            } else {
                e.error.to_string()
            }
        })?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn copy_file(
    app: AppHandle,
    vault_id: String,
    from: String,
    to: String,
    overwrite: bool,
) -> Result<(), String> {
    crate::shared::blocking::blocking("copy_file", move || {
        let root = storage::vault_path(&app, &vault_id)?;
        let source = if Path::new(&from).is_absolute() {
            PathBuf::from(&from)
        } else {
            safe_vault_abs(&root, &from)?
        };
        let target = if Path::new(&to).is_absolute() {
            PathBuf::from(&to)
        } else {
            safe_vault_abs_for_write(&root, &to)?
        };
        copy_file_bytes(&source, &target, overwrite)?;
        invalidate_note_parent_folder_cache(&vault_id, &to);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_note(args: NoteRenameArgs, app: AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("rename_note", move || {
        let _locks = lock_every_note();
        rename_note_inner(args, app)
    })
    .await
}

pub(crate) fn ensure_free_rename_target(from_abs: &Path, to_abs: &Path) -> Result<(), String> {
    let is_case_change = || {
        from_abs.to_string_lossy().to_lowercase() == to_abs.to_string_lossy().to_lowercase()
            && from_abs.canonicalize().ok() == to_abs.canonicalize().ok()
    };
    if std::fs::symlink_metadata(to_abs).is_err()
        || is_same_entry(from_abs, to_abs)
        || is_case_change()
    {
        return Ok(());
    }
    Err("note already exists".to_string())
}

pub fn rename_note_inner(args: NoteRenameArgs, app: AppHandle) -> Result<(), String> {
    log::info!(
        "Renaming note vault_id={} from={} to={}",
        args.vault_id,
        args.from,
        args.to
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    let from_abs = safe_vault_abs(&root, &args.from)?;
    let to_abs = safe_vault_rename_target_abs(&root, &args.to)?;
    ensure_free_rename_target(&from_abs, &to_abs)?;
    let dir = to_abs.parent().ok_or("invalid destination path")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    rename_with_temp_path(&from_abs, &to_abs)?;
    invalidate_note_parent_folder_cache(&args.vault_id, &args.from);
    let from_parent = parent_folder_path(&args.from);
    let to_parent = parent_folder_path(&args.to);
    if to_parent != from_parent {
        invalidate_folder_cache(&args.vault_id, &to_parent);
    }
    emit_metadata_changed(
        &app,
        MetadataChangedEvent::Rename {
            vault_id: args.vault_id,
            path: args.to,
            old_path: args.from,
        },
    );
    Ok(())
}

#[derive(Debug, Deserialize, Type)]
pub struct NoteDeleteArgs {
    pub vault_id: String,
    pub note_id: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "event_type", rename_all = "snake_case")]
pub enum MetadataChangedEvent {
    Upsert {
        vault_id: String,
        path: String,
    },
    Rename {
        vault_id: String,
        path: String,
        old_path: String,
    },
    Delete {
        vault_id: String,
        path: String,
    },
}

pub(crate) fn emit_metadata_changed(app: &AppHandle, event: MetadataChangedEvent) {
    let _ = app.emit("metadata-changed", event);
}

#[derive(Debug, Clone)]
pub(crate) struct FolderEntry {
    pub(crate) name: String,
    pub(crate) is_dir: bool,
}

#[derive(Debug, Clone)]
struct FolderCacheEntry {
    items: Arc<[FolderEntry]>,
    cached_at: Instant,
    last_accessed: Instant,
}

const FOLDER_CACHE_TTL_SECS: u64 = 30;
const FOLDER_CACHE_MAX_ENTRIES: usize = 64;

static FOLDER_CACHE: OnceLock<Mutex<HashMap<String, FolderCacheEntry>>> = OnceLock::new();

fn folder_cache() -> &'static Mutex<HashMap<String, FolderCacheEntry>> {
    FOLDER_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn purge_expired_folder_cache(cache: &mut HashMap<String, FolderCacheEntry>) {
    cache.retain(|_, entry| entry.cached_at.elapsed().as_secs() < FOLDER_CACHE_TTL_SECS);
}

fn evict_folder_cache_if_needed(cache: &mut HashMap<String, FolderCacheEntry>) {
    while cache.len() > FOLDER_CACHE_MAX_ENTRIES {
        let oldest = cache
            .iter()
            .min_by_key(|(_, entry)| entry.last_accessed)
            .map(|(key, _)| key.clone());
        if let Some(key) = oldest {
            cache.remove(&key);
        } else {
            break;
        }
    }
}

pub(crate) fn invalidate_folder_cache(vault_id: &str, folder_path: &str) {
    if let Ok(mut cache) = folder_cache().lock() {
        let prefix = format!("{}:{}:", vault_id, folder_path);
        cache.retain(|key, _| !key.starts_with(&prefix));
    }
}

fn clear_folder_cache_for_vault(vault_id: &str) {
    if let Ok(mut cache) = folder_cache().lock() {
        let prefix = format!("{}:", vault_id);
        cache.retain(|key, _| !key.starts_with(&prefix));
    }
}

#[tauri::command]
#[specta::specta]
pub async fn clear_folder_cache(vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("clear_folder_cache", move || {
        clear_folder_cache_inner(vault_id)
    })
    .await
}

pub fn clear_folder_cache_inner(vault_id: String) -> Result<(), String> {
    log::debug!("Clearing folder cache vault_id={}", vault_id);
    clear_folder_cache_for_vault(&vault_id);
    Ok(())
}

fn parent_folder_path(path: &str) -> String {
    path.rsplit_once('/')
        .map(|(parent, _)| parent.to_string())
        .unwrap_or_default()
}

fn invalidate_note_parent_folder_cache(vault_id: &str, note_path: &str) {
    let parent = parent_folder_path(note_path);
    invalidate_folder_cache(vault_id, &parent);
}

fn invalidate_folder_parent_cache(vault_id: &str, folder_path: &str) {
    let parent = parent_folder_path(folder_path);
    invalidate_folder_cache(vault_id, &parent);
}

pub(crate) fn scan_folder_entries(
    root: &Path,
    target: &Path,
    ignore_matcher: &vault_ignore::VaultIgnoreMatcher,
    show_hidden_files: bool,
) -> Result<Vec<FolderEntry>, String> {
    let mut items = Vec::new();

    for entry in std::fs::read_dir(target).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if constants::is_excluded_folder(&name) {
            continue;
        }
        if !show_hidden_files && name.starts_with('.') {
            continue;
        }

        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        let is_dir = if file_type.is_symlink() {
            match std::fs::metadata(entry.path()) {
                Ok(m) => m.is_dir(),
                Err(_) => continue, // broken symlink
            }
        } else {
            file_type.is_dir()
        };
        if ignore_matcher.is_ignored(root, &entry.path(), is_dir) {
            continue;
        }

        items.push(FolderEntry { name, is_dir });
    }

    items.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a
            .name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.name.cmp(&b.name)),
    });

    if items.len() > constants::MAX_DIR_ENTRIES {
        log::warn!(
            "scan_folder_entries: truncating {} entries to {}",
            items.len(),
            constants::MAX_DIR_ENTRIES
        );
        items.truncate(constants::MAX_DIR_ENTRIES);
    }

    Ok(items)
}

pub(crate) fn get_or_scan_folder_entries(
    cache_key: &str,
    root: &Path,
    target: &Path,
    ignore_matcher: &vault_ignore::VaultIgnoreMatcher,
    show_hidden_files: bool,
) -> Result<Arc<[FolderEntry]>, String> {
    {
        let mut cache = folder_cache().lock().map_err(|e| e.to_string())?;
        purge_expired_folder_cache(&mut cache);
        if let Some(entry) = cache.get_mut(cache_key) {
            entry.last_accessed = Instant::now();
            return Ok(Arc::clone(&entry.items));
        }
    }

    let items = scan_folder_entries(root, target, ignore_matcher, show_hidden_files)?;
    let items = Arc::<[FolderEntry]>::from(items);
    let now = Instant::now();

    let mut cache = folder_cache().lock().map_err(|e| e.to_string())?;
    purge_expired_folder_cache(&mut cache);
    cache.insert(
        cache_key.to_string(),
        FolderCacheEntry {
            items: Arc::clone(&items),
            cached_at: now,
            last_accessed: now,
        },
    );
    evict_folder_cache_if_needed(&mut cache);

    Ok(items)
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FolderContents {
    pub notes: Vec<NoteMeta>,
    pub files: Vec<FileMeta>,
    pub subfolders: Vec<String>,
    pub folder_notes: Vec<NoteMeta>,
    pub total_count: usize,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FolderStats {
    pub note_count: usize,
    pub folder_count: usize,
}

#[tauri::command]
#[specta::specta]
pub async fn delete_note(args: NoteDeleteArgs, app: AppHandle) -> Result<TrashedEntry, String> {
    crate::shared::blocking::blocking("delete_note", move || {
        let root = storage::vault_path(&app, &args.vault_id)?;
        let _lock = lock_note(&safe_vault_abs(&root, &args.note_id)?);
        delete_note_inner(args, app)
    })
    .await
}

pub(crate) fn vault_and_trash_roots(
    app: &AppHandle,
    vault_id: &str,
) -> Result<(PathBuf, PathBuf), String> {
    let (vault_root, trash_root) = vault_and_unfollowed_trash_roots(app, vault_id)?;
    let approvals = link_approval::link_approvals(app)?;
    let trash_root =
        link_approval::trash_root_behind_link(&approvals, vault_id, &vault_root, trash_root);
    Ok((vault_root, trash_root))
}

/// The purge asks nobody, so it gets the path that a link still refuses.
fn vault_and_unfollowed_trash_roots(
    app: &AppHandle,
    vault_id: &str,
) -> Result<(PathBuf, PathBuf), String> {
    let store = storage::load_store(app)?;
    let entry = store
        .vaults
        .iter()
        .find(|entry| entry.vault.id == vault_id)
        .ok_or("vault not found")?;
    let vault_root = PathBuf::from(&entry.vault.path);
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let trash_root = trash::trash_root(&entry.vault.mode, &vault_root, &home, vault_id);
    Ok((vault_root, trash_root))
}

pub fn delete_note_inner(args: NoteDeleteArgs, app: AppHandle) -> Result<TrashedEntry, String> {
    log::info!(
        "Deleting note vault_id={} note_id={}",
        args.vault_id,
        args.note_id
    );
    let (root, trash_root) = vault_and_trash_roots(&app, &args.vault_id)?;
    let trashed = trash_file(&root, &trash_root, &args.note_id)?;
    invalidate_note_parent_folder_cache(&args.vault_id, &args.note_id);
    emit_metadata_changed(
        &app,
        MetadataChangedEvent::Delete {
            vault_id: args.vault_id,
            path: args.note_id,
        },
    );
    Ok(trashed)
}

#[tauri::command]
#[specta::specta]
pub async fn list_folders(app: AppHandle, vault_id: String) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("list_folders", move || list_folders_inner(app, vault_id))
        .await
}

pub fn list_folders_inner(app: AppHandle, vault_id: String) -> Result<Vec<String>, String> {
    log::info!("list_folders phase=begin vault_id={}", vault_id);
    let root = storage::vault_path(&app, &vault_id)?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;
    let mut out = Vec::new();

    for entry in WalkDir::new(&root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(&root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_dir() || entry.path() == root.as_path() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&root)
            .map_err(|e| e.to_string())?;
        out.push(storage::normalize_relative_path(rel));
    }

    out.sort();
    Ok(out)
}

#[derive(Debug, Deserialize, Type)]
pub struct FolderCreateArgs {
    pub vault_id: String,
    pub parent_path: String,
    pub folder_name: String,
}

#[tauri::command]
#[specta::specta]
pub async fn create_folder(args: FolderCreateArgs, app: AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("create_folder", move || create_folder_inner(args, app)).await
}

pub fn create_folder_inner(args: FolderCreateArgs, app: AppHandle) -> Result<(), String> {
    log::debug!(
        "Creating folder vault_id={} parent_path={} folder_name={}",
        args.vault_id,
        args.parent_path,
        args.folder_name
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    let parent = resolve_folder_abs(&root, &args.parent_path)?;
    ensure_directory(&parent, "parent path is not a directory")?;
    if args.folder_name.contains('/')
        || args.folder_name.contains('\\')
        || args.folder_name.starts_with('.')
    {
        return Err("invalid folder name".to_string());
    }
    let target = parent.join(&args.folder_name);
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    invalidate_folder_cache(&args.vault_id, &args.parent_path);
    Ok(())
}

#[derive(Debug, Deserialize, Type)]
pub struct FolderRenameArgs {
    pub vault_id: String,
    pub from_path: String,
    pub to_path: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct MoveItem {
    pub path: String,
    pub is_folder: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MoveConflictPolicy {
    Fail,
    Replace,
    KeepBoth,
}

#[derive(Debug, Deserialize, Type)]
pub struct MoveItemsArgs {
    pub vault_id: String,
    pub items: Vec<MoveItem>,
    pub target_folder: String,
    pub on_conflict: MoveConflictPolicy,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct MoveItemResult {
    pub path: String,
    pub new_path: String,
    pub success: bool,
    pub error: Option<String>,
    pub target_exists: bool,
    pub replaced_trash_id: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingMove {
    item: MoveItem,
    destination_path: String,
}

struct MoveRefusal {
    message: String,
    target_exists: bool,
}

impl MoveRefusal {
    fn existing_target() -> Self {
        MoveRefusal {
            message: "target already exists".to_string(),
            target_exists: true,
        }
    }
}

impl From<String> for MoveRefusal {
    fn from(message: String) -> Self {
        MoveRefusal {
            message,
            target_exists: false,
        }
    }
}

impl From<&str> for MoveRefusal {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

fn move_target_path(target_folder: &str, source_path: &str) -> Result<String, String> {
    let leaf = Path::new(source_path)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("invalid source path")?;
    if target_folder.is_empty() {
        Ok(leaf.to_string())
    } else {
        Ok(format!("{}/{}", target_folder, leaf))
    }
}

fn is_descendant_path(path: &str, parent: &str) -> bool {
    if parent.is_empty() {
        return false;
    }
    path == parent || path.starts_with(&format!("{}/", parent))
}

// A link resolves to its target, but it is an entry of its own: a rename onto
// the target destroys the target.
pub(crate) fn is_same_entry(source_abs: &Path, target_abs: &Path) -> bool {
    !source_abs.is_symlink()
        && !target_abs.is_symlink()
        && matches!(
            (source_abs.canonicalize(), target_abs.canonicalize()),
            (Ok(source), Ok(target)) if source == target
        )
}

fn ensure_replaceable_move_target(
    source_is_folder: bool,
    source_abs: &Path,
    target_abs: &Path,
) -> Result<(), String> {
    let target_is_dir = std::fs::metadata(target_abs)
        .map_err(|e| e.to_string())?
        .is_dir();
    if source_is_folder && !target_is_dir {
        return Err("cannot overwrite file with folder".to_string());
    }
    if !source_is_folder && target_is_dir {
        return Err("cannot overwrite folder with note".to_string());
    }
    let source_canon = source_abs.canonicalize().map_err(|e| e.to_string())?;
    let target_canon = target_abs.canonicalize().map_err(|e| e.to_string())?;
    if source_canon == target_canon {
        return Err("cannot replace an item with a link to the same item".to_string());
    }
    if source_canon.starts_with(target_canon) {
        return Err("cannot replace a folder that contains the moved item".to_string());
    }
    Ok(())
}

// Applies to items that already moved also, so the result does not depend on the
// order of the selection.
fn holds_other_selected_item(items: &[MoveItem], item: &MoveItem, target_path: &str) -> bool {
    let target_key = target_path.to_lowercase();
    items.iter().any(|other| {
        other.path != item.path && is_descendant_path(&other.path.to_lowercase(), &target_key)
    })
}

fn free_move_destination(
    root: &Path,
    target_folder: &str,
    item: &MoveItem,
) -> Result<String, String> {
    let leaf = move_target_path("", &item.path)?;
    let candidates: Box<dyn Iterator<Item = String> + '_> = if item.is_folder {
        Box::new(folder_name_candidates(&leaf))
    } else {
        Box::new(filename_candidates(&leaf))
    };
    for candidate in candidates {
        let destination = move_target_path(target_folder, &candidate)?;
        let destination_abs = safe_vault_rename_target_abs(root, &destination)?;
        if std::fs::symlink_metadata(&destination_abs).is_err() {
            return Ok(destination);
        }
    }
    Err(format!("no free name for {leaf}"))
}

fn replace_move_target(
    root: &Path,
    trash_root: &Path,
    source_abs: &Path,
    destination_abs: &Path,
    destination_path: &str,
) -> Result<String, String> {
    let trash_id = trash::move_to_trash(
        trash_root,
        destination_abs,
        destination_path,
        storage::now_ms(),
    )?
    .trash_id;
    if let Err(move_error) = rename_with_temp_path(source_abs, destination_abs) {
        return Err(
            match trash::restore_from_trash(trash_root, root, &trash_id) {
                Ok(_) => move_error,
                Err(restore_error) => format!(
                    "{move_error}; {destination_path} stays in trash entry {trash_id}: {restore_error}"
                ),
            },
        );
    }
    Ok(trash_id)
}

fn move_pending_item(
    root: &Path,
    trash_root: &Path,
    args: &MoveItemsArgs,
    pending: &PendingMove,
    placed_paths: &HashSet<String>,
) -> Result<(String, Option<String>), MoveRefusal> {
    let item = &pending.item;
    let destination_path = &pending.destination_path;
    let source_abs = safe_vault_abs(root, &item.path)?;
    let destination_abs = safe_vault_rename_target_abs(root, destination_path)?;
    if let Some(parent_abs) = destination_abs.parent() {
        std::fs::create_dir_all(parent_abs).map_err(|e| e.to_string())?;
    }

    let is_occupied = std::fs::symlink_metadata(&destination_abs).is_ok();
    let is_placed_by_this_move = placed_paths.contains(&destination_path.to_lowercase());
    if is_occupied && args.on_conflict == MoveConflictPolicy::Fail && !is_placed_by_this_move {
        return Err(MoveRefusal::existing_target());
    }
    if !is_occupied || is_same_entry(&source_abs, &destination_abs) {
        rename_with_temp_path(&source_abs, &destination_abs)?;
        return Ok((destination_path.clone(), None));
    }
    if args.on_conflict == MoveConflictPolicy::KeepBoth {
        let free_path = free_move_destination(root, &args.target_folder, item)?;
        let free_abs = safe_vault_rename_target_abs(root, &free_path)?;
        rename_with_temp_path(&source_abs, &free_abs)?;
        return Ok((free_path, None));
    }

    if is_placed_by_this_move {
        return Err("another moved item has the same name".into());
    }
    ensure_replaceable_move_target(item.is_folder, &source_abs, &destination_abs)?;
    if holds_other_selected_item(&args.items, item, destination_path) {
        return Err("cannot replace an item that is or contains another selected item".into());
    }
    let trash_id = replace_move_target(
        root,
        trash_root,
        &source_abs,
        &destination_abs,
        destination_path,
    )?;
    Ok((destination_path.clone(), Some(trash_id)))
}

fn move_failure(
    path: &str,
    new_path: impl Into<String>,
    refusal: impl Into<MoveRefusal>,
) -> MoveItemResult {
    let MoveRefusal {
        message,
        target_exists,
    } = refusal.into();
    MoveItemResult {
        path: path.to_string(),
        new_path: new_path.into(),
        success: false,
        error: Some(message),
        target_exists,
        replaced_trash_id: None,
    }
}

fn move_success(
    path: String,
    new_path: String,
    replaced_trash_id: Option<String>,
) -> MoveItemResult {
    MoveItemResult {
        path,
        new_path,
        success: true,
        error: None,
        target_exists: false,
        replaced_trash_id,
    }
}

fn collect_nested_move_sources(
    items: &[MoveItem],
    folder_path: &str,
    invalid_sources: &mut Vec<String>,
) {
    for other in items {
        if other.path == folder_path {
            continue;
        }
        if is_descendant_path(&other.path, folder_path) {
            invalid_sources.push(other.path.clone());
        }
    }
}

fn collect_pending_moves(
    root: &Path,
    args: &MoveItemsArgs,
) -> Result<(Vec<MoveItemResult>, Vec<PendingMove>), String> {
    let mut results = Vec::with_capacity(args.items.len());
    let mut candidates: Vec<PendingMove> = Vec::new();
    let mut invalid_sources: Vec<String> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();

    for item in &args.items {
        if !seen_paths.insert(item.path.to_lowercase()) {
            results.push(move_failure(
                &item.path,
                item.path.clone(),
                "duplicate item path",
            ));
            continue;
        }

        if item.path.is_empty() {
            results.push(move_failure(
                &item.path,
                item.path.clone(),
                "cannot move vault root",
            ));
            continue;
        }

        if item.is_folder && is_descendant_path(&args.target_folder, &item.path) {
            results.push(move_failure(
                &item.path,
                item.path.clone(),
                "cannot move folder into itself",
            ));
            continue;
        }

        let source_abs = safe_vault_abs(root, &item.path)?;
        let source_meta = match std::fs::metadata(&source_abs) {
            Ok(meta) => meta,
            Err(error) => {
                results.push(move_failure(
                    &item.path,
                    item.path.clone(),
                    error.to_string(),
                ));
                continue;
            }
        };

        if item.is_folder && !source_meta.is_dir() {
            results.push(move_failure(
                &item.path,
                item.path.clone(),
                "source is not a directory",
            ));
            continue;
        }

        if !item.is_folder && !source_meta.is_file() {
            results.push(move_failure(
                &item.path,
                item.path.clone(),
                "source is not a file",
            ));
            continue;
        }

        let destination_path = move_target_path(&args.target_folder, &item.path)?;
        if destination_path == item.path {
            results.push(move_failure(
                &item.path,
                destination_path,
                "item already in target folder",
            ));
            continue;
        }

        if item.is_folder {
            collect_nested_move_sources(&args.items, &item.path, &mut invalid_sources);
        }

        candidates.push(PendingMove {
            item: item.clone(),
            destination_path,
        });
    }

    let invalid_source_set: HashSet<String> = invalid_sources
        .into_iter()
        .map(|path| path.to_lowercase())
        .collect();
    let mut pending: Vec<PendingMove> = Vec::new();
    for candidate in candidates {
        if invalid_source_set.contains(&candidate.item.path.to_lowercase()) {
            results.push(move_failure(
                &candidate.item.path,
                candidate.destination_path,
                "item is contained within another moved folder",
            ));
            continue;
        }
        pending.push(candidate);
    }

    Ok((results, pending))
}

fn execute_pending_moves(
    root: &Path,
    trash_root: &Path,
    args: &MoveItemsArgs,
    pending: Vec<PendingMove>,
) -> Vec<MoveItemResult> {
    let mut placed_paths: HashSet<String> = HashSet::new();
    let mut results = Vec::with_capacity(pending.len());

    for pending_move in pending {
        let moved = move_pending_item(root, trash_root, args, &pending_move, &placed_paths);
        let PendingMove {
            item,
            destination_path,
        } = pending_move;
        results.push(match moved {
            Ok((new_path, replaced_trash_id)) => {
                placed_paths.insert(new_path.to_lowercase());
                move_success(item.path, new_path, replaced_trash_id)
            }
            Err(refusal) => move_failure(&item.path, destination_path, refusal),
        });
    }

    results
}

#[tauri::command]
#[specta::specta]
pub async fn move_items(
    args: MoveItemsArgs,
    app: AppHandle,
) -> Result<Vec<MoveItemResult>, String> {
    crate::shared::blocking::blocking("move_items", move || {
        let _locks = lock_every_note();
        move_items_inner(args, app)
    })
    .await
}

pub fn move_items_inner(
    args: MoveItemsArgs,
    app: AppHandle,
) -> Result<Vec<MoveItemResult>, String> {
    log::info!(
        "Moving items vault_id={} target_folder={} item_count={}",
        args.vault_id,
        args.target_folder,
        args.items.len()
    );
    let (root, trash_root) = vault_and_trash_roots(&app, &args.vault_id)?;
    move_items_in_vault(&root, &trash_root, &args)
}

pub(crate) fn move_items_in_vault(
    root: &Path,
    trash_root: &Path,
    args: &MoveItemsArgs,
) -> Result<Vec<MoveItemResult>, String> {
    let target_abs = resolve_folder_abs(root, &args.target_folder)?;
    ensure_directory(&target_abs, "target is not a directory")?;

    let (mut results, pending) = collect_pending_moves(root, args)?;
    results.extend(execute_pending_moves(root, trash_root, args, pending));

    for result in results.iter().filter(|result| result.success) {
        invalidate_folder_parent_cache(&args.vault_id, &result.path);
        invalidate_folder_parent_cache(&args.vault_id, &result.new_path);
    }
    if results.iter().any(|result| result.replaced_trash_id.is_some()) {
        clear_folder_cache_for_vault(&args.vault_id);
    }

    Ok(results)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_folder(args: FolderRenameArgs, app: AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("rename_folder", move || {
        let _locks = lock_every_note();
        rename_folder_inner(args, app)
    })
    .await
}

pub fn rename_folder_inner(args: FolderRenameArgs, app: AppHandle) -> Result<(), String> {
    log::debug!(
        "Renaming folder vault_id={} from_path={} to_path={}",
        args.vault_id,
        args.from_path,
        args.to_path
    );
    let root = storage::vault_path(&app, &args.vault_id)?;
    if args.from_path.is_empty() || args.to_path.is_empty() {
        return Err("cannot rename vault root".to_string());
    }
    let from_abs = safe_vault_abs(&root, &args.from_path)?;
    let to_abs = safe_vault_rename_target_abs(&root, &args.to_path)?;
    if !from_abs.is_dir() {
        return Err("source is not a directory".to_string());
    }
    if let Some(dir) = to_abs.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    rename_with_temp_path(&from_abs, &to_abs)?;
    invalidate_folder_parent_cache(&args.vault_id, &args.from_path);
    let from_parent = parent_folder_path(&args.from_path);
    let to_parent = parent_folder_path(&args.to_path);
    if to_parent != from_parent {
        invalidate_folder_cache(&args.vault_id, &to_parent);
    }
    Ok(())
}

#[derive(Debug, Deserialize, Type)]
pub struct FolderDeleteArgs {
    pub vault_id: String,
    pub folder_path: String,
}

#[tauri::command]
#[specta::specta]
pub async fn delete_folder(args: FolderDeleteArgs, app: AppHandle) -> Result<TrashedEntry, String> {
    crate::shared::blocking::blocking("delete_folder", move || {
        let _locks = lock_every_note();
        delete_folder_inner(args, app)
    })
    .await
}

pub fn delete_folder_inner(args: FolderDeleteArgs, app: AppHandle) -> Result<TrashedEntry, String> {
    log::debug!(
        "Deleting folder vault_id={} folder_path={}",
        args.vault_id,
        args.folder_path
    );
    let (root, trash_root) = vault_and_trash_roots(&app, &args.vault_id)?;
    if args.folder_path.is_empty() {
        return Err("cannot delete vault root".to_string());
    }
    let abs = safe_vault_abs(&root, &args.folder_path)?;
    if !abs.is_dir() {
        return Err("path is not a directory".to_string());
    }

    // A delete that stops in the middle also changes the folder.
    let trashed = trash::move_to_trash(&trash_root, &abs, &args.folder_path, storage::now_ms());
    invalidate_folder_parent_cache(&args.vault_id, &args.folder_path);
    trashed
}

#[derive(Debug, Deserialize, Type)]
pub struct TrashRestoreArgs {
    pub vault_id: String,
    pub trash_id: String,
}

#[tauri::command]
#[specta::specta]
pub async fn restore_trashed_entry(
    args: TrashRestoreArgs,
    app: AppHandle,
) -> Result<RestoredEntry, String> {
    crate::shared::blocking::blocking("restore_trashed_entry", move || {
        let _locks = lock_every_note();
        restore_trashed_entry_inner(args, app)
    })
    .await
}

fn restore_trashed_entry_inner(
    args: TrashRestoreArgs,
    app: AppHandle,
) -> Result<RestoredEntry, String> {
    let (root, trash_root) = vault_and_trash_roots(&app, &args.vault_id)?;
    let restored = trash::restore_from_trash(&trash_root, &root, &args.trash_id)?;
    invalidate_folder_parent_cache(&args.vault_id, &restored.path);
    Ok(restored)
}

#[tauri::command]
#[specta::specta]
pub async fn list_trash(app: AppHandle, vault_id: String) -> Result<Vec<TrashListEntry>, String> {
    crate::shared::blocking::blocking("list_trash", move || {
        let (_, trash_root) = vault_and_trash_roots(&app, &vault_id)?;
        trash::list_trash(&trash_root)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_trashed_entries(
    app: AppHandle,
    vault_id: String,
    trash_ids: Vec<String>,
) -> Result<(), String> {
    crate::shared::blocking::blocking("delete_trashed_entries", move || {
        let _locks = lock_every_note();
        let (_, trash_root) = vault_and_trash_roots(&app, &vault_id)?;
        trash::delete_entries(&trash_root, &trash_ids)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn trash_vault_file(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<TrashedEntry, String> {
    crate::shared::blocking::blocking("trash_vault_file", move || {
        let (root, trash_root) = vault_and_trash_roots(&app, &vault_id)?;
        let trashed = trash_file(&root, &trash_root, &relative_path)?;
        invalidate_note_parent_folder_cache(&vault_id, &relative_path);
        Ok(trashed)
    })
    .await
}

pub(crate) fn trash_file(
    root: &Path,
    trash_root: &Path,
    relative_path: &str,
) -> Result<TrashedEntry, String> {
    let abs = safe_vault_abs(root, relative_path)?;
    if abs.is_dir() {
        return Err(format!("cannot delete {relative_path}: path is a directory"));
    }
    trash::move_to_trash(trash_root, &abs, relative_path, storage::now_ms())
}

#[tauri::command]
#[specta::specta]
pub async fn purge_expired_trash(app: AppHandle, vault_id: String) -> Result<usize, String> {
    crate::shared::blocking::blocking("purge_expired_trash", move || {
        let (root, trash_root) = vault_and_unfollowed_trash_roots(&app, &vault_id)?;
        if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Vault {
            io_utils::remove_old_staging_files(&root, std::time::SystemTime::now());
        }
        trash::purge_expired(&trash_root, &root, storage::now_ms())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn list_folder_contents(
    app: AppHandle,
    vault_id: String,
    folder_path: String,
    offset: usize,
    limit: usize,
    show_hidden_files: bool,
) -> Result<FolderContents, String> {
    crate::shared::blocking::blocking("list_folder_contents", move || {
        list_folder_contents_inner(app, vault_id, folder_path, offset, limit, show_hidden_files)
    })
    .await
}

pub fn list_folder_contents_inner(
    app: AppHandle,
    vault_id: String,
    folder_path: String,
    offset: usize,
    limit: usize,
    show_hidden_files: bool,
) -> Result<FolderContents, String> {
    log::info!(
        "list_folder_contents phase=begin vault_id={} folder_path={}",
        vault_id,
        folder_path
    );
    let root = storage::vault_path(&app, &vault_id)?;
    let target = resolve_folder_abs(&root, &folder_path)?;
    ensure_directory(&target, "not a directory")?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;

    let key = format!(
        "{}:{}:{}:{}",
        vault_id,
        folder_path,
        ignore_matcher.cache_token(),
        show_hidden_files
    );
    let items =
        get_or_scan_folder_entries(&key, &root, &target, &ignore_matcher, show_hidden_files)?;
    let total_count = items.len();
    let start = offset.min(total_count);
    let end = start.saturating_add(limit).min(total_count);

    let mut notes = Vec::new();
    let mut files = Vec::new();
    let mut subfolders = Vec::new();
    let mut folder_notes = Vec::new();

    let mut md_paths: Vec<String> = items[start..end]
        .iter()
        .filter(|e| !e.is_dir && e.name.ends_with(".md"))
        .map(|e| {
            if folder_path.is_empty() {
                e.name.clone()
            } else {
                format!("{}/{}", folder_path, e.name)
            }
        })
        .collect();
    md_paths.extend(items[start..end].iter().filter(|e| e.is_dir).filter_map(|e| {
        let rel = if folder_path.is_empty() {
            e.name.clone()
        } else {
            format!("{}/{}", folder_path, e.name)
        };
        folder_note_candidate(&root, &rel)
    }));

    let cached_meta = search_service::with_read_conn(&app, &vault_id, |conn| {
        search_db::get_cached_note_meta(conn, &md_paths)
    })
    .ok();

    // Resolved once for the whole page rather than per entry — see note_meta_from_index.
    let canonical_root = canonical_vault_root(&root)?;

    for entry in &items[start..end] {
        let rel = if folder_path.is_empty() {
            entry.name.clone()
        } else {
            format!("{}/{}", folder_path, entry.name)
        };

        if entry.is_dir {
            if let Some(candidate) = folder_note_candidate(&root, &rel) {
                folder_notes.push(note_meta_from_index(
                    &canonical_root,
                    &candidate,
                    cached_meta.as_ref(),
                )?);
            }
            subfolders.push(rel);
        } else if entry.name.ends_with(".md") {
            notes.push(note_meta_from_index(&canonical_root, &rel, cached_meta.as_ref())?);
        } else {
            let abs = root.join(&rel);
            let (mtime_ms, _, size_bytes) = file_meta(&abs)?;
            let ext = std::path::Path::new(&entry.name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_string();
            files.push(FileMeta {
                path: rel,
                name: entry.name.clone(),
                extension: ext,
                size_bytes,
                mtime_ms,
            });
        }
    }

    Ok(FolderContents {
        notes,
        files,
        subfolders,
        folder_notes,
        total_count,
        has_more: end < total_count,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_folder_stats(
    app: AppHandle,
    vault_id: String,
    folder_path: String,
) -> Result<FolderStats, String> {
    crate::shared::blocking::blocking("get_folder_stats", move || {
        get_folder_stats_inner(app, vault_id, folder_path)
    })
    .await
}

pub fn get_folder_stats_inner(
    app: AppHandle,
    vault_id: String,
    folder_path: String,
) -> Result<FolderStats, String> {
    log::info!(
        "get_folder_stats phase=begin vault_id={} folder_path={}",
        vault_id,
        folder_path
    );
    let root = storage::vault_path(&app, &vault_id)?;
    let target = resolve_folder_abs(&root, &folder_path)?;
    ensure_directory(&target, "not a directory")?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;

    let mut note_count = 0usize;
    let mut folder_count = 0usize;

    for entry in WalkDir::new(&target)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !name.starts_with('.')
                && !ignore_matcher.is_ignored(&root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if entry.path() == target.as_path() {
            continue;
        }

        if entry.file_type().is_file() {
            note_count += 1;
            continue;
        }

        if entry.file_type().is_dir() {
            folder_count += 1;
        }
    }

    Ok(FolderStats {
        note_count,
        folder_count,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn read_vault_file(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
    force: Option<bool>,
) -> Result<String, String> {
    crate::shared::blocking::blocking("read_vault_file", move || {
        read_vault_file_inner(app, vault_id, relative_path, force)
    })
    .await
}

pub fn read_vault_file_inner(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
    force: Option<bool>,
) -> Result<String, String> {
    log::info!(
        "read_vault_file phase=begin vault_id={} relative_path={}",
        vault_id,
        relative_path
    );
    let root = storage::vault_path(&app, &vault_id)?;
    read_vault_text(&safe_vault_abs(&root, &relative_path)?, force)
}

pub(crate) fn read_vault_text(abs: &Path, force: Option<bool>) -> Result<String, String> {
    let meta = std::fs::metadata(abs).map_err(|e| e.to_string())?;
    if !force.unwrap_or(false) && meta.len() > 5 * 1024 * 1024 {
        return Err(format!("file_too_large:{}", meta.len()));
    }

    if abs.extension().is_some_and(|ext| ext == "canvas") {
        return std::fs::read_to_string(abs).map_err(|e| format!("Cannot read UTF-8 board: {e}"));
    }
    io_utils::read_text_file(abs)
}

#[tauri::command]
#[specta::specta]
pub async fn read_absolute_text_file(path: String, force: Option<bool>) -> Result<String, String> {
    crate::shared::blocking::blocking("read_absolute_text_file", move || {
        read_absolute_text_file_inner(path, force)
    })
    .await
}

pub fn read_absolute_text_file_inner(path: String, force: Option<bool>) -> Result<String, String> {
    let abs = std::path::Path::new(&path);
    if !abs.is_absolute() {
        return Err("path must be absolute".to_string());
    }
    let meta = std::fs::metadata(abs).map_err(|e| e.to_string())?;
    if !force.unwrap_or(false) && meta.len() > 5 * 1024 * 1024 {
        return Err(format!("file_too_large:{}", meta.len()));
    }
    io_utils::read_text_file(abs)
}

#[tauri::command]
#[specta::specta]
pub async fn write_vault_file(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
    content: String,
    create_only: Option<bool>,
    expected_content: Option<String>,
) -> Result<(), String> {
    crate::shared::blocking::blocking("write_vault_file", move || {
        write_vault_file_inner(
            app, vault_id, relative_path, content, create_only.unwrap_or(false), expected_content,
        )
    })
    .await
}

fn write_vault_file_inner(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
    content: String,
    create_only: bool,
    expected_content: Option<String>,
) -> Result<(), String> {
    if relative_path.starts_with(constants::APP_DIR) {
        if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Browse {
            return Err("cannot write to .carbide/ in browse mode".to_string());
        }
    }
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = safe_vault_abs(&root, &relative_path)?;
    write_vault_text(&app.state(), &abs, &content, create_only, expected_content.as_deref())
}

pub(crate) fn write_vault_text(
    board: &WatchedBoard,
    abs: &Path,
    content: &str,
    create_only: bool,
    expected_content: Option<&str>,
) -> Result<(), String> {
    let _lock = lock_note(abs);
    if let Some(expected) = expected_content {
        if create_only {
            return Err("Cannot compare existing content when creating a file".into());
        }
        return board.save_local_board(abs, content, expected);
    }
    if create_only {
        return board
            .local_write(abs, || io_utils::create_file(abs, content.as_bytes()))?
            .ok_or_else(|| "This agent-managed canvas is watch-only".into());
    }
    board.write_local_file(abs, content.as_bytes())
}

#[tauri::command]
#[specta::specta]
pub async fn copy_vault_file_aside(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
    copy_path: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("copy_vault_file_aside", move || {
        if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Browse {
            return Err("cannot write to .carbide/ in browse mode".to_string());
        }
        copy_app_file_aside(
            &storage::vault_path(&app, &vault_id)?,
            &relative_path,
            &copy_path,
        )
    })
    .await
}

/// Copies the bytes of a file of the app folder to a new name in that folder.
/// Both real paths must be in the folder, so a link cannot bring in a note.
pub(crate) fn copy_app_file_aside(
    vault_root: &Path,
    relative_path: &str,
    copy_path: &str,
) -> Result<(), String> {
    let app_dir = canonical_vault_root(&vault_root.join(constants::APP_DIR))?;
    let source = safe_vault_abs(vault_root, relative_path)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let copy = safe_vault_abs(vault_root, copy_path)?;
    let copy_dir = copy
        .parent()
        .ok_or_else(|| format!("{copy_path}: the path has no folder"))?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !source.starts_with(&app_dir) || !copy_dir.starts_with(&app_dir) {
        return Err(format!(
            "cannot copy \"{relative_path}\" to \"{copy_path}\": the two paths must be in {}/",
            constants::APP_DIR
        ));
    }
    io_utils::copy_to_new_file(&source, &copy)
}

#[tauri::command]
#[specta::specta]
pub async fn write_bytes_to_path(path: String, data: Vec<u8>) -> Result<(), String> {
    crate::shared::blocking::blocking("write_bytes_to_path", move || {
        write_bytes_to_path_inner(path, data)
    })
    .await
}

pub fn write_bytes_to_path_inner(path: String, data: Vec<u8>) -> Result<(), String> {
    io_utils::atomic_write(&path, &data)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_vault_file(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("delete_vault_file", move || {
        delete_vault_file_inner(app, vault_id, relative_path)
    })
    .await
}

pub fn delete_vault_file_inner(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<(), String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = safe_vault_abs(&root, &relative_path)?;
    std::fs::remove_file(&abs).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn list_vault_files_by_extension(
    app: AppHandle,
    vault_id: String,
    extension: String,
) -> Result<Vec<FileMeta>, String> {
    crate::shared::blocking::blocking("list_vault_files_by_extension", move || {
        list_vault_files_by_extension_inner(app, vault_id, extension)
    })
    .await
}

pub fn list_vault_files_by_extension_inner(
    app: AppHandle,
    vault_id: String,
    extension: String,
) -> Result<Vec<FileMeta>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;
    let ext_lower = extension.to_lowercase();

    let mut results = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(&root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let file_ext = entry
            .path()
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if file_ext != ext_lower {
            continue;
        }
        let rel = match entry.path().strip_prefix(&root) {
            Ok(r) => storage::normalize_relative_path(r),
            Err(_) => continue,
        };
        let name = entry
            .path()
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let meta = entry.metadata().ok();
        let mtime_ms = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let size_bytes = meta.as_ref().map(|m| m.len() as i64).unwrap_or(0);

        results.push(FileMeta {
            path: rel,
            name,
            extension: ext_lower.clone(),
            size_bytes,
            mtime_ms,
        });
    }
    results.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(results)
}

const ASSET_IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "tiff", "avif",
];

#[tauri::command]
#[specta::specta]
pub async fn search_vault_assets(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: usize,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("search_vault_assets", move || {
        search_vault_assets_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn search_vault_assets_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: usize,
) -> Result<Vec<String>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let ignore_matcher = vault_ignore::load_vault_ignore_matcher(&app, &vault_id, &root)?;
    let query_lower = query.to_lowercase();
    let limit = if limit == 0 { 50 } else { limit };

    let mut results = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(&root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let ext = entry
            .path()
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !ASSET_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
            continue;
        }
        let rel = match entry.path().strip_prefix(&root) {
            Ok(r) => storage::normalize_relative_path(r),
            Err(_) => continue,
        };
        if !query_lower.is_empty() && !rel.to_lowercase().contains(&query_lower) {
            continue;
        }
        results.push(rel);
        if results.len() >= limit {
            break;
        }
    }
    Ok(results)
}
