use crate::features::git::service::has_held_edits;
use crate::features::notes::service as notes_service;
use crate::features::search::cjk_tokenizer::{self, is_cjk};
use crate::features::search::link_rewrite::{LinkResolver, LinkTarget};
use crate::features::search::model::{IndexNoteMeta, LineRange, ScopeFilter, SearchHit, SearchScope};
use crate::features::search::embed_scope::{note_embed_eligible, EmbeddingScope, NoteEmbedFacts};
use crate::features::search::embedding_model;
use crate::features::search::link_rewrite::FenceTracker;
use crate::features::search::text_extractor::{classify_file, FileCategory};
use crate::features::search::vector_db;
use crate::shared::constants;
use crate::shared::io_utils;
use crate::shared::storage;
use crate::shared::vault_ignore;
use fuzzy_matcher::skim::SkimMatcherV2;
use fuzzy_matcher::FuzzyMatcher;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use specta::Type;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

#[derive(Debug, Serialize, Type)]
pub struct SuggestionHit {
    pub note: IndexNoteMeta,
    pub score: f64,
}

#[derive(Debug, Serialize, Type)]
pub struct PlannedSuggestionHit {
    pub target_path: String,
    pub ref_count: i64,
}

#[derive(Debug, Serialize, Type)]
pub struct OrphanLink {
    pub target_path: String,
    pub ref_count: i64,
}

#[derive(Debug, Serialize, Type)]
pub struct TypeCount {
    pub name: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct VaultScanStats {
    pub note_count: usize,
    pub folder_count: usize,
}

pub struct VaultScanResult {
    pub indexable_files: Vec<PathBuf>,
    pub stats: VaultScanStats,
}

pub fn scan_vault(
    app: Option<&tauri::AppHandle>,
    vault_id: &str,
    root: &Path,
) -> Result<VaultScanResult, String> {
    let ignore_matcher = if let Some(app) = app {
        vault_ignore::load_vault_ignore_matcher(app, vault_id, root)?
    } else {
        vault_ignore::builtin_matcher()?
    };

    let mut files: Vec<PathBuf> = Vec::new();
    let mut note_count: usize = 0;
    let mut folder_count: usize = 0;

    for entry in WalkDir::new(root)
        .follow_links(true)
        .max_depth(constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !constants::is_excluded_folder(&name)
                && !ignore_matcher.is_ignored(root, e.path(), e.file_type().is_dir())
        })
        .filter_map(|e| e.ok())
    {
        if entry.path() == root {
            continue;
        }

        let name = entry.file_name().to_string_lossy();
        let is_hidden = name.starts_with('.');

        if entry.file_type().is_dir() {
            if !is_hidden {
                folder_count += 1;
            }
        } else if entry.file_type().is_file()
            && is_indexable(root, entry.path(), &ignore_matcher)
        {
            files.push(entry.path().to_path_buf());
            note_count += 1;
        }
    }

    files.sort();
    if files.len() > constants::MAX_INDEXABLE_FILES {
        log::warn!(
            "scan_vault: capping indexable files from {} to {}",
            files.len(),
            constants::MAX_INDEXABLE_FILES
        );
        files.truncate(constants::MAX_INDEXABLE_FILES);
    }
    Ok(VaultScanResult {
        indexable_files: files,
        stats: VaultScanStats {
            note_count,
            folder_count,
        },
    })
}

/// The per-file half of what the index will hold: a visible file that the
/// vault's ignore rules do not exclude. `scan_vault` and the direct upsert path
/// both go through this so a save cannot reinstate a row the next sync prunes.
/// `scan_vault` additionally prunes `constants::is_excluded_folder` directories
/// while walking, which this does not cover.
///
/// `root` and `path` must share a prefix; `is_ignored` returns `false` when
/// `strip_prefix` fails, so a mismatched pair silently disables the ignore half.
pub(crate) fn is_indexable(
    root: &Path,
    path: &Path,
    matcher: &vault_ignore::VaultIgnoreMatcher,
) -> bool {
    let hidden = path
        .file_name()
        .is_none_or(|name| name.to_string_lossy().starts_with('.'));
    !hidden && !matcher.is_ignored(root, path, false)
}

/// [`is_indexable`] for callers holding a root from the vault store and a path
/// from `safe_vault_abs`. The store keeps the root verbatim while
/// `safe_vault_abs` canonicalizes, so the two disagree on every save under a
/// symlinked vault path — and permanently on Windows, where `canonicalize`
/// yields a `\\?\` prefix the stored path never has.
pub(crate) fn is_indexable_from_stored_root(
    root: &Path,
    path: &Path,
    matcher: &vault_ignore::VaultIgnoreMatcher,
) -> bool {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    is_indexable(&root, path, matcher)
}

pub(crate) fn list_indexable_files(
    app: Option<&tauri::AppHandle>,
    vault_id: &str,
    root: &Path,
) -> Result<Vec<PathBuf>, String> {
    Ok(scan_vault(app, vault_id, root)?.indexable_files)
}

fn resolve_snippet_page_from_json(
    snippet: Option<&str>,
    body: Option<&str>,
    offsets_json: Option<&str>,
) -> Option<u32> {
    let snippet = snippet?;
    let body = body?;
    let offsets_json = offsets_json?;
    let offsets: Vec<usize> = serde_json::from_str(offsets_json).ok()?;
    crate::features::search::text_extractor::resolve_snippet_page(snippet, body, &offsets)
}

fn file_stem_string(abs: &Path) -> String {
    abs.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string()
}

fn is_canvas_file(abs: &Path) -> bool {
    let ext = abs.extension().and_then(|x| x.to_str()).unwrap_or("");
    matches!(ext, "canvas" | "excalidraw")
}

fn extract_indexable_body(abs: &Path, raw: &str) -> String {
    if is_canvas_file(abs) {
        match crate::features::canvas::canvas_link_extractor::extract_canvas_content(raw) {
            Ok(content) => content.text_body,
            Err(_) => String::new(),
        }
    } else {
        raw.to_string()
    }
}

fn note_name(path: &Path) -> String {
    if path.extension().and_then(|x| x.to_str()) == Some("md") {
        file_stem_string(path)
    } else {
        path.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string()
    }
}

pub(crate) fn extract_file_meta(abs: &Path, vault_root: &Path) -> Result<IndexNoteMeta, String> {
    let rel = abs.strip_prefix(vault_root).map_err(|e| e.to_string())?;
    let rel = storage::normalize_relative_path(rel);
    let name = note_name(abs);
    let (mtime_ms, ctime_ms, size_bytes) = notes_service::file_meta(abs)?;
    Ok(IndexNoteMeta {
        id: rel.clone(),
        path: rel,
        title: name.clone(),
        name,
        mtime_ms,
        ctime_ms,
        size_bytes,
        blurb: String::new(),
        file_type: None,
        source: None,
    })
}

#[allow(dead_code)]
pub(crate) fn extract_meta(abs: &Path, vault_root: &Path) -> Result<IndexNoteMeta, String> {
    let mut meta = extract_file_meta(abs, vault_root)?;
    meta.title = notes_service::extract_title(abs);
    Ok(meta)
}

fn extract_title_from_markdown(markdown: &str) -> Option<String> {
    let mut in_frontmatter = false;
    let mut seen_frontmatter_start = false;
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed == "---" {
            if !seen_frontmatter_start {
                in_frontmatter = true;
                seen_frontmatter_start = true;
                continue;
            } else if in_frontmatter {
                in_frontmatter = false;
                continue;
            }
        }
        if in_frontmatter {
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let t = rest.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        break;
    }
    None
}

fn extract_content_snippet(markdown: &str) -> Option<String> {
    let body = crate::features::notes::service::extract_blurb_from_content(markdown);
    if body.is_empty() {
        None
    } else {
        Some(body)
    }
}

const IMAGE_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".ico",
];

fn find_first_image_path(links: &[ExtractedLink]) -> Option<String> {
    links
        .iter()
        .filter(|l| l.link_type == "embed" || l.link_type == "wikilink_embed")
        .find(|l| {
            let lower = l.target.to_lowercase();
            IMAGE_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
        })
        .map(|l| l.target.clone())
}

pub(crate) fn extract_frontmatter_properties(markdown: &str) -> Vec<(String, String, String)> {
    let mut props = Vec::new();
    let mut lines = markdown.lines().peekable();

    match lines.next() {
        Some(first) if first.trim() == "---" => {}
        _ => return props,
    }

    let mut current_key: Option<String> = None;
    let mut array_values: Vec<String> = Vec::new();

    let flush_key =
        |key: &str, arr: &mut Vec<String>, out: &mut Vec<(String, String, String)>| {
            if !arr.is_empty() {
                let json = format!(
                    "[{}]",
                    arr.iter()
                        .map(|v| format!("\"{}\"", v.replace('\\', "\\\\").replace('"', "\\\"")))
                        .collect::<Vec<_>>()
                        .join(",")
                );
                out.push((key.to_string(), json, "array".to_string()));
                arr.clear();
            } else {
                out.push((key.to_string(), String::new(), "string".to_string()));
            }
        };

    for line in lines {
        if line.trim() == "---" {
            if let Some(ref key) = current_key.take() {
                flush_key(key, &mut array_values, &mut props);
            }
            break;
        }

        if line.starts_with("- ") || line.starts_with("  - ") || line.starts_with("\t- ") {
            let item = line
                .trim_start_matches(|c: char| c == ' ' || c == '\t')
                .trim_start_matches("- ")
                .trim();
            if current_key.is_some() {
                array_values.push(item.to_string());
            }
            continue;
        }

        if let Some(ref key) = current_key.take() {
            flush_key(key, &mut array_values, &mut props);
        }

        if let Some(colon_pos) = line.find(':') {
            let key = line[..colon_pos].trim().to_string();
            if key.is_empty() || key.contains(' ') {
                continue;
            }
            if key == "tags" {
                continue;
            }
            let rest = line[colon_pos + 1..].trim();
            if rest.is_empty() {
                current_key = Some(key);
                continue;
            }
            let value = rest.trim_matches(|c| c == '\'' || c == '"').to_string();
            let typ = if value.parse::<f64>().is_ok() {
                "number"
            } else if value == "true" || value == "false" {
                "boolean"
            } else {
                "string"
            };
            props.push((key, value, typ.to_string()));
        }
    }

    props
}

pub(crate) struct ExtractedTag {
    pub(crate) tag: String,
    pub(crate) line: i64,
    pub(crate) source: &'static str,
}

pub(crate) struct ExtractedHeading {
    pub level: i32,
    pub text: String,
    pub line: i64,
    pub slug: String,
}

pub(crate) struct ExtractedCodeBlock {
    pub line: i64,
    pub language: Option<String>,
    pub length: i64,
}

pub(crate) struct ExtractedSection {
    pub heading_id: String,
    pub level: i32,
    pub title: String,
    pub start_line: i64,
    pub end_line: i64,
    pub word_count: i64,
}

struct ExtractedLink {
    target: String,
    display_text: String,
    link_type: &'static str,
    is_wiki: bool,
    anchor: Option<String>,
    section_heading: Option<String>,
}

/// `heading_id` of the implicit section covering everything before the first
/// heading. `HEADING_RE` only matches `#{1,6}`, so no real slug is ever level 0
/// and this cannot collide.
pub(crate) const PREAMBLE_HEADING_ID: &str = "h-0-preamble-0";

/// Structure extraction, plus the implicit leading section. `preamble_title`
/// only names that section — it never affects slugs, line bounds, or hashes, so
/// callers that discard titles may pass anything.
pub(crate) fn extract_markdown_structure(
    markdown: &str,
    preamble_title: &str,
) -> (
    Vec<ExtractedHeading>,
    Vec<ExtractedCodeBlock>,
    Vec<ExtractedSection>,
) {
    use regex::Regex;
    use std::collections::HashMap;
    use std::sync::LazyLock;

    static HEADING_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(#{1,6})\s+(.+)$").unwrap());

    let mut headings = Vec::new();
    let mut code_blocks = Vec::new();
    let mut sections = Vec::new();
    let mut occurrence_counts: HashMap<String, usize> = HashMap::new();

    let mut in_frontmatter = false;
    let mut body_start_line: i64 = 0;
    let mut in_code_block = false;
    let mut code_block_start: i64 = 0;
    let mut code_block_lang: Option<String> = None;

    let lines: Vec<&str> = markdown.lines().collect();
    let total_lines = lines.len();

    for (line_idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();

        if line_idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" {
                in_frontmatter = false;
                body_start_line = line_idx as i64 + 1;
            }
            continue;
        }

        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            if in_code_block {
                let length = line_idx as i64 - code_block_start - 1;
                code_blocks.push(ExtractedCodeBlock {
                    line: code_block_start,
                    language: code_block_lang.take(),
                    length: length.max(0),
                });
                in_code_block = false;
            } else {
                in_code_block = true;
                code_block_start = line_idx as i64;
                let fence_char = &trimmed[..1];
                let after_fence = trimmed.trim_start_matches(|c: char| c.to_string() == fence_char);
                let lang = after_fence
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_string();
                code_block_lang = if lang.is_empty() { None } else { Some(lang) };
            }
            continue;
        }
        if in_code_block {
            continue;
        }

        if let Some(caps) = HEADING_RE.captures(trimmed) {
            let level = caps[1].len() as i32;
            let text = caps[2]
                .trim_end_matches(|c: char| c == '#' || c == ' ')
                .to_string();
            let base_slug = {
                let s: String = text
                    .to_lowercase()
                    .chars()
                    .map(|c| {
                        if c.is_alphanumeric() || c == '_' {
                            c
                        } else {
                            '-'
                        }
                    })
                    .collect();
                let s = s.trim_matches('-').to_string();
                format!("h-{level}-{s}")
            };
            let count = occurrence_counts.get(&base_slug).copied().unwrap_or(0);
            occurrence_counts.insert(base_slug.clone(), count + 1);
            let slug = format!("{base_slug}-{count}");

            headings.push(ExtractedHeading {
                level,
                text,
                line: line_idx as i64,
                slug,
            });
        }
    }

    // Implicit leading section. Content before the first heading — usually a
    // note's most descriptive paragraph, and the *only* content in a
    // heading-less note — otherwise reaches no vector at all. Starts after
    // frontmatter so raw YAML is never embedded as prose.
    let preamble_end = headings
        .first()
        .map(|h| h.line - 1)
        .unwrap_or_else(|| (total_lines as i64).saturating_sub(1));
    if total_lines > 0 && preamble_end >= body_start_line {
        let word_count: i64 = (body_start_line..=preamble_end)
            .filter_map(|l| lines.get(l as usize))
            .map(|l| l.split_whitespace().count() as i64)
            .sum();
        sections.push(ExtractedSection {
            heading_id: PREAMBLE_HEADING_ID.to_string(),
            level: 0,
            title: if preamble_title.trim().is_empty() {
                "Preamble".to_string()
            } else {
                preamble_title.to_string()
            },
            start_line: body_start_line,
            end_line: preamble_end,
            word_count,
        });
    }

    // Build sections from headings
    for (i, heading) in headings.iter().enumerate() {
        let start_line = heading.line;
        let end_line = if i + 1 < headings.len() {
            headings[i + 1].line - 1
        } else {
            (total_lines as i64).saturating_sub(1)
        };

        let word_count: i64 = (start_line..=end_line)
            .filter_map(|l| lines.get(l as usize))
            .map(|l| l.split_whitespace().count() as i64)
            .sum();

        sections.push(ExtractedSection {
            heading_id: heading.slug.clone(),
            level: heading.level,
            title: heading.text.clone(),
            start_line,
            end_line,
            word_count,
        });
    }

    (headings, code_blocks, sections)
}

fn sync_headings(
    conn: &Connection,
    path: &str,
    headings: &[ExtractedHeading],
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM note_headings WHERE note_path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    for h in headings {
        conn.execute(
            "INSERT INTO note_headings (note_path, level, text, line) VALUES (?1, ?2, ?3, ?4)",
            params![path, h.level, h.text, h.line],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn sync_code_blocks(
    conn: &Connection,
    path: &str,
    blocks: &[ExtractedCodeBlock],
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM note_code_blocks WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    for b in blocks {
        conn.execute(
            "INSERT INTO note_code_blocks (path, line, language, length) VALUES (?1, ?2, ?3, ?4)",
            params![path, b.line, b.language, b.length],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Each section's strict ancestor titles, outermost first. Sections arrive in
/// document order, so one pass of a level stack rebuilds every ancestry. The
/// implicit level-0 preamble is never an ancestor: it ends at the first heading.
fn section_ancestors(sections: &[ExtractedSection]) -> Vec<Vec<&str>> {
    let mut stack: Vec<(i32, &str)> = Vec::new();
    sections
        .iter()
        .map(|s| {
            while stack
                .last()
                .is_some_and(|(level, _)| *level == 0 || *level >= s.level)
            {
                stack.pop();
            }
            let ancestors = stack.iter().map(|(_, title)| *title).collect();
            stack.push((s.level, s.title.as_str()));
            ancestors
        })
        .collect()
}

fn sync_sections(
    conn: &Connection,
    path: &str,
    sections: &[ExtractedSection],
) -> Result<(), String> {
    conn.execute("DELETE FROM note_sections WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    // The slash-joined form is what `search_headings` ranks against, stored
    // once rather than rebuilt on every search.
    for (s, ancestors) in sections.iter().zip(section_ancestors(sections)) {
        let heading_path = ancestors
            .into_iter()
            .chain(std::iter::once(s.title.as_str()))
            .collect::<Vec<_>>()
            .join("/");

        conn.execute(
            "INSERT INTO note_sections (path, heading_id, level, title, start_line, end_line, word_count, heading_path) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![path, s.heading_id, s.level, s.title, s.start_line, s.end_line, s.word_count, heading_path],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn is_list_item(line: &str) -> bool {
    static LIST_ITEM_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:[-*+]|\d+[.)])\s").unwrap());
    LIST_ITEM_RE.is_match(line)
}

fn is_indented_code(line: &str) -> bool {
    line.starts_with('\t') || line.starts_with("    ")
}

fn find_closing_backtick_run(bytes: &[u8], from: usize, run_len: usize) -> Option<usize> {
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] != b'`' {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i] == b'`' {
            i += 1;
        }
        if i - start == run_len {
            return Some(start);
        }
    }
    None
}

pub(crate) fn mask_inline_code(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut masked = bytes.to_vec();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'`' {
            i += 1;
            continue;
        }
        let run_start = i;
        while i < bytes.len() && bytes[i] == b'`' {
            i += 1;
        }
        let run_len = i - run_start;
        if let Some(close) = find_closing_backtick_run(bytes, i, run_len) {
            masked[i..close].fill(b' ');
            i = close + run_len;
        }
    }
    String::from_utf8(masked).expect("masking keeps the line valid utf-8")
}

pub(crate) fn extract_tags(markdown: &str) -> Vec<ExtractedTag> {
    static INLINE_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/\-]*)").unwrap()
    });

    let mut tags = Vec::new();
    let mut in_frontmatter = false;
    let mut in_tags_array = false;
    let mut in_code_block = false;
    let mut in_math = false;
    let mut in_list = false;

    for (line_idx, line) in markdown.lines().enumerate() {
        let trimmed = line.trim();

        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code_block = !in_code_block;
            continue;
        }
        if in_code_block {
            continue;
        }

        if trimmed.starts_with("$$") {
            if !(trimmed.len() > 2 && trimmed.ends_with("$$")) {
                in_math = !in_math;
            }
            continue;
        }
        if in_math {
            continue;
        }

        if line_idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" {
                if in_tags_array {
                    in_tags_array = false;
                }
                in_frontmatter = false;
                continue;
            }
            if trimmed.starts_with("tags:") {
                let rest = trimmed.strip_prefix("tags:").unwrap().trim();
                if rest.starts_with('[') && rest.ends_with(']') {
                    let inner = &rest[1..rest.len() - 1];
                    for item in inner.split(',') {
                        let t = item
                            .trim()
                            .trim_matches(|c| c == '\'' || c == '"')
                            .trim()
                            .trim_start_matches('#');
                        if !t.is_empty() {
                            tags.push(ExtractedTag {
                                tag: t.to_string(),
                                line: line_idx as i64,
                                source: "frontmatter",
                            });
                        }
                    }
                } else if rest.is_empty() {
                    in_tags_array = true;
                } else {
                    let t = rest
                        .trim_matches(|c| c == '\'' || c == '"')
                        .trim()
                        .trim_start_matches('#');
                    if !t.is_empty() {
                        tags.push(ExtractedTag {
                            tag: t.to_string(),
                            line: line_idx as i64,
                            source: "frontmatter",
                        });
                    }
                }
                continue;
            }
            if in_tags_array {
                if line.starts_with("  - ") || line.starts_with("\t- ") {
                    let item = trimmed
                        .trim_start_matches("- ")
                        .trim()
                        .trim_matches(|c| c == '\'' || c == '"')
                        .trim()
                        .trim_start_matches('#');
                    if !item.is_empty() {
                        tags.push(ExtractedTag {
                            tag: item.to_string(),
                            line: line_idx as i64,
                            source: "frontmatter",
                        });
                    }
                } else {
                    in_tags_array = false;
                }
            }
            continue;
        }

        if is_list_item(line) {
            in_list = true;
        } else if !trimmed.is_empty() && !line.starts_with(char::is_whitespace) {
            in_list = false;
        }
        if !in_list && is_indented_code(line) {
            continue;
        }

        let masked = mask_inline_code(line);
        for cap in INLINE_TAG_RE.captures_iter(&masked) {
            if let Some(m) = cap.get(1) {
                let tag = m.as_str();
                if !tag.chars().all(char::is_numeric) {
                    tags.push(ExtractedTag {
                        tag: tag.to_string(),
                        line: line_idx as i64,
                        source: "inline",
                    });
                }
            }
        }
    }

    tags
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn simple_percent_decode(input: &str) -> String {
    let mut result = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                result.push(hi << 4 | lo);
                i += 3;
                continue;
            }
        }
        result.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&result).into_owned()
}

pub(crate) static WIKI_LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?)\[\[([^\]\n]+?)]]").unwrap());

pub(crate) static MD_LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?)\[([^\]\n]*)\]\(<?([^>)\n]+)>?\)").unwrap());

fn extract_links(markdown: &str, headings: &[ExtractedHeading]) -> Vec<ExtractedLink> {
    let mut links = Vec::new();
    let mut in_frontmatter = false;
    let mut fence = FenceTracker::default();

    let lines: Vec<&str> = markdown.lines().collect();

    for (line_idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();

        if line_idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" {
                in_frontmatter = false;
            }
            continue;
        }

        if fence.covers(line) {
            continue;
        }

        let section_heading = headings
            .iter()
            .rev()
            .find(|h| h.line <= line_idx as i64)
            .map(|h| h.text.clone());

        for caps in WIKI_LINK_RE.captures_iter(line) {
            let is_embed = &caps[1] == "!";
            let inner = &caps[2];

            let (target_part, display) = match inner.split_once('|') {
                Some((t, d)) => (t.trim(), d.trim().to_string()),
                None => (inner.trim(), inner.trim().to_string()),
            };

            if target_part.starts_with('◈') {
                continue;
            }

            let (target, anchor) = match target_part.split_once('#') {
                Some((t, a)) => (t, Some(a.to_string())),
                None => (target_part, None),
            };

            let target_str = if target.is_empty() && anchor.is_some() {
                String::new()
            } else {
                target.to_string()
            };

            links.push(ExtractedLink {
                target: target_str,
                display_text: display,
                link_type: if is_embed { "embed" } else { "wikilink" },
                is_wiki: true,
                anchor,
                section_heading: section_heading.clone(),
            });
        }

        for caps in MD_LINK_RE.captures_iter(line) {
            let is_embed = &caps[1] == "!";
            let display = caps[2].to_string();
            let raw_url = caps[3].trim();

            if raw_url.starts_with("http://")
                || raw_url.starts_with("https://")
                || raw_url.starts_with("mailto:")
            {
                continue;
            }

            let decoded = simple_percent_decode(raw_url);
            if decoded.trim_start().starts_with('◈') {
                continue;
            }
            let cleaned = decoded.split('#').next().unwrap_or(&decoded);
            let cleaned = cleaned.split('?').next().unwrap_or(cleaned);

            if cleaned.is_empty() {
                continue;
            }

            let (target, anchor) = match decoded.split_once('#') {
                Some((t, a)) => {
                    let t = t.split('?').next().unwrap_or(t);
                    (t.to_string(), Some(a.to_string()))
                }
                None => (cleaned.to_string(), None),
            };

            links.push(ExtractedLink {
                target,
                display_text: display,
                link_type: if is_embed { "embed" } else { "markdown" },
                is_wiki: false,
                anchor,
                section_heading: section_heading.clone(),
            });
        }
    }

    links
}

fn sync_links(conn: &Connection, path: &str, links: &[ExtractedLink]) -> Result<(), String> {
    conn.execute(
        "DELETE FROM note_links WHERE source_path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;

    for link in links {
        conn.execute(
            "INSERT INTO note_links (source_path, target_path, link_text, link_type, section_heading, target_anchor) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![path, link.target, link.display_text, link.link_type, link.section_heading, link.anchor],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn sync_tags(conn: &Connection, path: &str, tags: &[ExtractedTag]) -> Result<(), String> {
    conn.execute(
        "DELETE FROM note_inline_tags WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;

    for tag in tags {
        conn.execute(
            "REPLACE INTO note_inline_tags (path, tag, line, source) VALUES (?1, ?2, ?3, ?4)",
            params![path, tag.tag, tag.line, tag.source],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn save_properties(
    conn: &Connection,
    path: &str,
    props: &[(String, String, String)],
) -> Result<(), String> {
    conn.execute("DELETE FROM note_properties WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    for (key, value, typ) in props {
        conn.execute(
            "INSERT INTO note_properties (path, key, value, type) VALUES (?1, ?2, ?3, ?4)",
            params![path, key, value, typ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(crate) fn db_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .home_dir()
        .map_err(|e| e.to_string())?
        .join(".carbide")
        .join("caches")
        .join("vaults"))
}

pub(crate) fn db_path(app: &AppHandle, vault_id: &str) -> Result<PathBuf, String> {
    let dir = db_cache_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{}.db", vault_id)))
}

const EXPECTED_FTS_COLUMNS: &str = "title, name, path, body";

fn fts_schema_needs_migration(conn: &Connection) -> bool {
    let sql = "SELECT sql FROM sqlite_master WHERE type='table' AND name='notes_fts'";
    match conn.query_row(sql, [], |row| row.get::<_, String>(0)) {
        Ok(ddl) => !ddl.contains("name,"),
        Err(_) => false,
    }
}

fn fts_tokenizer_needs_migration(conn: &Connection) -> bool {
    let sql = "SELECT sql FROM sqlite_master WHERE type='table' AND name='notes_fts'";
    match conn.query_row(sql, [], |row| row.get::<_, String>(0)) {
        Ok(ddl) => !ddl.contains(cjk_tokenizer::TOKENIZER_NAME),
        Err(_) => false,
    }
}

fn create_fts_table(name: &str) -> String {
    format!(
        "CREATE VIRTUAL TABLE IF NOT EXISTS {name} USING fts5(
            {EXPECTED_FTS_COLUMNS},
            tokenize='{} remove_diacritics 2'
        );",
        cjk_tokenizer::TOKENIZER_NAME
    )
}

const BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(5000);
const MIGRATION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Builds the text index again from its own text. The note rows and the vectors
/// stay, so nothing is read from the vault or embedded again. One transaction
/// holds all of it: a stop leaves the old table, and the next open starts again.
/// A second connection waits for the first and then finds the work done.
fn rebuild_fts_with_current_tokenizer(conn: &Connection) -> Result<(), String> {
    migrate_in_one_transaction(conn, |tx| {
        if !fts_tokenizer_needs_migration(tx) {
            return Ok(());
        }
        tx.execute_batch(&format!(
            "{}
             INSERT INTO notes_fts_next ({EXPECTED_FTS_COLUMNS})
                 SELECT {EXPECTED_FTS_COLUMNS} FROM notes_fts;
             DROP TABLE notes_fts;
             ALTER TABLE notes_fts_next RENAME TO notes_fts;",
            create_fts_table("notes_fts_next")
        ))
        .map_err(|e| e.to_string())
    })
    .map_err(|e| format!("rebuild the text index: {e}"))
}

/// A second connection that opens at the same time waits here, so `migrate` must
/// check that the work is still necessary.
fn migrate_in_one_transaction(
    conn: &Connection,
    migrate: impl FnOnce(&Connection) -> Result<(), String>,
) -> Result<(), String> {
    conn.busy_timeout(MIGRATION_TIMEOUT).map_err(|e| e.to_string())?;
    let result = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())
        .and_then(|tx| {
            migrate(&tx)?;
            tx.commit().map_err(|e| e.to_string())
        });
    conn.busy_timeout(BUSY_TIMEOUT).map_err(|e| e.to_string())?;
    result
}

fn tasks_schema_needs_migration(conn: &Connection) -> bool {
    let sql = "SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'";
    match conn.query_row(sql, [], |row| row.get::<_, String>(0)) {
        Ok(ddl) => !ddl.contains("status TEXT"),
        Err(_) => false,
    }
}

fn sections_schema_needs_migration(conn: &Connection) -> bool {
    let sql = "SELECT sql FROM sqlite_master WHERE type='table' AND name='note_sections'";
    match conn.query_row(sql, [], |row| row.get::<_, String>(0)) {
        Ok(ddl) => !ddl.contains("heading_path"),
        Err(_) => false,
    }
}

fn tags_schema_needs_migration(conn: &Connection) -> bool {
    let has_old = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_tags'",
            [],
            |_| Ok(()),
        )
        .is_ok();
    let has_new = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_inline_tags'",
            [],
            |_| Ok(()),
        )
        .is_ok();
    has_old && !has_new
}

/// Schema revision stamped into SQLite's `user_version`. Bump it whenever a
/// migration below adds a table, column or index: `init_schema` runs its DDL only
/// while the pragma is behind, so the bump is what makes an addition run once per
/// database instead of once per connection open. The `*_schema_needs_migration`
/// content repairs are probed before that guard and need no bump. (ref: R5)
const SCHEMA_VERSION: i32 = 4;

/// The first schema revision whose property index holds the keys with no value.
const BLANK_PROPERTIES_VERSION: i32 = 3;

/// The first schema revision whose `outlinks` hold paths from the vault root for
/// embeds and relative links.
const RESOLVED_LINKS_VERSION: i32 = 4;

fn schema_version(conn: &Connection) -> i32 {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap_or(0)
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    prepare_tables(conn)?;
    update_text_index(conn)?;
    update_indexed_rows(conn)
}

/// With a full disk or a damaged text index the older text index stays, so that names,
/// vectors and saves work. The schema version stays too, and the next open tries again.
fn init_schema_for_open(conn: &Connection) -> Result<(), String> {
    prepare_tables(conn)?;
    if let Err(e) = update_text_index(conn) {
        log::warn!("the search index keeps its older text index: {e}");
        return Ok(());
    }
    update_indexed_rows(conn)
}

fn update_text_index(conn: &Connection) -> Result<(), String> {
    if fts_tokenizer_needs_migration(conn) {
        rebuild_fts_with_current_tokenizer(conn)?;
    }
    Ok(())
}

fn update_indexed_rows(conn: &Connection) -> Result<(), String> {
    if schema_version(conn) < BLANK_PROPERTIES_VERSION {
        add_missing_properties(conn)?;
    }
    if schema_version(conn) < RESOLVED_LINKS_VERSION {
        relink_notes(conn)?;
    }
    if schema_version(conn) < SCHEMA_VERSION {
        let _ = conn.pragma_update(None, "user_version", SCHEMA_VERSION);
    }
    Ok(())
}

fn prepare_tables(conn: &Connection) -> Result<(), String> {
    cjk_tokenizer::register(conn)?;

    // Every connection open used to replay the whole schema: ~35 `ALTER TABLE
    // notes ADD COLUMN` attempts that fail one by one once the columns exist,
    // plus the CREATE TABLE/INDEX batch. The pragma makes that a header read on
    // an already-migrated database. A database from an older build (or a fresh
    // file) reports 0 and takes the full path below. The drift probes are
    // cheap `sqlite_master` reads and run first: a repair must fire on a
    // database whose version is current but whose table shape is not.
    let fts_drifted = fts_schema_needs_migration(conn);
    let tasks_drifted = tasks_schema_needs_migration(conn);
    let sections_drifted = sections_schema_needs_migration(conn);
    let tags_drifted = tags_schema_needs_migration(conn);
    let drifted = fts_drifted || tasks_drifted || sections_drifted || tags_drifted;
    if !drifted && schema_version(conn) >= SCHEMA_VERSION {
        return Ok(());
    }

    if fts_drifted {
        conn.execute_batch(
            "DROP TABLE IF EXISTS notes_fts;
             DELETE FROM notes;
             DELETE FROM outlinks;",
        )
        .map_err(|e| e.to_string())?;
    }

    if tasks_drifted {
        conn.execute("DROP TABLE IF EXISTS tasks", [])
            .map_err(|e| e.to_string())?;
    }

    if sections_drifted {
        // `heading_path` is derived per note, and the next scan only revisits
        // changed mtimes — so the table is dropped *and* the note rows cleared,
        // which is what makes that scan refill every section.
        conn.execute_batch(
            "DROP TABLE IF EXISTS note_sections;
             DELETE FROM notes;
             DELETE FROM outlinks;",
        )
        .map_err(|e| e.to_string())?;
    }

    if tags_drifted {
        conn.execute("DROP TABLE IF EXISTS note_tags", [])
            .map_err(|e| e.to_string())?;
    }

    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS notes (
            path TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            mtime_ms INTEGER NOT NULL,
            size_bytes INTEGER NOT NULL
        );

        {}

        CREATE TABLE IF NOT EXISTS outlinks (
            source_path TEXT NOT NULL,
            target_path TEXT NOT NULL,
            PRIMARY KEY (source_path, target_path)
        );

        CREATE INDEX IF NOT EXISTS idx_outlinks_target ON outlinks(target_path);

        CREATE TABLE IF NOT EXISTS note_properties (
            path TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            type TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_note_properties_path ON note_properties(path);
        CREATE INDEX IF NOT EXISTS idx_note_properties_key ON note_properties(key);

        CREATE TABLE IF NOT EXISTS note_inline_tags (
            path TEXT NOT NULL,
            tag TEXT NOT NULL,
            line INTEGER NOT NULL,
            source TEXT NOT NULL,
            PRIMARY KEY (path, tag, line),
            FOREIGN KEY (path) REFERENCES notes(path) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_inline_tags_tag ON note_inline_tags(tag);
        CREATE INDEX IF NOT EXISTS idx_inline_tags_source ON note_inline_tags(source);

        CREATE TABLE IF NOT EXISTS note_sections (
            path TEXT NOT NULL,
            heading_id TEXT NOT NULL,
            level INTEGER NOT NULL,
            title TEXT NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            word_count INTEGER NOT NULL,
            heading_path TEXT NOT NULL,
            PRIMARY KEY (path, heading_id),
            FOREIGN KEY (path) REFERENCES notes(path) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_sections_path ON note_sections(path);

        CREATE TABLE IF NOT EXISTS note_code_blocks (
            path TEXT NOT NULL,
            line INTEGER NOT NULL,
            language TEXT,
            length INTEGER NOT NULL,
            PRIMARY KEY (path, line),
            FOREIGN KEY (path) REFERENCES notes(path) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_code_blocks_lang ON note_code_blocks(language);

        CREATE TABLE IF NOT EXISTS property_registry (
            key TEXT PRIMARY KEY,
            inferred_type TEXT NOT NULL,
            note_count INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            path TEXT NOT NULL,
            text TEXT NOT NULL,
            status TEXT NOT NULL,
            due_date TEXT,
            line_number INTEGER NOT NULL,
            section TEXT,
            FOREIGN KEY(path) REFERENCES notes(path) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_path ON tasks(path);
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

        CREATE TABLE IF NOT EXISTS note_headings (
            note_path TEXT NOT NULL,
            level INTEGER NOT NULL,
            text TEXT NOT NULL,
            line INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_note_headings_path ON note_headings(note_path);

        CREATE TABLE IF NOT EXISTS note_links (
            source_path TEXT NOT NULL,
            target_path TEXT NOT NULL,
            link_text TEXT,
            link_type TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_note_links_source ON note_links(source_path);
        CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_path);

        CREATE TABLE IF NOT EXISTS index_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        ",
        create_fts_table("notes_fts")
    ))
    .map_err(|e| e.to_string())?;

    for col in &[
        "word_count INTEGER DEFAULT 0",
        "char_count INTEGER DEFAULT 0",
        "heading_count INTEGER DEFAULT 0",
        "outlink_count INTEGER DEFAULT 0",
        "reading_time_secs INTEGER DEFAULT 0",
        "last_indexed_at INTEGER DEFAULT 0",
        "file_type TEXT DEFAULT 'markdown'",
        "page_offsets TEXT DEFAULT NULL",
        "source TEXT DEFAULT 'vault'",
        "ctime_ms INTEGER DEFAULT 0",
        // Linked-source metadata columns (unified note model)
        "citekey TEXT",
        "authors TEXT",
        "year INTEGER",
        "doi TEXT",
        "isbn TEXT",
        "arxiv_id TEXT",
        "journal TEXT",
        "abstract TEXT",
        "item_type TEXT",
        "external_file_path TEXT",
        "linked_source_id TEXT",
        "vault_relative_path TEXT",
        "home_relative_path TEXT",
    ] {
        let _ = conn.execute_batch(&format!("ALTER TABLE notes ADD COLUMN {col}"));
    }

    for col in &["content_snippet TEXT", "first_image_path TEXT", "content_hash TEXT"] {
        let _ = conn.execute_batch(&format!("ALTER TABLE notes ADD COLUMN {col}"));
    }

    let _ = conn.execute_batch("CREATE INDEX IF NOT EXISTS idx_notes_citekey ON notes(citekey)");
    let _ = conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_notes_linked_source_id ON notes(linked_source_id)",
    );

    for col in &["section_heading TEXT", "target_anchor TEXT"] {
        let _ = conn.execute_batch(&format!("ALTER TABLE note_links ADD COLUMN {col}"));
    }

    migrate_linked_paths(conn);

    Ok(())
}

/// Reads the frontmatter again from the indexed text. A scan visits only changed
/// files, so it would leave the keys out of the notes that nobody edits.
fn add_missing_properties(conn: &Connection) -> Result<(), String> {
    migrate_in_one_transaction(conn, |tx| {
        if schema_version(tx) >= BLANK_PROPERTIES_VERSION {
            return Ok(());
        }
        let notes: Vec<(String, String)> = tx
            .prepare(
                "SELECT path, body FROM notes_fts
                 WHERE path LIKE '%.md' AND path NOT LIKE '@linked/%' AND body LIKE '---%'",
            )
            .and_then(|mut stmt| {
                stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect()
            })
            .map_err(|e| e.to_string())?;
        for (path, body) in notes {
            for (key, value, typ) in extract_frontmatter_properties(&body) {
                tx.execute(
                    "INSERT INTO note_properties (path, key, value, type) SELECT ?1, ?2, ?3, ?4
                     WHERE NOT EXISTS (SELECT 1 FROM note_properties WHERE path = ?1 AND key = ?2)",
                    params![path, key, value, typ],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })
    .map_err(|e| format!("add the properties with no value: {e}"))
}

pub fn open_search_db(app: &AppHandle, vault_id: &str) -> Result<Connection, String> {
    let path = db_path(app, vault_id)?;
    let conn = open_search_db_at_path(&path)?;
    try_init_vector_tables(&conn);
    Ok(conn)
}

fn try_init_vector_tables(conn: &Connection) {
    if vector_db::vector_schema_initialized(conn) {
        return;
    }
    if let Err(e) = vector_db::init_vector_schema(conn) {
        log::warn!("Failed to init vector schema: {e}");
    }
}

pub fn open_search_db_at_path(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(BUSY_TIMEOUT)
        .map_err(|e| e.to_string())?;
    apply_connection_pragmas(&conn)?;
    init_schema_for_open(&conn)?;
    Ok(conn)
}

/// True only when SQLite reads the file and finds damage. A file that is in use or
/// cannot be opened gives false, because it must not be moved.
pub(crate) fn is_damaged(path: &Path) -> bool {
    match quick_check(path) {
        Ok(result) => result != "ok",
        Err(e) => {
            log::warn!("{}: check the search index: {e}", path.display());
            e.sqlite_error_code().is_some_and(is_damage)
        }
    }
}

/// `Unknown` is the general SQLite error. The check gives it for a text index with a
/// part that is gone.
fn is_damage(code: rusqlite::ErrorCode) -> bool {
    use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase, Unknown};
    matches!(code, DatabaseCorrupt | NotADatabase | Unknown)
}

fn quick_check(path: &Path) -> rusqlite::Result<String> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    cjk_tokenizer::register(&conn).map_err(rusqlite::Error::InvalidParameterName)?;
    conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
}

/// Moves the database to `<vault>.damaged.db` and makes a new one with the vectors
/// that can be read. The caller closes each connection first. The storage settings
/// list the moved file as a database with no vault, so the user can remove it there.
pub(crate) fn replace_damaged_db(path: &Path) -> Result<(), String> {
    let aside = path.with_extension("damaged.db");
    for suffix in ["", "-wal", "-shm"] {
        move_or_clear(&with_suffix(path, suffix), &with_suffix(&aside, suffix))?;
    }
    let conn = open_search_db_at_path(path)?;
    if let Err(e) = copy_vectors(&conn, &aside) {
        log::warn!("{}: the vectors are not kept: {e}", aside.display());
    }
    Ok(())
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// A log file that stays from an earlier move would be read as part of the new one.
fn move_or_clear(from: &Path, to: &Path) -> Result<(), String> {
    let result = if from.exists() {
        std::fs::rename(from, to)
    } else if to.exists() {
        std::fs::remove_file(to)
    } else {
        Ok(())
    };
    result.map_err(|e| format!("move {} to {}: {e}", from.display(), to.display()))
}

/// Vectors with no known model must not be kept: a search compares them with the
/// vectors of the current model.
fn copy_vectors(conn: &Connection, damaged: &Path) -> Result<(), String> {
    vector_db::init_vector_schema(conn)?;
    conn.execute("ATTACH DATABASE ?1 AS damaged", [damaged.to_string_lossy()])
        .map_err(|e| e.to_string())?;
    let model: String = conn
        .query_row(
            "SELECT value FROM damaged.embedding_meta WHERE key = 'model_version'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("read the model name: {e}"))?;
    vector_db::set_model_version(conn, &model)?;
    for (table, columns) in [
        ("note_embeddings", "path, embedding"),
        ("block_embeddings", "path, heading_id, window_index, embedding, content_hash"),
    ] {
        let copied = conn.execute(
            &format!("INSERT INTO main.{table} ({columns}) SELECT {columns} FROM damaged.{table}"),
            [],
        );
        if let Err(e) = copied {
            log::warn!("{}: {table} is not kept: {e}", damaged.display());
        }
    }
    Ok(())
}

fn apply_connection_pragmas(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8000; PRAGMA mmap_size=268435456;")
        .map_err(|e| e.to_string())
}

/// SQLite keeps the transaction open when COMMIT fails (e.g. a deferred
/// foreign key violation), which would wedge the vault's single write
/// connection, so a failed COMMIT is always followed by ROLLBACK.
fn commit_or_rollback(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("COMMIT").map_err(|e| {
        if let Err(rollback_err) = conn.execute_batch("ROLLBACK") {
            log::warn!("ROLLBACK after failed COMMIT failed: {rollback_err}");
        }
        e.to_string()
    })
}

/// Task rows stay scoped to markdown notes: a `.canvas` file reaches this
/// module as either raw JSON or flattened node text, and a checkbox found in
/// either would get a `line_number` that no writer could map back to the file.
fn sync_tasks(conn: &Connection, path: &str, raw_markdown: &str) -> Result<(), String> {
    if !path.ends_with(".md") {
        return Ok(());
    }
    let tasks = crate::features::tasks::service::extract_tasks(path, raw_markdown);
    crate::features::tasks::service::save_tasks(conn, path, &tasks)
}

pub fn upsert_note_simple(
    conn: &Connection,
    meta: &IndexNoteMeta,
    raw_markdown: &str,
) -> Result<Vec<LinkTarget>, String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    let file_type = meta.file_type.as_deref().unwrap_or("markdown");
    let word_count = raw_markdown.split_whitespace().count() as i64;
    let char_count = raw_markdown.len() as i64;

    let (headings, code_blocks, sections) = extract_markdown_structure(raw_markdown, &meta.title);
    let heading_count = headings.len() as i64;
    let reading_time_secs = word_count * 60 / 200;

    let links = extract_links(raw_markdown, &headings);

    let content_snippet = extract_content_snippet(raw_markdown);
    let first_image_path = find_first_image_path(&links);

    conn.execute(
        "INSERT INTO notes (path, title, mtime_ms, ctime_ms, size_bytes, word_count, char_count, heading_count, reading_time_secs, last_indexed_at, file_type, content_snippet, first_image_path) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) ON CONFLICT(path) DO UPDATE SET title = ?2, mtime_ms = ?3, ctime_ms = ?4, size_bytes = ?5, word_count = ?6, char_count = ?7, heading_count = ?8, reading_time_secs = ?9, last_indexed_at = ?10, file_type = ?11, content_snippet = ?12, first_image_path = ?13",
        params![meta.path, meta.title, meta.mtime_ms, meta.ctime_ms, meta.size_bytes, word_count, char_count, heading_count, reading_time_secs, now_ms, file_type, content_snippet, first_image_path],
    )
    .map_err(|e| e.to_string())?;

    conn.execute("DELETE FROM notes_fts WHERE path = ?1", params![meta.path])
        .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO notes_fts (title, name, path, body) VALUES (?1, ?2, ?3, ?4)",
        params![meta.title, meta.name, meta.path, raw_markdown],
    )
    .map_err(|e| e.to_string())?;

    let tags = extract_tags(raw_markdown);
    sync_tags(conn, &meta.path, &tags)?;
    sync_headings(conn, &meta.path, &headings)?;
    sync_code_blocks(conn, &meta.path, &code_blocks)?;
    sync_sections(conn, &meta.path, &sections)?;
    sync_tasks(conn, &meta.path, raw_markdown)?;

    sync_links(conn, &meta.path, &links)?;

    Ok(note_targets(&links))
}

/// Upserts a note and resolves its outlinks inside one write transaction, so
/// the save path issues a single commit instead of autocommitting per
/// statement (the batch path wraps the same way). A new note also gets the
/// links that name it.
pub fn upsert_note_with_links(
    conn: &Connection,
    meta: &IndexNoteMeta,
    body: &str,
) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        let is_new = !is_indexed(conn, &meta.path)?;
        let targets = upsert_note_simple(conn, meta, body)?;
        resolve_batch_outlinks(conn, &[(meta.path.clone(), targets)])?;
        if is_new {
            link_planned_notes(conn, Some(&meta.path))?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => commit_or_rollback(conn),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

pub fn upsert_note(conn: &Connection, meta: &IndexNoteMeta, body: &str) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = upsert_note_simple(conn, meta, body);
    match result {
        Ok(_targets) => commit_or_rollback(conn),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

fn upsert_note_inner(
    conn: &Connection,
    meta: &IndexNoteMeta,
    body: &str,
) -> Result<Vec<LinkTarget>, String> {
    upsert_note_simple(conn, meta, body)
}

fn upsert_plain_content(
    conn: &Connection,
    meta: &IndexNoteMeta,
    body: &str,
    page_offsets: &[usize],
) -> Result<(), String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    let file_type = meta.file_type.as_deref().unwrap_or("text");
    let source = meta.source.as_deref().unwrap_or("vault");
    let word_count = body.split_whitespace().count() as i64;
    let char_count = body.len() as i64;
    let offsets_json: Option<String> = if page_offsets.is_empty() {
        None
    } else {
        serde_json::to_string(page_offsets).ok()
    };
    let content_hash = blake3::hash(body.as_bytes()).to_hex().to_string();

    if plain_content_changed(conn, &meta.path, &meta.title, body, &content_hash) {
        drop_note_vectors(conn, &meta.path);
    }

    conn.execute(
        "INSERT INTO notes (path, title, mtime_ms, ctime_ms, size_bytes, word_count, char_count, heading_count, reading_time_secs, last_indexed_at, file_type, page_offsets, source, content_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, ?8, ?9, ?10, ?11, ?12) ON CONFLICT(path) DO UPDATE SET title = ?2, mtime_ms = ?3, ctime_ms = ?4, size_bytes = ?5, word_count = ?6, char_count = ?7, heading_count = 0, reading_time_secs = 0, last_indexed_at = ?8, file_type = ?9, page_offsets = ?10, source = ?11, content_hash = ?12",
        params![meta.path, meta.title, meta.mtime_ms, meta.ctime_ms, meta.size_bytes, word_count, char_count, now_ms, file_type, offsets_json, source, content_hash],
    )
    .map_err(|e| e.to_string())?;

    conn.execute("DELETE FROM notes_fts WHERE path = ?1", params![meta.path])
        .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO notes_fts (title, name, path, body) VALUES (?1, ?2, ?3, ?4)",
        params![meta.title, meta.name, meta.path, body],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Plain-content rows have no sections, and the bulk embed pass only fills in
/// missing keys, so a changed title or body has to evict its vectors here. Rows
/// indexed before `content_hash` existed fall back to the stored FTS body, so
/// an upgrade neither re-embeds every document nor misses its first edit.
fn plain_content_changed(
    conn: &Connection,
    path: &str,
    title: &str,
    body: &str,
    content_hash: &str,
) -> bool {
    let stored = conn
        .query_row(
            "SELECT title, content_hash FROM notes WHERE path = ?1",
            params![path],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .ok();
    match stored {
        Some((old_title, _)) if old_title != title => true,
        Some((_, Some(old_hash))) => old_hash != content_hash,
        _ => get_fts_body(conn, path).is_some_and(|old_body| old_body != body),
    }
}

/// Upserts one linked file. Returns the note meta plus the note path of a stale
/// row for the same external file (e.g. one written under the old flat scheme),
/// which the caller must evict from its in-memory indices.
pub fn upsert_linked_content(
    conn: &Connection,
    source_name: &str,
    source_root: &str,
    file_path: &str,
    title: &str,
    body: &str,
    page_offsets: &[usize],
    file_type: &str,
    modified_at: u64,
    linked_meta: &crate::features::search::model::LinkedSourceMeta,
) -> Result<(IndexNoteMeta, Option<String>), String> {
    let note_path = linked_note_path(source_name, &linked_relative_path(source_root, file_path));
    let stale_path = match find_linked_note_path(conn, source_name, file_path)? {
        Some(prior) if prior != note_path => {
            remove_note(conn, &prior)?;
            Some(prior)
        }
        _ => None,
    };
    let name = file_stem_string(Path::new(file_path));
    let meta = IndexNoteMeta {
        id: note_path.clone(),
        path: note_path,
        title: title.to_string(),
        name,
        mtime_ms: modified_at as i64,
        ctime_ms: modified_at as i64,
        size_bytes: body.len() as i64,
        blurb: String::new(),
        file_type: Some(file_type.to_string()),
        source: Some("linked".to_string()),
    };
    upsert_plain_content(conn, &meta, body, page_offsets)?;
    update_linked_metadata(conn, &meta.path, linked_meta)?;
    Ok((meta, stale_path))
}

pub fn update_linked_metadata(
    conn: &Connection,
    path: &str,
    m: &crate::features::search::model::LinkedSourceMeta,
) -> Result<(), String> {
    conn.execute(
        "UPDATE notes SET \
         citekey = COALESCE(?1, citekey), \
         authors = COALESCE(?2, authors), \
         year = COALESCE(?3, year), \
         doi = COALESCE(?4, doi), \
         isbn = COALESCE(?5, isbn), \
         arxiv_id = COALESCE(?6, arxiv_id), \
         journal = COALESCE(?7, journal), \
         abstract = COALESCE(?8, abstract), \
         item_type = COALESCE(?9, item_type), \
         external_file_path = COALESCE(?10, external_file_path), \
         linked_source_id = COALESCE(?11, linked_source_id), \
         vault_relative_path = COALESCE(?12, vault_relative_path), \
         home_relative_path = COALESCE(?13, home_relative_path) \
         WHERE path = ?14",
        params![
            m.citekey,
            m.authors,
            m.year,
            m.doi,
            m.isbn,
            m.arxiv_id,
            m.journal,
            m.r#abstract,
            m.item_type,
            m.external_file_path,
            m.linked_source_id,
            m.vault_relative_path,
            m.home_relative_path,
            path,
        ],
    )
    .map_err(|e| e.to_string())?;
    save_linked_properties(conn, path, m)?;
    Ok(())
}

fn save_linked_properties(
    conn: &Connection,
    path: &str,
    m: &crate::features::search::model::LinkedSourceMeta,
) -> Result<(), String> {
    let mut props: Vec<(String, String, String)> = Vec::new();
    if let Some(ref v) = m.citekey {
        props.push(("citekey".into(), v.clone(), "string".into()));
    }
    if let Some(ref v) = m.authors {
        props.push(("authors".into(), v.clone(), "string".into()));
    }
    if let Some(v) = m.year {
        props.push(("year".into(), v.to_string(), "number".into()));
    }
    if let Some(ref v) = m.doi {
        props.push(("doi".into(), v.clone(), "string".into()));
    }
    if let Some(ref v) = m.isbn {
        props.push(("isbn".into(), v.clone(), "string".into()));
    }
    if let Some(ref v) = m.arxiv_id {
        props.push(("arxiv_id".into(), v.clone(), "string".into()));
    }
    if let Some(ref v) = m.journal {
        props.push(("journal".into(), v.clone(), "string".into()));
    }
    if let Some(ref v) = m.item_type {
        props.push(("item_type".into(), v.clone(), "string".into()));
    }
    save_properties(conn, path, &props)
}

/// Removes one linked file and returns the note path that was removed, so the
/// caller can evict it from its in-memory indices. The row is located by its
/// external file path because the note path encodes the location relative to
/// the source root, which the caller does not always know.
pub fn remove_linked_content(
    conn: &Connection,
    source_name: &str,
    file_path: &str,
) -> Result<String, String> {
    let note_path = find_linked_note_path(conn, source_name, file_path)?
        .unwrap_or_else(|| linked_note_path(source_name, file_name_from_path(file_path)));
    remove_note(conn, &note_path)?;
    Ok(note_path)
}

pub fn clear_linked_source(conn: &Connection, source_name: &str) -> Result<(), String> {
    let prefix = format!("@linked/{source_name}/");
    remove_notes_by_prefix(conn, &prefix)
}

pub fn linked_note_path(source_name: &str, relative_path: &str) -> String {
    format!("@linked/{source_name}/{relative_path}")
}

pub fn is_linked_path(path: &str) -> bool {
    path.starts_with("@linked/")
}

/// Path of `file_path` relative to its linked source root, with forward slashes.
/// Files outside the root (or a root that no longer prefixes them) collapse to
/// the bare file name so they still land directly under the source folder.
pub fn linked_relative_path(source_root: &str, file_path: &str) -> String {
    let normalized = file_path.replace('\\', "/");
    let root = source_root.replace('\\', "/");
    let root = root.trim_end_matches('/');
    if !root.is_empty() {
        if let Some(rest) = normalized.strip_prefix(root) {
            let rest = rest.trim_start_matches('/');
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    file_name_from_path(file_path).to_string()
}

pub fn query_linked_notes_by_source(
    conn: &Connection,
    source_name: &str,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    let prefix = format!("@linked/{source_name}/%");
    let mut stmt = conn
        .prepare(
            "SELECT path, title, mtime_ms, citekey, authors, year, doi, item_type, \
             external_file_path, linked_source_id, vault_relative_path, home_relative_path, \
             journal, abstract \
             FROM notes WHERE path LIKE ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![prefix], |row| linked_note_info_from_row(row))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn count_linked_notes_by_source(conn: &Connection, source_name: &str) -> Result<usize, String> {
    let prefix = format!("@linked/{source_name}/%");
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM notes WHERE path LIKE ?1",
            params![prefix],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(count as usize)
}

pub fn find_note_by_citekey(
    conn: &Connection,
    citekey: &str,
) -> Result<Option<crate::features::search::model::LinkedNoteInfo>, String> {
    conn.query_row(
        "SELECT path, title, mtime_ms, citekey, authors, year, doi, item_type, \
         external_file_path, linked_source_id, vault_relative_path, home_relative_path, \
         journal, abstract \
         FROM notes WHERE citekey = ?1 LIMIT 1",
        params![citekey],
        |row| linked_note_info_from_row(row),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn search_linked_notes(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    let pattern = like_contains_pattern(query);
    let mut stmt = conn
        .prepare(
            "SELECT path, title, mtime_ms, citekey, authors, year, doi, item_type, \
             external_file_path, linked_source_id, vault_relative_path, home_relative_path, \
             journal, abstract \
             FROM notes \
             WHERE path LIKE '@linked/%' \
               AND (LOWER(title) LIKE ?1 ESCAPE '\\' \
                    OR LOWER(citekey) LIKE ?1 ESCAPE '\\' \
                    OR LOWER(authors) LIKE ?1 ESCAPE '\\') \
             LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![pattern, limit as i64], |row| {
            linked_note_info_from_row(row)
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn find_linked_note_path(
    conn: &Connection,
    source_name: &str,
    external_file_path: &str,
) -> Result<Option<String>, String> {
    let prefix = format!("@linked/{source_name}/%");
    let path: Option<String> = conn
        .query_row(
            "SELECT path FROM notes WHERE path LIKE ?1 AND external_file_path = ?2 LIMIT 1",
            params![prefix, external_file_path],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(path)
}

pub fn resolve_linked_note_file_path(
    conn: &Connection,
    note_path: &str,
) -> Result<Option<(Option<String>, Option<String>, Option<String>)>, String> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT external_file_path, home_relative_path, vault_relative_path FROM notes WHERE path = ?1 LIMIT 1",
            params![note_path],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(row)
}

fn linked_note_info_from_row(
    row: &rusqlite::Row,
) -> rusqlite::Result<crate::features::search::model::LinkedNoteInfo> {
    Ok(crate::features::search::model::LinkedNoteInfo {
        path: row.get(0)?,
        title: row.get(1)?,
        mtime_ms: row.get(2)?,
        citekey: row.get(3)?,
        authors: row.get(4)?,
        year: row.get(5)?,
        doi: row.get(6)?,
        item_type: row.get(7)?,
        external_file_path: row.get(8)?,
        linked_source_id: row.get(9)?,
        vault_relative_path: row.get(10)?,
        home_relative_path: row.get(11)?,
        journal: row.get(12)?,
        abstract_text: row.get(13)?,
    })
}

fn file_name_from_path(path: &str) -> &str {
    Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(path)
}

fn migrate_linked_paths(conn: &Connection) {
    let has_old: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM notes WHERE path LIKE 'linked:%' LIMIT 1)",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if !has_old {
        return;
    }
    log::info!("Migrating linked:* paths to @linked/* convention");

    let mut stmt = match conn.prepare("SELECT path, source FROM notes WHERE path LIKE 'linked:%'") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("migrate_linked_paths: prepare failed: {e}");
            return;
        }
    };
    let rows: Vec<(String, Option<String>)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap_or_else(|_| panic!("query failed"))
        .filter_map(|r| r.ok())
        .collect();

    for (old_path, source) in rows {
        let source_id = source
            .as_deref()
            .and_then(|s| s.strip_prefix("linked:"))
            .unwrap_or("unknown");
        let file_name = file_name_from_path(&old_path);
        let new_path = format!("@linked/{source_id}/{file_name}");
        let new_source = format!("linked:{source_id}");

        let _ = conn.execute(
            "UPDATE notes SET path = ?1, linked_source_id = ?2 WHERE path = ?3",
            params![new_path, source_id, old_path],
        );
        let _ = conn.execute(
            "UPDATE notes_fts SET path = ?1 WHERE path = ?2",
            params![new_path, old_path],
        );
        let _ = conn.execute(
            "UPDATE note_properties SET path = ?1 WHERE path = ?2",
            params![new_path, old_path],
        );
        // note_embeddings may not exist yet (created in vector_db::init_vector_schema)
        let _ = conn.execute(
            "UPDATE note_embeddings SET path = ?1 WHERE path = ?2",
            params![new_path, old_path],
        );
        let _ = conn.execute(
            "UPDATE note_inline_tags SET path = ?1 WHERE path = ?2",
            params![new_path, old_path],
        );
        // Update source column to maintain consistency
        let _ = conn.execute(
            "UPDATE notes SET source = ?1 WHERE path = ?2",
            params![new_source, new_path],
        );
    }
    log::info!("Linked path migration complete");
}

pub fn remove_note(conn: &Connection, path: &str) -> Result<(), String> {
    conn.execute("DELETE FROM notes WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM notes_fts WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM outlinks WHERE source_path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM note_properties WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_inline_tags WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM note_sections WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_code_blocks WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tasks WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_headings WHERE note_path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_links WHERE source_path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    if let Err(e) = vector_db::remove_embedding(conn, path) {
        log::debug!("vector_db::remove_embedding skipped: {e}");
    }
    if let Err(e) = vector_db::remove_block_embeddings(conn, path) {
        log::debug!("vector_db::remove_block_embeddings skipped: {e}");
    }
    Ok(())
}

pub fn remove_notes(conn: &Connection, paths: &[String]) -> Result<(), String> {
    for path in paths {
        remove_note(conn, path)?;
    }
    Ok(())
}

fn like_prefix_pattern(prefix: &str) -> String {
    let escaped = prefix
        .replace('\\', r"\\")
        .replace('%', r"\%")
        .replace('_', r"\_");
    format!("{escaped}%")
}

pub fn remove_notes_by_prefix(conn: &Connection, prefix: &str) -> Result<(), String> {
    let like_pattern = like_prefix_pattern(prefix);
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = conn
        .execute(
            "DELETE FROM notes WHERE path LIKE ?1 ESCAPE '\\'",
            params![like_pattern],
        )
        .and_then(|_| {
            conn.execute(
                "DELETE FROM notes_fts WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM outlinks WHERE source_path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_properties WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_inline_tags WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_sections WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_code_blocks WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM tasks WHERE path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_headings WHERE note_path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .and_then(|_| {
            conn.execute(
                "DELETE FROM note_links WHERE source_path LIKE ?1 ESCAPE '\\'",
                params![like_pattern],
            )
        })
        .map(|_| ())
        .map_err(|e| e.to_string());

    match result {
        Ok(_) => {
            commit_or_rollback(conn)?;
            if let Err(e) = vector_db::remove_embeddings_by_prefix(conn, prefix) {
                log::debug!("vector_db::remove_embeddings_by_prefix skipped: {e}");
            }
            if let Err(e) = vector_db::remove_block_embeddings_by_prefix(conn, prefix) {
                log::debug!("vector_db::remove_block_embeddings_by_prefix skipped: {e}");
            }
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

pub fn list_note_paths_by_prefix(conn: &Connection, prefix: &str) -> Result<Vec<String>, String> {
    let like_pattern = like_prefix_pattern(prefix);
    let mut stmt = conn
        .prepare(
            "SELECT path
             FROM notes
             WHERE path LIKE ?1 ESCAPE '\\'
             ORDER BY path",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![like_pattern], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
pub struct IndexResult {
    pub total: usize,
    pub indexed: usize,
    pub vault_stats: Option<VaultScanStats>,
    /// The op stopped on its cancel token. `indexed` is a partial count and the
    /// caller must not report the index as finished.
    pub cancelled: bool,
}

pub struct SyncPlan {
    pub added: Vec<PathBuf>,
    pub modified: Vec<PathBuf>,
    pub removed: Vec<String>,
    pub unchanged: usize,
}

pub fn get_cached_titles(
    conn: &Connection,
    paths: &[String],
) -> Result<HashMap<String, String>, String> {
    if paths.is_empty() {
        return Ok(HashMap::new());
    }

    let placeholders: Vec<&str> = paths.iter().map(|_| "?").collect();
    let sql = format!(
        "SELECT path, title FROM notes WHERE path IN ({})",
        placeholders.join(",")
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let params: Vec<&dyn rusqlite::types::ToSql> = paths
        .iter()
        .map(|p| p as &dyn rusqlite::types::ToSql)
        .collect();

    let rows = stmt
        .query_map(params.as_slice(), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;

    let mut map = HashMap::with_capacity(paths.len());
    for row in rows {
        let (path, title) = row.map_err(|e| e.to_string())?;
        map.insert(path, title);
    }
    Ok(map)
}

/// Everything a folder listing needs about a note, sourced from the index so the
/// listing never has to open and read the note file itself.
#[derive(Debug, Clone)]
pub struct CachedNoteMeta {
    pub title: String,
    pub content_snippet: Option<String>,
    pub mtime_ms: i64,
    pub size_bytes: i64,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub is_a: Option<String>,
}

pub fn get_cached_note_meta(
    conn: &Connection,
    paths: &[String],
) -> Result<HashMap<String, CachedNoteMeta>, String> {
    if paths.is_empty() {
        return Ok(HashMap::new());
    }

    let placeholders: String = paths.iter().map(|_| "?").collect::<Vec<_>>().join(",");

    let sql = format!(
        "SELECT path, title, content_snippet, mtime_ms, size_bytes \
         FROM notes WHERE path IN ({})",
        placeholders
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(paths.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                CachedNoteMeta {
                    title: row.get(1)?,
                    content_snippet: row.get::<_, Option<String>>(2)?,
                    mtime_ms: row.get(3)?,
                    size_bytes: row.get(4)?,
                    color: None,
                    icon: None,
                    is_a: None,
                },
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut map = HashMap::with_capacity(paths.len());
    for row in rows {
        let (path, meta) = row.map_err(|e| e.to_string())?;
        map.insert(path, meta);
    }

    let prop_sql = format!(
        "SELECT path, key, value FROM note_properties \
         WHERE path IN ({}) AND key IN ('color','icon','type') AND value != ''",
        placeholders
    );
    let mut prop_stmt = conn.prepare(&prop_sql).map_err(|e| e.to_string())?;
    let prop_rows = prop_stmt
        .query_map(rusqlite::params_from_iter(paths.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for prop_res in prop_rows {
        let (path, key, value) = prop_res.map_err(|e| e.to_string())?;
        let Some(meta) = map.get_mut(&path) else {
            continue;
        };
        match key.as_str() {
            "color" => meta.color = Some(value),
            "icon" => meta.icon = Some(value),
            "type" => meta.is_a = Some(value),
            _ => {}
        }
    }

    Ok(map)
}

pub fn get_manifest(conn: &Connection) -> Result<BTreeMap<String, (i64, i64)>, String> {
    let mut stmt = conn
        .prepare("SELECT path, mtime_ms, size_bytes FROM notes")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (path, mtime, size) = row.map_err(|e| e.to_string())?;
        map.insert(path, (mtime, size));
    }
    Ok(map)
}

pub fn compute_sync_plan(
    vault_root: &Path,
    manifest: &BTreeMap<String, (i64, i64)>,
    disk_files: &[PathBuf],
) -> SyncPlan {
    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut unchanged: usize = 0;

    let mut seen_paths: BTreeSet<String> = BTreeSet::new();

    for abs in disk_files {
        let rel = match abs.strip_prefix(vault_root) {
            Ok(r) => storage::normalize_relative_path(r),
            Err(_) => continue,
        };

        seen_paths.insert(rel.clone());

        match manifest.get(&rel) {
            None => added.push(abs.clone()),
            Some(&(db_mtime, db_size)) => match notes_service::file_meta(abs) {
                Ok((disk_mtime, _, disk_size)) => {
                    if disk_mtime != db_mtime || disk_size != db_size {
                        modified.push(abs.clone());
                    } else {
                        unchanged += 1;
                    }
                }
                Err(_) => modified.push(abs.clone()),
            },
        }
    }

    let removed: Vec<String> = manifest
        .keys()
        .filter(|p| !seen_paths.contains(p.as_str()) && !is_linked_path(p))
        .cloned()
        .collect();

    SyncPlan {
        added,
        modified,
        removed,
        unchanged,
    }
}

// Incremental sync keeps a small write txn so a cancel/rollback loses little and
// readers see updates sooner. Full rebuild favors throughput: fewer commits over
// a bulk, fully-rebuildable dataset.
const BATCH_SIZE: usize = 100;
const REBUILD_BATCH_SIZE: usize = 500;

/// Bound on how many values go into one `IN (?,?,…)` list. Bundled SQLite caps
/// bound parameters at 32766; this leaves ample room for other params.
pub(crate) const SQL_IN_CHUNK: usize = 900;

/// Refreshes SQLite's query-planner statistics after a bulk index operation.
/// Cheap (a near no-op when little changed) and keeps planner choices sound as
/// the index grows from delete-and-reinsert churn.
fn run_pragma_optimize(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA optimize")
        .map_err(|e| e.to_string())
}

const ATTACHMENT_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".ico",
    ".pdf", ".html", ".htm", ".epub",
    ".mp3", ".mp4", ".wav", ".ogg", ".webm", ".flac",
    ".zip", ".tar", ".gz", ".rar",
    ".csv", ".xlsx", ".docx", ".pptx",
];

fn is_attachment_target(target: &str) -> bool {
    let lower = target.to_lowercase();
    ATTACHMENT_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

#[derive(Debug, Serialize, Type)]
pub struct AttachmentLink {
    pub target_path: String,
    pub display_text: String,
}

pub fn get_attachment_links(conn: &Connection, path: &str) -> Result<Vec<AttachmentLink>, String> {
    let sql = "SELECT target_path, link_text, link_type
               FROM note_links
               WHERE source_path = ?1
                 AND (link_type = 'embed' OR (link_type = 'markdown' AND target_path NOT LIKE '%.md'))
               ORDER BY target_path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok(AttachmentLink {
                target_path: row.get(0)?,
                display_text: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn note_targets(links: &[ExtractedLink]) -> Vec<LinkTarget> {
    links
        .iter()
        .filter(|link| !link.target.is_empty() && !is_attachment_target(&link.target))
        .map(|link| {
            let target = link.target.clone();
            if link.is_wiki { LinkTarget::Wiki(target) } else { LinkTarget::Markdown(target) }
        })
        .collect()
}

fn is_indexed(conn: &Connection, path: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM notes WHERE path = ?1)", params![path], |row| row.get(0))
        .map_err(|e| e.to_string())
}

fn all_note_paths(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn.prepare("SELECT path FROM notes").map_err(|e| e.to_string())?;
    let paths = stmt.query_map([], |row| row.get(0)).map_err(|e| e.to_string())?;
    paths.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn resolve_batch_outlinks(
    conn: &Connection,
    pending_links: &[(String, Vec<LinkTarget>)],
) -> Result<(), String> {
    if pending_links.is_empty() {
        return Ok(());
    }
    let has_links = pending_links.iter().any(|(_, targets)| !targets.is_empty());
    let resolver = LinkResolver::new(if has_links { all_note_paths(conn)? } else { Vec::new() });

    for (source, targets) in pending_links {
        let paths: BTreeSet<String> = targets
            .iter()
            .filter_map(|target| resolver.resolve(source, target))
            .filter(|path| path != source)
            .collect();
        set_outlinks(conn, source, &paths.into_iter().collect::<Vec<_>>())?;
    }
    Ok(())
}

/// Resolves the links of each note that has a planned link, because a note can be
/// indexed after the notes that link to it. With `made`, only the notes with a
/// planned link to that file name.
fn link_planned_notes(conn: &Connection, made: Option<&str>) -> Result<(), String> {
    let made_name = made.map(|path| file_name_from_path(path).to_lowercase());
    let sources: BTreeSet<String> = conn
        .prepare(
            "SELECT o.source_path, o.target_path FROM outlinks o
             LEFT JOIN notes n ON n.path = o.target_path
             WHERE n.path IS NULL AND o.source_path NOT LIKE '@linked/%'",
        )
        .and_then(|mut stmt| {
            stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|(_, target)| {
            made_name.as_ref().is_none_or(|name| file_name_from_path(target).to_lowercase() == *name)
        })
        .map(|(source, _)| source)
        .collect();
    if sources.is_empty() {
        return Ok(());
    }
    let (notes, boards): (Vec<String>, Vec<String>) =
        sources.into_iter().partition(|path| path.ends_with(".md"));
    let mut pending = targets_from_indexed_text(conn, Some(&notes))?;
    for board in boards {
        let targets = outlink_paths(conn, &board)?.into_iter().map(LinkTarget::Wiki).collect();
        pending.push((board, targets));
    }
    resolve_batch_outlinks(conn, &pending)
}

fn outlink_paths(conn: &Connection, source: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT target_path FROM outlinks WHERE source_path = ?1")
        .map_err(|e| e.to_string())?;
    let paths = stmt.query_map(params![source], |row| row.get(0)).map_err(|e| e.to_string())?;
    paths.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

fn link_planned_notes_in_transaction(conn: &Connection) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    link_planned_notes(&tx, None)?;
    tx.commit().map_err(|e| e.to_string())
}

/// The link targets of `paths`, or of each note, from the indexed text.
fn targets_from_indexed_text(
    conn: &Connection,
    paths: Option<&[String]>,
) -> Result<Vec<(String, Vec<LinkTarget>)>, String> {
    let paths_json = paths.map(serde_json::to_string).transpose().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT path, body FROM notes_fts
             WHERE path LIKE '%.md' AND path NOT LIKE '@linked/%'
               AND (?1 IS NULL OR path IN (SELECT value FROM json_each(?1)))",
        )
        .map_err(|e| e.to_string())?;
    let targets = stmt
        .query_map(params![paths_json], |row| {
            let body: String = row.get(1)?;
            Ok((row.get(0)?, note_targets(&extract_links(&body, &[]))))
        })
        .map_err(|e| e.to_string())?;
    targets.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Resolves the links of each note again from the indexed text. A scan visits only
/// changed files, so it would leave the old targets in the notes that nobody edits.
fn relink_notes(conn: &Connection) -> Result<(), String> {
    migrate_in_one_transaction(conn, |tx| {
        if schema_version(tx) >= RESOLVED_LINKS_VERSION {
            return Ok(());
        }
        resolve_batch_outlinks(tx, &targets_from_indexed_text(tx, None)?)?;
        tx.pragma_update(None, "user_version", RESOLVED_LINKS_VERSION).map_err(|e| e.to_string())
    })
    .map_err(|e| format!("resolve the links of the indexed notes: {e}"))
}

pub fn rebuild_index(
    app: Option<&tauri::AppHandle>,
    vault_id: &str,
    conn: &Connection,
    vault_root: &Path,
    cancel: &AtomicBool,
    on_progress: &dyn Fn(usize, usize),
    yield_fn: &mut dyn FnMut(),
) -> Result<IndexResult, String> {
    conn.execute("DELETE FROM notes WHERE path NOT LIKE '@linked/%'", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM notes_fts WHERE path NOT LIKE '@linked/%'", [])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM outlinks WHERE source_path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_headings WHERE note_path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_links WHERE source_path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_inline_tags WHERE path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_sections WHERE path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_code_blocks WHERE path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tasks WHERE path NOT LIKE '@linked/%'", [])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM note_properties WHERE path NOT LIKE '@linked/%'",
        [],
    )
    .map_err(|e| e.to_string())?;

    init_schema(conn)?;

    let paths = list_indexable_files(app, vault_id, vault_root)?;
    let total = paths.len();
    on_progress(0, total);

    let mut indexed: usize = 0;
    let mut cancelled = false;
    for batch in paths.chunks(REBUILD_BATCH_SIZE) {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let mut pending_links: Vec<(String, Vec<LinkTarget>)> = Vec::new();

        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;

        for abs in batch {
            indexed += 1;
            let mut meta = match extract_file_meta(abs, vault_root) {
                Ok(m) => m,
                Err(e) => {
                    log::warn!("skip {}: {}", abs.display(), e);
                    continue;
                }
            };

            index_single_file_from_disk(conn, abs, &mut meta, &mut pending_links)?;
        }

        resolve_batch_outlinks(conn, &pending_links)?;
        commit_or_rollback(conn)?;
        on_progress(indexed, total);
        yield_fn();
    }

    link_planned_notes_in_transaction(conn)?;

    if let Err(e) = run_pragma_optimize(conn) {
        log::warn!("rebuild_index: PRAGMA optimize failed: {e}");
    }

    Ok(IndexResult {
        total,
        indexed,
        vault_stats: None,
        cancelled,
    })
}

fn index_single_file_from_disk(
    conn: &Connection,
    abs: &Path,
    meta: &mut IndexNoteMeta,
    pending_links: &mut Vec<(String, Vec<LinkTarget>)>,
) -> Result<(), String> {
    use crate::features::search::text_extractor::extract_content;

    if meta.size_bytes > constants::MAX_INDEXABLE_FILE_SIZE as i64 {
        log::warn!(
            "skip indexing body for {} ({} bytes)",
            abs.display(),
            meta.size_bytes
        );
        upsert_plain_content(conn, meta, "", &[])?;
        pending_links.push((meta.path.clone(), vec![]));
        return Ok(());
    }

    let category = classify_file(abs);
    meta.file_type = Some(category.as_str().to_string());

    match category {
        FileCategory::Markdown | FileCategory::Canvas => {
            let raw = io_utils::read_file_to_string(abs).unwrap_or_default();
            index_single_file_text(conn, abs, &raw, meta, pending_links)
        }
        FileCategory::Pdf => {
            let bytes = std::fs::read(abs).unwrap_or_default();
            let content = extract_content(abs, &bytes);
            if content.body.is_empty() {
                log::warn!("PDF extraction empty for {}", abs.display());
            }
            upsert_plain_content(conn, meta, &content.body, &content.page_offsets)?;
            pending_links.push((meta.path.clone(), vec![]));
            Ok(())
        }
        FileCategory::Html => {
            let bytes = std::fs::read(abs).unwrap_or_default();
            let content = extract_content(abs, &bytes);
            if let Some(t) = &content.title {
                if !t.is_empty() {
                    meta.title = t.clone();
                }
            }
            upsert_plain_content(conn, meta, &content.body, &content.page_offsets)?;
            pending_links.push((meta.path.clone(), vec![]));
            Ok(())
        }
        FileCategory::Epub => {
            let bytes = std::fs::read(abs).unwrap_or_default();
            let content = extract_content(abs, &bytes);
            if let Some(t) = &content.title {
                if !t.is_empty() {
                    meta.title = t.clone();
                }
            }
            upsert_plain_content(conn, meta, &content.body, &content.page_offsets)?;
            pending_links.push((meta.path.clone(), vec![]));
            Ok(())
        }
        FileCategory::Code | FileCategory::Text => {
            let bytes = std::fs::read(abs).unwrap_or_default();
            let content = extract_content(abs, &bytes);
            upsert_plain_content(conn, meta, &content.body, &content.page_offsets)?;
            pending_links.push((meta.path.clone(), vec![]));
            Ok(())
        }
        FileCategory::Binary => {
            upsert_plain_content(conn, meta, "", &[])?;
            pending_links.push((meta.path.clone(), vec![]));
            Ok(())
        }
    }
}

fn index_single_file_text(
    conn: &Connection,
    abs: &Path,
    raw: &str,
    meta: &mut IndexNoteMeta,
    pending_links: &mut Vec<(String, Vec<LinkTarget>)>,
) -> Result<(), String> {
    if is_canvas_file(abs) {
        let body = extract_indexable_body(abs, raw);
        upsert_note_inner(conn, meta, &body)?;
        let targets = crate::features::canvas::canvas_link_extractor::extract_all_link_targets(raw)
            .unwrap_or_default();
        let targets = targets.into_iter().map(LinkTarget::Wiki).collect();
        pending_links.push((meta.path.clone(), targets));
    } else if abs.extension().and_then(|x| x.to_str()) == Some("md") {
        meta.title = extract_title_from_markdown(raw).unwrap_or_else(|| meta.name.clone());
        let targets = upsert_note_inner(conn, meta, raw)?;
        pending_links.push((meta.path.clone(), targets));
        let props = extract_frontmatter_properties(raw);
        save_properties(conn, &meta.path, &props)?;
        invalidate_changed_embeddings(conn, &meta.path, raw, &meta.title)?;
    }
    Ok(())
}

pub fn sync_index(
    app: Option<&tauri::AppHandle>,
    vault_id: &str,
    conn: &Connection,
    vault_root: &Path,
    cancel: &AtomicBool,
    on_progress: &dyn Fn(usize, usize),
    yield_fn: &mut dyn FnMut(),
) -> Result<IndexResult, String> {
    let manifest = get_manifest(conn).unwrap_or_else(|e| {
        log::warn!("sync_index: get_manifest failed, treating as empty: {e}");
        BTreeMap::new()
    });
    log::info!(
        "sync_index: manifest has {} entries, vault_root={}",
        manifest.len(),
        vault_root.display()
    );
    // A git-managed vault whose HEAD has not advanced since the last sync, and
    // whose working tree was clean then and is clean now, has nothing new to
    // index: in-app edits reach this thread through the save path or the
    // filesystem watcher, so the full walk would only re-stat an
    // already-indexed tree. A dirty tree on either side means files changed
    // outside the app without a commit, which HEAD alone cannot see; a sync
    // over a dirty tree therefore records no commit at all. (ref: H2)
    let git = GitSnapshot::capture(vault_root);
    if vault_unchanged(
        git.as_ref(),
        get_index_meta(conn, "last_indexed_commit").as_deref(),
    ) {
        log::info!("sync_index: git HEAD unchanged and tree clean since last sync; skipping full vault walk");
        on_progress(0, 0);
        return Ok(IndexResult {
            total: manifest.len(),
            indexed: 0,
            vault_stats: None,
            cancelled: false,
        });
    }
    let scan = scan_vault(app, vault_id, vault_root)?;
    let vault_stats = Some(scan.stats);
    let disk_files = scan.indexable_files;
    log::info!("sync_index: scanned {} disk files", disk_files.len());
    let plan = compute_sync_plan(vault_root, &manifest, &disk_files);

    let change_count = plan.added.len() + plan.modified.len() + plan.removed.len();

    if change_count == 0 {
        log::info!(
            "sync_index: no changes ({} files unchanged)",
            plan.unchanged
        );
        // A complete walk that found nothing is exactly the state the fast
        // path exists to skip next time; without recording it here every
        // launch after a commit of already-indexed edits walks again.
        record_git_snapshot(conn, git.as_ref());
        on_progress(0, 0);
        return Ok(IndexResult {
            total: plan.unchanged,
            indexed: 0,
            vault_stats,
            cancelled: false,
        });
    }

    log::info!(
        "sync_index: {} added, {} modified, {} removed, {} unchanged",
        plan.added.len(),
        plan.modified.len(),
        plan.removed.len(),
        plan.unchanged
    );

    let total = plan.added.len() + plan.modified.len() + plan.removed.len();
    on_progress(0, total);
    let mut indexed: usize = 0;
    let mut cancelled = false;

    for batch in plan.removed.chunks(BATCH_SIZE) {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;
        for path in batch {
            remove_note(conn, path)?;
            indexed += 1;
        }
        commit_or_rollback(conn)?;
        on_progress(indexed, total);
        yield_fn();
    }

    let upsert_files: Vec<&PathBuf> = plan.added.iter().chain(plan.modified.iter()).collect();

    for batch in upsert_files.chunks(BATCH_SIZE) {
        if cancelled || cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let mut pending_links: Vec<(String, Vec<LinkTarget>)> = Vec::new();

        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;

        for abs in batch {
            indexed += 1;
            let mut meta = match extract_file_meta(abs, vault_root) {
                Ok(m) => m,
                Err(e) => {
                    log::warn!("skip {}: {}", abs.display(), e);
                    continue;
                }
            };

            index_single_file_from_disk(conn, abs, &mut meta, &mut pending_links)?;
        }

        resolve_batch_outlinks(conn, &pending_links)?;
        commit_or_rollback(conn)?;
        on_progress(indexed, total);
        yield_fn();
    }

    if !plan.added.is_empty() {
        link_planned_notes_in_transaction(conn)?;
    }

    // A cancelled sync left files unvisited, so recording the commit would mark
    // an incomplete index as up to date with that revision.
    if !cancelled {
        record_git_snapshot(conn, git.as_ref());
    }

    if let Err(e) = run_pragma_optimize(conn) {
        log::warn!("sync_index: PRAGMA optimize failed: {e}");
    }

    Ok(IndexResult {
        total: total + plan.unchanged,
        indexed,
        vault_stats,
        cancelled,
    })
}

pub fn sync_index_paths(
    _app: Option<&tauri::AppHandle>,
    _vault_id: &str,
    conn: &Connection,
    vault_root: &Path,
    cancel: &AtomicBool,
    on_progress: &dyn Fn(usize, usize),
    _yield_fn: &mut dyn FnMut(),
    changed_paths: &[String],
    removed_paths: &[String],
) -> Result<IndexResult, String> {
    let total = changed_paths.len() + removed_paths.len();
    if total == 0 {
        on_progress(0, 0);
        return Ok(IndexResult {
            total: 0,
            indexed: 0,
            vault_stats: None,
            cancelled: false,
        });
    }

    on_progress(0, total);
    let mut indexed: usize = 0;
    let mut cancelled = false;

    // Both phases roll back as a unit on cancel, so `indexed` is rewound to the
    // last committed value rather than counting work SQLite threw away.
    if !removed_paths.is_empty() {
        let committed = indexed;
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;
        for path in removed_paths {
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            remove_note(conn, path)?;
            indexed += 1;
        }
        if cancelled {
            conn.execute_batch("ROLLBACK").ok();
            indexed = committed;
        } else {
            commit_or_rollback(conn)?;
            on_progress(indexed, total);
        }
    }

    if !cancelled && !changed_paths.is_empty() {
        let committed = indexed;
        let mut pending_links: Vec<(String, Vec<LinkTarget>)> = Vec::new();
        let mut has_new_notes = false;
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;

        for rel_path in changed_paths {
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            let abs = vault_root.join(rel_path);
            if !abs.exists() {
                remove_note(conn, rel_path)?;
                indexed += 1;
                continue;
            }
            let mut meta = match extract_file_meta(&abs, vault_root) {
                Ok(m) => m,
                Err(e) => {
                    log::warn!("sync_paths: skip {}: {}", abs.display(), e);
                    indexed += 1;
                    continue;
                }
            };
            has_new_notes |= !is_indexed(conn, &meta.path)?;
            index_single_file_from_disk(conn, &abs, &mut meta, &mut pending_links)?;
            indexed += 1;
        }

        // resolve_batch_outlinks and COMMIT only run inside a live transaction:
        // the old code rolled back and fell through to both, so the COMMIT
        // failed and a cancel surfaced as an index failure.
        if cancelled {
            conn.execute_batch("ROLLBACK").ok();
            indexed = committed;
        } else {
            resolve_batch_outlinks(conn, &pending_links)?;
            if has_new_notes {
                link_planned_notes(conn, None)?;
            }
            commit_or_rollback(conn)?;
            on_progress(indexed, total);
        }
    }

    Ok(IndexResult {
        total,
        indexed,
        vault_stats: None,
        cancelled,
    })
}

/// HEAD plus working-tree cleanliness, read once at the start of a sync so the
/// values recorded at the end describe the tree that was actually walked.
struct GitSnapshot {
    head: String,
    clean: bool,
}

impl GitSnapshot {
    fn capture(vault_root: &Path) -> Option<Self> {
        // Git reports a held edit as unchanged, so the tree can look clean.
        if has_held_edits(vault_root) {
            return None;
        }
        let head = git_stdout(vault_root, &["rev-parse", "HEAD"])?;
        // Scoped to the vault subtree: a vault nested in a larger repo must
        // not pay for the whole tree, and the status refresh must not take
        // the index lock from under the user's own git commands.
        let status = git_stdout(
            vault_root,
            &["--no-optional-locks", "status", "--porcelain", "--", "."],
        )?;
        Some(Self {
            head,
            clean: status.is_empty(),
        })
    }
}

fn record_git_snapshot(conn: &Connection, git: Option<&GitSnapshot>) {
    let Some(git) = git else { return };
    if git.clean {
        let _ = set_index_meta(conn, "last_indexed_commit", &git.head);
    } else {
        log::info!("sync_index: working tree dirty; next sync will walk the vault again");
        let _ = delete_index_meta(conn, "last_indexed_commit");
    }
}

fn git_stdout(vault_root: &Path, args: &[&str]) -> Option<String> {
    let output = std::process::Command::new("git")
        .args(args)
        .current_dir(vault_root)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Whether a full `scan_vault` walk can be skipped because nothing has changed
/// since the last recorded sync. A git-managed vault keys on its HEAD commit
/// plus a clean working tree now (the stored commit is only ever written over
/// a clean tree); a non-git vault has no equally cheap complete signal and
/// always walks. Split from `sync_index` so the decision is testable without
/// a git checkout.
fn vault_unchanged(current: Option<&GitSnapshot>, stored_head: Option<&str>) -> bool {
    match (current, stored_head) {
        (Some(git), Some(stored)) => git.clean && git.head == stored,
        _ => false,
    }
}

pub fn get_fts_body(conn: &Connection, path: &str) -> Option<String> {
    conn.query_row(
        "SELECT body FROM notes_fts WHERE path = ?1",
        params![path],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .map(|body| body.replace('\0', ""))
}

/// The bodies of `paths`, in one read of the table: `notes_fts` has no index on `path`.
pub(crate) fn get_fts_bodies(
    conn: &Connection,
    paths: &[&str],
) -> Result<HashMap<String, String>, String> {
    if paths.is_empty() {
        return Ok(HashMap::new());
    }
    let paths_json = serde_json::to_string(paths).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT path, body FROM notes_fts WHERE path IN (SELECT value FROM json_each(?1))")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![paths_json], |row| {
            Ok((row.get(0)?, row.get::<_, String>(1)?.replace('\0', "")))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn note_embed_facts(conn: &Connection) -> Result<BTreeMap<String, NoteEmbedFacts>, String> {
    let mut stmt = conn
        .prepare("SELECT path, file_type, source, word_count, mtime_ms, size_bytes FROM notes")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                NoteEmbedFacts {
                    file_type: row.get(1)?,
                    source: row.get(2)?,
                    word_count: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    mtime_ms: row.get(4)?,
                    size_bytes: row.get(5)?,
                },
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_all_notes_from_db(conn: &Connection) -> Result<BTreeMap<String, IndexNoteMeta>, String> {
    let mut stmt = conn
        .prepare("SELECT path, title, mtime_ms, size_bytes, file_type FROM notes")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            note_meta_from_row_cols(
                row,
                MetaCols {
                    file_type: Some(4),
                    blurb: None,
                },
            )
        })
        .map_err(|e| e.to_string())?;
    let mut map = BTreeMap::new();
    for row in rows {
        let meta = row.map_err(|e| e.to_string())?;
        map.insert(meta.path.clone(), meta);
    }
    Ok(map)
}

pub fn get_all_graph_edges(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    // No DISTINCT: outlinks has PRIMARY KEY(source_path, target_path), so the
    // pairs are already unique and DISTINCT only buys a temp b-tree.
    let sql = "SELECT source_path, target_path
               FROM outlinks
               WHERE source_path IN (SELECT path FROM notes)
                 AND target_path IN (SELECT path FROM notes)
                 AND source_path != target_path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let source: String = row.get(0)?;
            let target: String = row.get(1)?;
            Ok((source, target))
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_all_notes_chunked(
    conn: &Connection,
    chunk_size: usize,
    callback: &dyn Fn(Vec<IndexNoteMeta>, usize),
) -> Result<usize, String> {
    let total = get_note_count(conn)?;
    let mut stmt = conn
        .prepare("SELECT path, title, mtime_ms, size_bytes, file_type FROM notes")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            note_meta_from_row_cols(
                row,
                MetaCols {
                    file_type: Some(4),
                    blurb: None,
                },
            )
        })
        .map_err(|e| e.to_string())?;

    let mut chunk = Vec::with_capacity(chunk_size);
    let mut emitted = 0usize;
    for row in rows {
        let meta = row.map_err(|e| e.to_string())?;
        chunk.push(meta);
        if chunk.len() >= chunk_size {
            emitted += chunk.len();
            callback(std::mem::take(&mut chunk), emitted);
            chunk = Vec::with_capacity(chunk_size);
        }
    }
    if !chunk.is_empty() {
        emitted += chunk.len();
        callback(chunk, emitted);
    }
    Ok(total)
}

pub fn get_all_graph_edges_chunked(
    conn: &Connection,
    chunk_size: usize,
    callback: &dyn Fn(Vec<(String, String)>, usize),
) -> Result<usize, String> {
    // No DISTINCT: outlinks has PRIMARY KEY(source_path, target_path), so the
    // pairs are already unique and DISTINCT only buys a temp b-tree.
    let sql = "SELECT source_path, target_path
               FROM outlinks
               WHERE source_path IN (SELECT path FROM notes)
                 AND target_path IN (SELECT path FROM notes)
                 AND source_path != target_path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let source: String = row.get(0)?;
            let target: String = row.get(1)?;
            Ok((source, target))
        })
        .map_err(|e| e.to_string())?;

    let mut chunk = Vec::with_capacity(chunk_size);
    let mut emitted = 0usize;
    for row in rows {
        let pair = row.map_err(|e| e.to_string())?;
        chunk.push(pair);
        if chunk.len() >= chunk_size {
            emitted += chunk.len();
            callback(std::mem::take(&mut chunk), emitted);
            chunk = Vec::with_capacity(chunk_size);
        }
    }
    if !chunk.is_empty() {
        emitted += chunk.len();
        callback(chunk, emitted);
    }
    Ok(emitted)
}

fn escape_fts_query(query: &str) -> String {
    fts_terms(query)
        .iter()
        .map(|term| format!("\"{term}\"*"))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Build an FTS5 MATCH expression for a free-text query.
///
/// Multi-word queries are matched two ways, OR-ed together: an exact-phrase
/// clause and the prefix-AND clause of the individual terms. The phrase clause
/// is what lets a verbatim multi-word match rank highly. When every term is a
/// common word (e.g. "name of the game"), each term's IDF collapses toward zero
/// and bm25 can no longer distinguish a note containing the verbatim phrase from
/// notes that merely repeat the words; without the phrase arm the correct note
/// ranks arbitrarily. The prefix-AND arm preserves recall when the exact phrase
/// is absent. Single-word queries keep the original prefix behavior.
fn build_fts_match(query: &str, scope: SearchScope) -> String {
    let terms = fts_terms(query);

    if terms.is_empty() {
        return String::new();
    }

    let prefix_and = terms
        .iter()
        .map(|t| format!("\"{t}\"*"))
        .collect::<Vec<_>>()
        .join(" ");

    let expr = if terms.len() >= 2 {
        let phrase = terms.join(" ");
        format!("\"{phrase}\" OR ({prefix_and})")
    } else {
        prefix_and
    };

    scope_fts_expr(expr, scope)
}

/// Which notes a keyword search accepts: those that hold each word of the
/// query, or those that hold at least one of its content words.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum KeywordRule {
    EveryWord,
    AnyContentWord,
}

impl KeywordRule {
    pub fn terms(self, query: &str) -> Vec<String> {
        match self {
            Self::EveryWord => fts_terms(query),
            Self::AnyContentWord => content_terms(query),
        }
    }

    fn fts_match(self, query: &str, scope: SearchScope) -> String {
        match self {
            Self::EveryWord => build_fts_match(query, scope),
            Self::AnyContentWord => build_any_content_word_match(query, scope),
        }
    }
}

const FUNCTION_WORDS: &[&str] = &[
    // Questions
    "what", "which", "who", "whom", "whose", "when", "where", "why", "how",
    // Auxiliary verbs
    "am", "is", "are", "was", "were", "be", "been", "being", "do", "does", "did", "have", "has",
    "had", "can", "could", "will", "would", "shall", "should",
    // Articles and pronouns
    "a", "an", "the", "i", "me", "my", "we", "us", "our", "you", "your", "he", "him", "his", "she",
    "her", "it", "its", "they", "them", "their", "this", "that", "these", "those", "there",
    // Prepositions and conjunctions
    "about", "at", "by", "for", "from", "in", "into", "of", "on", "to", "with", "and", "or", "but",
    "if", "so", "than", "then", "as", "not", "no", "any", "all", "some",
    // What an apostrophe leaves behind: what's, I'm, we're, I've, I'll, I'd
    "s", "m", "re", "ve", "ll", "d",
];

// A typed question has fewer content words than this, and each word adds the
// notes that hold it to the ranking.
const MAX_CONTENT_TERMS: usize = 32;

fn content_terms(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    query
        .replace('\u{2019}', "'")
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.to_lowercase().ends_with("n't"))
        .flat_map(fts_terms)
        .flat_map(|term| split_cjk_pairs(&term))
        .filter(|term| {
            let word = term.to_lowercase();
            !FUNCTION_WORDS.contains(&word.as_str()) && seen.insert(word)
        })
        .take(MAX_CONTENT_TERMS)
        .collect()
}

/// Chinese and Japanese have no spaces to tell the words of a question apart, so
/// each two characters in sequence are a term. Most words have two or more.
fn split_cjk_pairs(term: &str) -> Vec<String> {
    let chars: Vec<char> = term.chars().collect();
    chars
        .chunk_by(|a, b| is_cjk(*a) == is_cjk(*b))
        .flat_map(|run| {
            if is_cjk(run[0]) && run.len() > 2 {
                run.windows(2).map(String::from_iter).collect()
            } else {
                vec![String::from_iter(run)]
            }
        })
        .collect()
}

// A single ASCII letter or digit matches only itself. As a prefix it would
// accept nearly every note, because here one term is enough.
fn build_any_content_word_match(query: &str, scope: SearchScope) -> String {
    let terms = content_terms(query);
    if terms.is_empty() {
        return String::new();
    }
    let any = terms
        .iter()
        .map(|term| if term.len() == 1 { format!("\"{term}\"") } else { format!("\"{term}\"*") })
        .collect::<Vec<_>>()
        .join(" OR ");
    scope_fts_expr(any, scope)
}

fn fts_terms(query: &str) -> Vec<String> {
    query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|term| !term.is_empty())
        .map(String::from)
        .collect()
}

fn scope_fts_expr(expr: String, scope: SearchScope) -> String {
    match scope {
        SearchScope::All => expr,
        SearchScope::Title => format!("title : ({expr})"),
        SearchScope::Path => format!("path : ({expr})"),
        SearchScope::Content => format!("body : ({expr})"),
    }
}

/// The subset of `candidates` containing the query as a verbatim phrase. Empty
/// for single-term queries, where the phrase is the term and would only repeat
/// the FTS ranking.
pub fn paths_matching_phrase(
    conn: &Connection,
    query: &str,
    scope: SearchScope,
    candidates: &[&str],
) -> Result<HashSet<String>, String> {
    let terms = fts_terms(query);
    if terms.len() < 2 || candidates.is_empty() {
        return Ok(HashSet::new());
    }

    let match_expr = scope_fts_expr(format!("\"{}\"", terms.join(" ")), scope);
    let placeholders = (2..=candidates.len() + 1)
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT path FROM notes_fts WHERE notes_fts MATCH ?1 AND path IN ({placeholders})"
    );

    let mut params: Vec<&dyn rusqlite::ToSql> = vec![&match_expr];
    params.extend(candidates.iter().map(|p| p as &dyn rusqlite::ToSql));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params.as_slice(), |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<HashSet<_>, _>>()
        .map_err(|e| e.to_string())
}

const MATCH_OPEN: char = '\u{1}';
const MATCH_CLOSE: char = '\u{2}';

/// For each of `paths` whose body matches the query, the section that holds the
/// best match: the verbatim phrase first, then the most distinct query words,
/// then the most matches, then the earliest. FTS marks the matches itself, so a
/// section matches by the same case, accent and prefix rules as the note did.
/// Matches with no text between them get one pair of marks, as the parts of a Chinese
/// or Japanese question do.
pub fn matched_sections(
    conn: &Connection,
    query: &str,
    scope: SearchScope,
    rule: KeywordRule,
    paths: &[&str],
) -> Result<HashMap<String, LineRange>, String> {
    let match_expr = rule.fts_match(query, scope);
    if match_expr.is_empty() || paths.is_empty() {
        return Ok(HashMap::new());
    }

    let paths_json = serde_json::to_string(paths).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT path, highlight(notes_fts, 3, char(1), char(2)) FROM notes_fts
             WHERE notes_fts MATCH ?1 AND path IN (SELECT value FROM json_each(?2))",
        )
        .map_err(|e| e.to_string())?;
    let marked_bodies = stmt
        .query_map(params![match_expr, paths_json], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let terms: Vec<String> = rule.terms(query).iter().map(|t| t.to_lowercase()).collect();
    let mut matched = HashMap::new();
    for (path, body) in marked_bodies {
        let matches = marked_matches(&body);
        if let Some(section) = best_matched_section(&section_ranges(conn, &path)?, &matches, &terms) {
            matched.insert(path, section);
        }
    }
    Ok(matched)
}

/// The zero-based line in `body` of the first match in `marked`, which is a part of
/// `body` with marks around each match.
fn line_of_first_match(marked: &str, body: &str) -> Option<u32> {
    let (before_match, _) = marked.split_once(MATCH_OPEN)?;
    let part = marked.replace([MATCH_OPEN, MATCH_CLOSE], "");
    let match_start = body.find(&part)? + before_match.len();
    Some(body[..match_start].matches('\n').count() as u32)
}

/// Each marked match with the zero-based line it starts on.
fn marked_matches(body: &str) -> Vec<(u32, String)> {
    let mut line = 0;
    let mut matches = Vec::new();
    let mut open: Option<(u32, String)> = None;
    for c in body.chars() {
        match c {
            MATCH_OPEN => open = Some((line, String::new())),
            MATCH_CLOSE => matches.extend(open.take()),
            _ => {
                if let Some((_, text)) = open.as_mut() {
                    text.push(c);
                }
            }
        }
        if c == '\n' {
            line += 1;
        }
    }
    matches
}

fn section_ranges(conn: &Connection, path: &str) -> Result<Vec<LineRange>, String> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT start_line, end_line FROM note_sections WHERE path = ?1 ORDER BY start_line",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok(LineRange { start_line: row.get(0)?, end_line: row.get(1)? })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn best_matched_section(
    sections: &[LineRange],
    matches: &[(u32, String)],
    terms: &[String],
) -> Option<LineRange> {
    let mut best: Option<((bool, usize, usize), LineRange)> = None;
    for section in sections {
        let found: Vec<Vec<String>> = matches
            .iter()
            .filter(|(line, _)| (section.start_line..=section.end_line).contains(line))
            .map(|(_, text)| matched_terms(&text.to_lowercase(), terms))
            .collect();
        if found.is_empty() {
            continue;
        }
        let has_phrase = terms.len() > 1 && found.iter().any(|f| f.len() >= terms.len());
        let distinct: HashSet<&String> = found.iter().flatten().collect();
        let score = (has_phrase, distinct.len(), found.len());
        if best.map_or(true, |(top, _)| score > top) {
            best = Some((score, *section));
        }
    }
    best.map(|(_, section)| section)
}

/// The query terms in one marked text. A run of Chinese or Japanese has no spaces, so
/// it can hold more than one term. Another word holds the term that it starts with.
fn matched_terms(marked: &str, terms: &[String]) -> Vec<String> {
    fts_terms(marked)
        .into_iter()
        .flat_map(|word| {
            let in_run = |term: &&String| term.chars().any(is_cjk) && word.contains(term.as_str());
            let mut held: Vec<String> = terms.iter().filter(in_run).cloned().collect();
            held.extend(terms.iter().find(|term| {
                !term.chars().any(is_cjk) && word.starts_with(term.as_str())
            }).cloned());
            if held.is_empty() { vec![word] } else { held }
        })
        .collect()
}

fn like_contains_pattern(query: &str) -> String {
    let escaped = query
        .trim()
        .to_lowercase()
        .replace('\\', r"\\")
        .replace('%', r"\%")
        .replace('_', r"\_");
    format!("%{escaped}%")
}

/// Where the optional columns sit in a given query. Every caller selects path,
/// title, mtime_ms and size_bytes first; these two move, so they are named
/// rather than positional at the call site.
#[derive(Clone, Copy)]
struct MetaCols {
    file_type: Option<usize>,
    blurb: Option<usize>,
}

fn note_meta_from_row_cols(
    row: &rusqlite::Row,
    cols: MetaCols,
) -> rusqlite::Result<IndexNoteMeta> {
    let path: String = row.get(0)?;
    let title: String = row.get(1)?;
    let name = file_stem_string(Path::new(&path));
    let file_type: Option<String> = cols.file_type.and_then(|col| row.get(col).ok());
    let blurb: String = cols
        .blurb
        .and_then(|col| row.get::<_, Option<String>>(col).ok().flatten())
        .unwrap_or_default();
    Ok(IndexNoteMeta {
        id: path.clone(),
        path,
        title,
        name,
        mtime_ms: row.get(2)?,
        ctime_ms: 0,
        size_bytes: row.get(3)?,
        blurb,
        file_type,
        source: None,
    })
}

fn note_meta_with_stats_from_row(
    row: &rusqlite::Row,
) -> rusqlite::Result<(IndexNoteMeta, crate::features::search::model::NoteStats)> {
    let path: String = row.get(0)?;
    let title: String = row.get(1)?;
    let name = file_stem_string(Path::new(&path));
    let meta = IndexNoteMeta {
        id: path.clone(),
        path,
        title,
        name,
        mtime_ms: row.get(2)?,
        ctime_ms: row.get::<_, i64>(3).unwrap_or(0),
        size_bytes: row.get(4)?,
        blurb: row
            .get::<_, Option<String>>(16)
            .ok()
            .flatten()
            .unwrap_or_default(),
        file_type: row.get(11).ok(),
        source: None,
    };
    let stats = crate::features::search::model::NoteStats {
        word_count: row.get(5).unwrap_or(0),
        char_count: row.get(6).unwrap_or(0),
        heading_count: row.get(7).unwrap_or(0),
        outlink_count: row.get(8).unwrap_or(0),
        reading_time_secs: row.get(9).unwrap_or(0),
        task_count: row.get(12).unwrap_or(0),
        tasks_done: row.get(13).unwrap_or(0),
        tasks_todo: row.get(14).unwrap_or(0),
        next_due_date: row.get(15).ok().flatten(),
        last_indexed_at: row.get(10).unwrap_or(0),
    };
    Ok((meta, stats))
}

/// `include_linked` carries the user's "Include Sources in Search" setting.
/// Excluding is a SQL predicate rather than a post-filter so a `limit` of 20
/// still returns 20 vault notes when linked sources would have taken the slots.
pub fn search(
    conn: &Connection,
    query: &str,
    scope: SearchScope,
    limit: usize,
    date_range: Option<(i64, i64)>,
    include_linked: bool,
    path_scope: Option<&ScopeFilter>,
) -> Result<Vec<SearchHit>, String> {
    search_by_rule(
        conn,
        query,
        scope,
        KeywordRule::EveryWord,
        limit,
        date_range,
        include_linked,
        path_scope,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn search_by_rule(
    conn: &Connection,
    query: &str,
    scope: SearchScope,
    rule: KeywordRule,
    limit: usize,
    date_range: Option<(i64, i64)>,
    include_linked: bool,
    path_scope: Option<&ScopeFilter>,
) -> Result<Vec<SearchHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let match_expr = rule.fts_match(trimmed, scope);
    if match_expr.is_empty() {
        return Ok(Vec::new());
    }

    fn map_search_row(row: &rusqlite::Row) -> rusqlite::Result<SearchHit> {
        let snippet: Option<String> = row.get(4)?;
        let offsets_json: Option<String> = row.get(7)?;
        let body: Option<String> = row.get(8)?;
        let source: Option<String> = row.get(9)?;
        let marked_snippet: Option<String> = row.get(11)?;
        let snippet_page = resolve_snippet_page_from_json(
            snippet.as_deref(),
            body.as_deref(),
            offsets_json.as_deref(),
        );
        let mut note = note_meta_from_row_cols(
            row,
            MetaCols {
                file_type: Some(6),
                blurb: Some(10),
            },
        )?;
        note.source = source;
        let line = marked_snippet
            .filter(|_| note.path.ends_with(".md"))
            .zip(body.as_deref())
            .and_then(|(marked, body)| line_of_first_match(&marked, body));
        Ok(SearchHit {
            note,
            score: row.get(5)?,
            snippet,
            snippet_page,
            line,
        })
    }

    let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(match_expr)];
    let mut clauses = String::new();

    if let Some((start_ms, end_ms)) = date_range {
        params.push(Box::new(start_ms));
        params.push(Box::new(end_ms));
        clauses.push_str(&format!(
            " AND n.mtime_ms >= ?{} AND n.mtime_ms < ?{}",
            params.len() - 1,
            params.len()
        ));
    }
    if !include_linked {
        clauses.push_str(" AND n.path NOT LIKE '@linked/%'");
    }
    if let Some(sf) = path_scope.filter(|s| s.is_active()) {
        let predicate = scope_predicate("n.path", sf, &mut params)?;
        clauses.push_str(&format!(" AND {predicate}"));
    }

    params.push(Box::new(limit as i64));
    let limit_idx = params.len();

    let sql = format!(
        "SELECT n.path, n.title, n.mtime_ms, n.size_bytes,
                snippet(notes_fts, 3, '<b>', '</b>', '...', 30) as snippet,
                bm25(notes_fts, 10.0, 12.0, 5.0, 1.0) as rank,
                n.file_type,
                n.page_offsets,
                notes_fts.body,
                n.source,
                n.content_snippet,
                snippet(notes_fts, 3, char(1), char(2), '', 30)
         FROM notes_fts
         JOIN notes n ON n.path = notes_fts.path
         WHERE notes_fts MATCH ?1{clauses}
         ORDER BY rank
         LIMIT ?{limit_idx}"
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), map_search_row)
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Builds `col IN (paths) OR instr(col, prefix) = 1 OR ...` for a [`ScopeFilter`],
/// appending its params to the caller's list so it can share one placeholder
/// sequence with whatever other clauses the caller has already added.
fn scope_predicate(
    col: &str,
    sf: &ScopeFilter,
    params: &mut Vec<Box<dyn rusqlite::ToSql>>,
) -> Result<String, String> {
    let mut parts = Vec::new();
    if !sf.paths.is_empty() {
        let json = serde_json::to_string(&sf.paths).map_err(|e| e.to_string())?;
        params.push(Box::new(json));
        parts.push(format!(
            "{col} IN (SELECT value FROM json_each(?{}))",
            params.len()
        ));
    }
    for prefix in &sf.prefixes {
        params.push(Box::new(prefix.clone()));
        parts.push(format!("instr({col}, ?{}) = 1", params.len()));
    }
    Ok(format!("({})", parts.join(" OR ")))
}

pub fn paths_in_mtime_range(
    conn: &Connection,
    start_ms: i64,
    end_ms: i64,
) -> Result<std::collections::HashSet<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM notes WHERE mtime_ms >= ?1 AND mtime_ms < ?2")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![start_ms, end_ms], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<std::collections::HashSet<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn paths_matching_scope(
    conn: &Connection,
    sf: &ScopeFilter,
) -> Result<std::collections::HashSet<String>, String> {
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    let predicate = scope_predicate("path", sf, &mut params)?;
    let sql = format!("SELECT path FROM notes WHERE {predicate}");
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<std::collections::HashSet<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn suggest(conn: &Connection, query: &str, limit: usize) -> Result<Vec<SuggestionHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let escaped = escape_fts_query(trimmed);
    if escaped.is_empty() {
        return Ok(Vec::new());
    }
    // Wrap the term group in parentheses so the column filter applies to every
    // term. Without the parens, `{title name path} : "a"* "b"*` binds the column
    // restriction to "a"* only and lets "b"* match unrestricted columns (body),
    // so a multi-word query would surface notes whose body — not title/path —
    // contains the trailing terms.
    let match_expr = format!("{{title name path}} : ({escaped})");

    let sql = "SELECT n.path, n.title, n.mtime_ms, n.size_bytes,
                      bm25(notes_fts, 15.0, 20.0, 5.0, 0.0) as rank,
                      n.file_type,
                      n.content_snippet
               FROM notes_fts
               JOIN notes n ON n.path = notes_fts.path
               WHERE notes_fts MATCH ?1
               ORDER BY rank
               LIMIT ?2";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![match_expr, limit], |row| {
            Ok(SuggestionHit {
                note: note_meta_from_row_cols(
                    row,
                    MetaCols {
                        file_type: Some(5),
                        blurb: Some(6),
                    },
                )?,
                score: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn fuzzy_suggest(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<SuggestionHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    // Pre-filter with LIKE on the first query character to avoid full table scan.
    // skim's fuzzy matching requires at least the first char to appear somewhere
    // in the target, so this is safe to filter on.
    let first_char = trimmed.chars().next().unwrap().to_lowercase().to_string();
    let like_pattern = format!("%{}%", first_char.replace('%', r"\%").replace('_', r"\_"));
    let sql = "SELECT path, title, mtime_ms, size_bytes, file_type, content_snippet FROM notes
               WHERE LOWER(title) LIKE ?1 ESCAPE '\\' OR LOWER(path) LIKE ?1 ESCAPE '\\'";
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;

    let matcher = SkimMatcherV2::default();
    let mut scored: Vec<SuggestionHit> = Vec::new();

    let rows = stmt
        .query_map(params![like_pattern], |row| {
            let path: String = row.get(0)?;
            let title: String = row.get(1)?;
            let name = file_stem_string(Path::new(&path));
            let mtime_ms: i64 = row.get(2)?;
            let size_bytes: i64 = row.get(3)?;
            let file_type: Option<String> = row.get(4).ok();
            let blurb: String = row.get::<_, Option<String>>(5).ok().flatten().unwrap_or_default();
            Ok((path, title, name, mtime_ms, size_bytes, file_type, blurb))
        })
        .map_err(|e| e.to_string())?;

    for row in rows {
        let (path, title, name, mtime_ms, size_bytes, file_type, blurb) =
            row.map_err(|e| e.to_string())?;

        let best_score = [&title, &name, &path]
            .iter()
            .filter_map(|target| matcher.fuzzy_match(target, trimmed))
            .max()
            .unwrap_or(0);

        if best_score > 0 {
            scored.push(SuggestionHit {
                note: IndexNoteMeta {
                    id: path.clone(),
                    path,
                    title,
                    name,
                    mtime_ms,
                    ctime_ms: 0,
                    size_bytes,
                    blurb,
                    file_type,
                    source: None,
                },
                score: best_score as f64,
            });
        }
    }

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(limit);
    Ok(scored)
}

pub fn suggest_planned(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<PlannedSuggestionHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let pattern = like_contains_pattern(trimmed);
    let sql = "SELECT o.target_path, COUNT(*) as ref_count
               FROM outlinks o
               LEFT JOIN notes n ON n.path = o.target_path
               WHERE n.path IS NULL
                 AND lower(o.target_path) LIKE ?1 ESCAPE '\\'
               GROUP BY o.target_path
               ORDER BY ref_count DESC, o.target_path ASC
               LIMIT ?2";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![pattern, limit], |row| {
            Ok(PlannedSuggestionHit {
                target_path: row.get(0)?,
                ref_count: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn set_outlinks(conn: &Connection, source: &str, targets: &[String]) -> Result<(), String> {
    conn.execute(
        "DELETE FROM outlinks WHERE source_path = ?1",
        params![source],
    )
    .map_err(|e| e.to_string())?;

    let mut stmt = conn
        .prepare("INSERT INTO outlinks (source_path, target_path) VALUES (?1, ?2)")
        .map_err(|e| e.to_string())?;

    for target in targets {
        stmt.execute(params![source, target])
            .map_err(|e| e.to_string())?;
    }

    update_outlink_count(conn, source)?;

    Ok(())
}

pub fn update_outlink_count(conn: &Connection, path: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE notes SET outlink_count = (SELECT COUNT(*) FROM outlinks WHERE source_path = ?1) WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_note_stats(
    conn: &Connection,
    path: &str,
) -> Result<crate::features::search::model::NoteStats, String> {
    conn.query_row(
        "SELECT word_count, char_count, heading_count, outlink_count, reading_time_secs, last_indexed_at FROM notes WHERE path = ?1",
        params![path],
        |row| Ok(crate::features::search::model::NoteStats {
            word_count: row.get(0)?,
            char_count: row.get(1)?,
            heading_count: row.get(2)?,
            outlink_count: row.get(3)?,
            reading_time_secs: row.get(4)?,
            task_count: 0,
            tasks_done: 0,
            tasks_todo: 0,
            next_due_date: None,
            last_indexed_at: row.get(5)?,
        }),
    )
    .map_err(|e| e.to_string())
}

pub fn search_headings(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<crate::features::search::model::HeadingMatch>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }

    // Load every heading once, with the ancestry `sync_sections` stored; the
    // table is bounded by total markdown headings in the vault and stays small
    // relative to the FTS index. The join keeps the row set the old
    // `note_headings`-only scan produced: `note_sections` also holds the
    // implicit level-0 preamble, which is not a heading.
    let mut stmt = conn
        .prepare(
            "SELECT h.note_path, h.level, h.text, h.line, s.heading_path \
             FROM note_headings h \
             JOIN note_sections s ON s.path = h.note_path AND s.start_line = h.line \
             ORDER BY h.note_path, h.line",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let p: String = row.get(0)?;
            let l: i32 = row.get(1)?;
            let t: String = row.get(2)?;
            let line: i64 = row.get(3)?;
            let heading_path: String = row.get(4)?;
            Ok((p, l, t, line, heading_path))
        })
        .map_err(|e| e.to_string())?;

    let q_lower = trimmed.to_lowercase();
    let matcher = SkimMatcherV2::default();

    // The score table has three values and rows already arrive ordered by
    // (note_path, line) — the exact tiebreak the ranking uses. So bucketing by
    // score preserves the final order without sorting every heading in the
    // vault, and each bucket can stop at `limit`.
    let mut exact: Vec<crate::features::search::model::HeadingMatch> = Vec::new();
    let mut substring: Vec<crate::features::search::model::HeadingMatch> = Vec::new();
    let mut fuzzy: Vec<crate::features::search::model::HeadingMatch> = Vec::new();

    // Reused across rows: these are inputs to the match decision, so they are
    // built for every heading and only escape into a result on a hit.
    let mut text_lower = String::new();
    let mut path_lower = String::new();

    for row in rows {
        if exact.len() >= limit {
            break;
        }
        let (note_path, level, text, line, heading_path) = row.map_err(|e| e.to_string())?;

        text_lower.clear();
        text_lower.extend(text.chars().flat_map(char::to_lowercase));
        path_lower.clear();
        path_lower.extend(heading_path.chars().flat_map(char::to_lowercase));

        // Apply the P4.1 score table to either the leaf text or the
        // hierarchical path — whichever ranks higher.
        let (score, bucket) = if text_lower == q_lower
            || text_lower.starts_with(&q_lower)
            || path_lower.starts_with(&q_lower)
        {
            (1.0, &mut exact)
        } else if text_lower.contains(&q_lower) || path_lower.contains(&q_lower) {
            (0.6, &mut substring)
        } else if matcher
            .fuzzy_match(&heading_path, trimmed)
            .or_else(|| matcher.fuzzy_match(&text, trimmed))
            .is_some()
        {
            (0.3, &mut fuzzy)
        } else {
            continue;
        };

        if bucket.len() < limit {
            bucket.push(crate::features::search::model::HeadingMatch {
                note_path,
                level,
                text,
                line,
                heading_path,
                score,
            });
        }
    }

    let mut out = exact;
    out.extend(substring);
    out.extend(fuzzy);
    out.truncate(limit);
    Ok(out)
}

/// One plain SQL pass over `note_sections` joined to its note. The title
/// predicate is the only one not pushed into SQL — SQLite has no REGEXP — so it
/// is matched per row here and the scan stops once `limit` rows matched.
pub fn query_sections(
    conn: &Connection,
    filter: crate::features::search::model::SectionFilter,
) -> Result<Vec<crate::features::search::model::SectionHit>, String> {
    use regex::RegexBuilder;

    if filter.limit == 0 {
        return Ok(Vec::new());
    }

    let title_matcher = match filter.title.as_deref() {
        None => None,
        Some(title) => {
            let pattern = if filter.title_is_regex {
                title.to_string()
            } else {
                regex::escape(title)
            };
            Some(
                RegexBuilder::new(&pattern)
                    .case_insensitive(true)
                    .build()
                    .map_err(|e| e.to_string())?,
            )
        }
    };

    let mut clauses: Vec<String> = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(level_min) = filter.level_min {
        params.push(Box::new(level_min));
        clauses.push(format!("s.level >= ?{}", params.len()));
    }
    if let Some(level_max) = filter.level_max {
        params.push(Box::new(level_max));
        clauses.push(format!("s.level <= ?{}", params.len()));
    }
    if let Some(min_words) = filter.min_words {
        params.push(Box::new(min_words));
        clauses.push(format!("s.word_count >= ?{}", params.len()));
    }
    if let Some(prefix) = filter.path_prefix.as_deref() {
        params.push(Box::new(like_prefix_pattern(prefix)));
        clauses.push(format!("s.path LIKE ?{} ESCAPE '\\'", params.len()));
    }
    if let Some(under) = filter.heading_path_under.as_deref() {
        params.push(Box::new(like_prefix_pattern(&format!("{under}/"))));
        let descendants = params.len();
        params.push(Box::new(under.to_string()));
        clauses.push(format!(
            "(s.heading_path LIKE ?{descendants} ESCAPE '\\' OR s.heading_path = ?{})",
            params.len()
        ));
    }
    if let Some(paths) = filter.paths.as_deref() {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let json = serde_json::to_string(paths).map_err(|e| e.to_string())?;
        params.push(Box::new(json));
        clauses.push(format!(
            "s.path IN (SELECT value FROM json_each(?{}))",
            params.len()
        ));
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let sql = format!(
        "SELECT notes.path, notes.title, notes.mtime_ms, notes.size_bytes, \
         s.heading_id, s.title, s.level, s.heading_path, s.start_line, s.end_line, s.word_count, \
         notes.file_type, notes.content_snippet \
         FROM note_sections s JOIN notes ON notes.path = s.path \
         {where_sql} ORDER BY s.path, s.start_line"
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
    let mut rows = stmt
        .query(param_refs.as_slice())
        .map_err(|e| e.to_string())?;

    let mut out: Vec<crate::features::search::model::SectionHit> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let title: String = row.get(5).map_err(|e| e.to_string())?;
        if title_matcher
            .as_ref()
            .is_some_and(|matcher| !matcher.is_match(&title))
        {
            continue;
        }

        out.push(section_hit_from_row(row).map_err(|e| e.to_string())?);
        if out.len() >= filter.limit {
            break;
        }
    }
    Ok(out)
}

fn section_hit_from_row(
    row: &rusqlite::Row,
) -> rusqlite::Result<crate::features::search::model::SectionHit> {
    Ok(crate::features::search::model::SectionHit {
        note: note_meta_from_row_cols(
            row,
            MetaCols {
                file_type: Some(11),
                blurb: Some(12),
            },
        )?,
        heading_id: row.get(4)?,
        title: row.get(5)?,
        level: row.get(6)?,
        heading_path: row.get(7)?,
        start_line: row.get(8)?,
        end_line: row.get(9)?,
        word_count: row.get(10)?,
    })
}

pub fn get_note_headings(
    conn: &Connection,
    path: &str,
) -> Result<Vec<crate::features::search::model::NoteHeading>, String> {
    let mut stmt = conn
        .prepare("SELECT level, text, line FROM note_headings WHERE note_path = ?1 ORDER BY line")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok(crate::features::search::model::NoteHeading {
                level: row.get(0)?,
                text: row.get(1)?,
                line: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// A section this long can stand on its own as the source of a link suggestion.
/// Shorter ones have a vector too, but their few words match too many notes.
pub(crate) const BLOCK_EMBED_MIN_WORDS: i64 = 20;
pub(crate) const BLOCK_EMBED_MIN_LINES: i64 = 10;

/// The one unit of a file that has no sections: a PDF, a text file, a linked source.
/// Heading IDs start with `h-`, so it cannot be one of them.
pub(crate) const FULL_TEXT_ID: &str = "full-text";

/// Slices a section's text out of `lines` the one way every embedding path must
/// agree on, so the content hash is identical across indexing and embedding.
/// Returns `None` for an out-of-range or blank section.
pub(crate) fn slice_section_text(lines: &[&str], start_line: i64, end_line: i64) -> Option<String> {
    let start = start_line as usize;
    let end = (end_line as usize + 1).min(lines.len());
    if start >= lines.len() {
        return None;
    }
    let text = lines[start..end].join("\n");
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

pub(crate) struct EmbeddableSection {
    pub heading_id: String,
    pub text: String,
    pub hash: String,
}

impl EmbeddableSection {
    fn new(heading_id: &str, text: String) -> Self {
        let hash = blake3::hash(text.as_bytes()).to_hex().to_string();
        Self { heading_id: heading_id.to_string(), text, hash }
    }
}

/// A note's embeddable sections as the encoder sees them: each section's text
/// wrapped by [`embedding_model::embed_input`], and the hash of that text. The
/// save path, the bulk pass and the staleness check all go through here, so a
/// stored hash always describes exactly the text its vector was made from.
pub(crate) fn embeddable_sections(body: &str, title: &str) -> Vec<EmbeddableSection> {
    let (_, _, sections) = extract_markdown_structure(body, "");
    let lines: Vec<&str> = body.lines().collect();
    sections
        .iter()
        .zip(section_ancestors(&sections))
        .filter_map(|(s, ancestors)| {
            let slice = slice_section_text(&lines, s.start_line, s.end_line)?;
            if !has_text_below_heading(&slice, s.level) {
                return None;
            }
            let text = embedding_model::embed_input(title, &ancestors, &slice);
            Some(EmbeddableSection::new(&s.heading_id, text))
        })
        .collect()
}

fn has_text_below_heading(slice: &str, level: i32) -> bool {
    let heading_lines = usize::from(level > 0);
    slice.lines().skip(heading_lines).any(|line| line.chars().any(char::is_alphanumeric))
}

fn full_text_section(body: &str, title: &str) -> Option<EmbeddableSection> {
    let lines: Vec<&str> = body.lines().collect();
    let slice = slice_section_text(&lines, 0, lines.len() as i64)?;
    Some(EmbeddableSection::new(FULL_TEXT_ID, embedding_model::embed_input(title, &[], &slice)))
}

pub(crate) fn embeddable_section(
    body: &str,
    title: &str,
    heading_id: &str,
) -> Option<EmbeddableSection> {
    if heading_id == FULL_TEXT_ID {
        return full_text_section(body, title);
    }
    embeddable_sections(body, title).into_iter().find(|s| s.heading_id == heading_id)
}

/// A linked file and each type but Markdown and canvas is indexed as plain text, with
/// no rows in `note_sections`. A `# ` in one is a comment or a list, not a heading.
pub(crate) fn is_plain_text(facts: &NoteEmbedFacts) -> bool {
    facts.source.as_deref() == Some("linked")
        || !matches!(facts.file_type.as_deref(), None | Some("markdown" | "canvas"))
}

fn is_plain_text_path(conn: &Connection, path: &str) -> bool {
    conn.query_row(
        "SELECT file_type, source FROM notes WHERE path = ?1",
        params![path],
        |row| {
            let (file_type, source) = (row.get(0)?, row.get(1)?);
            Ok(NoteEmbedFacts { file_type, source, ..Default::default() })
        },
    )
    .is_ok_and(|facts| is_plain_text(&facts))
}

/// Everything in the file at `path` that gets vectors.
pub(crate) fn embeddable_units(
    conn: &Connection,
    path: &str,
    body: &str,
    title: &str,
) -> Vec<EmbeddableSection> {
    if is_plain_text_path(conn, path) {
        return full_text_section(body, title).into_iter().collect();
    }
    embeddable_sections(body, title)
}

pub(crate) fn indexed_units(conn: &Connection, path: &str) -> Vec<EmbeddableSection> {
    let Some(body) = get_fts_body(conn, path) else {
        return Vec::new();
    };
    let title = get_note_title(conn, path).unwrap_or_default();
    embeddable_units(conn, path, &body, &title)
}

pub(crate) struct MissingUnits {
    pub path: String,
    pub heading_ids: Vec<String>,
    pub is_plain_text: bool,
}

/// A note of this size can take most of a minute. A pass that stops in a long section
/// starts it again, so such a note must not stand before the others.
const LONG_NOTE_BYTES: i64 = 256 * 1024;

/// Notes before files. The notes that changed last come first, and long ones last. The
/// files go from short to long by their words: a PDF of 50 MB can hold one page of text.
fn embed_order(facts: Option<&NoteEmbedFacts>) -> (bool, bool, i64) {
    match facts {
        Some(facts) if is_plain_text(facts) => (true, false, facts.word_count),
        Some(facts) => (false, facts.size_bytes > LONG_NOTE_BYTES, -facts.mtime_ms),
        None => (false, false, 0),
    }
}

/// Units with no vector, in the order in which they are embedded. The section table
/// gives the number of words and not the words, so a section with only a rule or a
/// closed heading (`## A ##`) can be in the list: [`indexed_units`] decides.
pub(crate) fn units_without_vectors(
    conn: &Connection,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    scope: EmbeddingScope,
) -> Result<Vec<MissingUnits>, String> {
    let embedded = vector_db::get_block_embedded_keys(conn);
    let is_missing =
        |path: &str, heading_id: &str| !embedded.contains(&format!("{path}\0{heading_id}"));
    let mut missing: BTreeMap<String, Vec<String>> = BTreeMap::new();

    let mut stmt = conn
        .prepare("SELECT path, heading_id, level, title, word_count FROM note_sections ORDER BY path, start_line")
        .map_err(|e| e.to_string())?;
    let sections = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for section in sections {
        let (path, heading_id, level, title, words) = section.map_err(|e| e.to_string())?;
        let heading_words =
            if level > 0 { 1 + title.split_whitespace().count() as i64 } else { 0 };
        if words > heading_words
            && is_missing(&path, &heading_id)
            && !facts.get(&path).is_some_and(is_plain_text)
        {
            missing.entry(path).or_default().push(heading_id);
        }
    }

    for (path, facts) in facts {
        if is_plain_text(facts)
            && note_embed_eligible(facts, scope)
            && is_missing(path, FULL_TEXT_ID)
        {
            missing.insert(path.clone(), vec![FULL_TEXT_ID.to_string()]);
        }
    }
    let mut missing: Vec<MissingUnits> = missing
        .into_iter()
        .map(|(path, heading_ids)| {
            let is_plain_text = facts.get(&path).is_some_and(is_plain_text);
            MissingUnits { path, heading_ids, is_plain_text }
        })
        .collect();
    missing.sort_by_key(|missing| embed_order(facts.get(&missing.path)));
    Ok(missing)
}

/// The section at `range` with the context the encoder sees, also when it is too
/// short to have a vector.
pub(crate) fn section_text_with_context(
    body: &str,
    title: &str,
    range: LineRange,
) -> Option<String> {
    let (_, _, sections) = extract_markdown_structure(body, "");
    let lines: Vec<&str> = body.lines().collect();
    let (section, ancestors) = sections
        .iter()
        .zip(section_ancestors(&sections))
        .find(|(s, _)| s.start_line == i64::from(range.start_line))?;
    let text = slice_section_text(&lines, section.start_line, section.end_line)?;
    Some(embedding_model::embed_input(title, &ancestors, &text))
}

/// Maps `heading_id -> content_hash` for a note's current embeddable sections.
/// This is the ground truth the stored block hashes are compared against.
pub(crate) fn embeddable_section_hashes(raw: &str, title: &str) -> HashMap<String, String> {
    embeddable_sections(raw, title)
        .into_iter()
        .map(|s| (s.heading_id, s.hash))
        .collect()
}

/// After re-indexing a markdown note, drops embeddings whose section content
/// changed (or whose section was removed) so the background embed pass recomputes
/// them. The bulk index path only fills in missing keys, so without this a
/// rebuild or external edit leaves vectors matching the old content.
fn invalidate_changed_embeddings(
    conn: &Connection,
    path: &str,
    raw: &str,
    title: &str,
) -> Result<bool, String> {
    let current = embeddable_section_hashes(raw, title);
    vector_db::invalidate_changed_block_embeddings(conn, path, &current)
}

pub fn get_note_title(conn: &Connection, path: &str) -> Option<String> {
    conn.query_row(
        "SELECT title FROM notes WHERE path = ?1",
        params![path],
        |row| row.get(0),
    )
    .ok()
}

pub fn get_embeddable_sections_for_note(
    conn: &Connection,
    path: &str,
    min_words: i64,
    min_lines: i64,
) -> Result<Vec<(String, String, i64, i64)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT path, heading_id, start_line, end_line FROM note_sections
             WHERE path = ?1 AND (word_count >= ?2 OR (end_line - start_line) >= ?3)
             ORDER BY start_line",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path, min_words, min_lines], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_note_links(
    conn: &Connection,
    path: &str,
) -> Result<Vec<crate::features::search::model::NoteLink>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT target_path, link_text, link_type, section_heading, target_anchor FROM note_links WHERE source_path = ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok(crate::features::search::model::NoteLink {
                target_path: row.get(0)?,
                link_text: row.get(1)?,
                link_type: row.get(2)?,
                section_heading: row.get(3)?,
                target_anchor: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_file_cache(
    conn: &Connection,
    path: &str,
) -> Result<crate::features::search::model::FileCache, String> {
    let (mtime_ms, ctime_ms, size_bytes) = conn
        .query_row(
            "SELECT mtime_ms, ctime_ms, size_bytes FROM notes WHERE path = ?1",
            params![path],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .map_err(|e| format!("Note not found: {e}"))?;

    let stats = get_note_stats(conn, path)?;
    let frontmatter = get_note_properties(conn, path)?;
    let tags = get_note_tags(conn, path)?;
    let headings = get_note_headings(conn, path)?;
    let all_links = get_note_links(conn, path)?;

    let (embeds, links): (Vec<_>, Vec<_>) =
        all_links.into_iter().partition(|l| l.link_type == "embed");

    Ok(crate::features::search::model::FileCache {
        frontmatter,
        tags,
        headings,
        links,
        embeds,
        stats,
        ctime_ms,
        mtime_ms,
        size_bytes,
    })
}

#[allow(dead_code)]
pub fn get_index_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM index_meta WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .ok()
}

fn delete_index_meta(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM index_meta WHERE key = ?1", params![key])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn set_index_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "REPLACE INTO index_meta (key, value) VALUES (?1, ?2)",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_note_count(conn: &Connection) -> Result<usize, String> {
    conn.query_row("SELECT COUNT(*) FROM notes", [], |row| row.get::<_, i64>(0))
        .map(|c| c as usize)
        .map_err(|e| e.to_string())
}

pub fn get_note_meta(conn: &Connection, path: &str) -> Result<Option<IndexNoteMeta>, String> {
    let sql = "SELECT path, title, mtime_ms, size_bytes, file_type, content_snippet
               FROM notes
               WHERE path = ?1";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    match stmt.query_row(params![path], |row| {
        note_meta_from_row_cols(
            row,
            MetaCols {
                file_type: Some(4),
                blurb: Some(5),
            },
        )
    }) {
        Ok(note) => Ok(Some(note)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn get_section(
    conn: &Connection,
    path: &str,
    heading_id: &str,
) -> Result<Option<(String, i64, i64)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT title, start_line, end_line FROM note_sections
             WHERE path = ?1 AND heading_id = ?2",
        )
        .map_err(|e| e.to_string())?;
    match stmt.query_row(params![path, heading_id], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    }) {
        Ok(section) => Ok(Some(section)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn get_outlinks(conn: &Connection, path: &str) -> Result<Vec<IndexNoteMeta>, String> {
    let sql = "SELECT n.path, n.title, n.mtime_ms, n.size_bytes, n.file_type,
                      n.content_snippet
               FROM outlinks o
               JOIN notes n ON n.path = o.target_path
               WHERE o.source_path = ?1
               ORDER BY n.path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            note_meta_from_row_cols(
                row,
                MetaCols {
                    file_type: Some(4),
                    blurb: Some(5),
                },
            )
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(path: &str, title: &str) -> IndexNoteMeta {
        IndexNoteMeta {
            id: path.to_string(),
            path: path.to_string(),
            title: title.to_string(),
            name: file_stem_string(Path::new(path)),
            mtime_ms: 100,
            ctime_ms: 50,
            size_bytes: 10,
            blurb: String::new(),
            file_type: None,
            source: None,
        }
    }

    #[test]
    fn newly_supported_extensions_are_content_searchable_after_indexing() {
        let dir = tempfile::tempdir().expect("vault");
        let conn = Connection::open_in_memory().expect("db");
        init_schema(&conn).expect("schema");
        for ext in ["zsh", "fish", "ps1", "mjs", "cjs", "markdown"] {
            let filename = format!("document.{ext}");
            let path = dir.path().join(&filename);
            std::fs::write(&path, "searchable needle").expect("write");
            let mut meta = note(&filename, "Different title");
            index_single_file_from_disk(&conn, &path, &mut meta, &mut Vec::new()).expect("index");
            assert_eq!(
                meta.file_type.as_deref(),
                Some(if ext == "markdown" { "text" } else { "code" })
            );
        }
        assert_eq!(
            search(
                &conn,
                "searchable needle",
                SearchScope::Content,
                20,
                None,
                true,
                None
            )
            .expect("content search")
            .len(),
            6
        );
    }

    #[test]
    fn dotted_and_folder_queries_split_punctuation_for_search_and_suggest() {
        let conn = Connection::open_in_memory().expect("db");
        init_schema(&conn).expect("schema");
        upsert_note(
            &conn,
            &note("2_REFS/report.pdf", "Other title"),
            "unrelated",
        )
        .expect("upsert");
        for query in ["report.pdf", "2_REFS/report", "report"] {
            assert_eq!(
                search(&conn, query, SearchScope::All, 20, None, true, None).expect("search")[0]
                    .note
                    .path,
                "2_REFS/report.pdf"
            );
            assert_eq!(
                suggest(&conn, query, 20).expect("suggest")[0].note.path,
                "2_REFS/report.pdf"
            );
        }
    }

    #[test]
    fn run_pragma_optimize_succeeds_on_populated_index() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        upsert_note(&conn, &note("notes/a.md", "A"), "hello world").expect("upsert");
        assert!(run_pragma_optimize(&conn).is_ok());
    }

    #[test]
    fn save_path_upsert_is_a_single_atomic_transaction() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        upsert_note_simple(&conn, &note("b.md", "B"), "body b").expect("target note");
        // Force the outlink_count UPDATE at the tail of the save to fail. If the
        // save path were still autocommitting per statement, the note INSERT
        // that ran earlier would survive this; as one transaction it must roll
        // back with the failing write.
        conn.execute_batch(
            "CREATE TRIGGER fail_outlink_count BEFORE UPDATE OF outlink_count ON notes
             BEGIN SELECT RAISE(ABORT, 'forced outlink_count failure'); END;",
        )
        .expect("trigger");

        let result = upsert_note_with_links(&conn, &note("notes/a.md", "A"), "hello [[b]]");

        assert!(result.is_err(), "the forced failure must surface");
        let present: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM notes WHERE path = 'notes/a.md'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(
            present, 0,
            "the note INSERT must be rolled back with the failing outlink write"
        );
    }

    fn snapshot(head: &str, clean: bool) -> GitSnapshot {
        GitSnapshot {
            head: head.to_string(),
            clean,
        }
    }

    #[test]
    fn vault_unchanged_requires_matching_head_and_a_clean_tree() {
        assert!(vault_unchanged(Some(&snapshot("abc", true)), Some("abc")));
        assert!(!vault_unchanged(Some(&snapshot("abc", true)), Some("def")));
        assert!(!vault_unchanged(Some(&snapshot("abc", false)), Some("abc")));
        assert!(!vault_unchanged(Some(&snapshot("abc", true)), None));
        assert!(!vault_unchanged(None, Some("abc")));
        assert!(!vault_unchanged(None, None));
    }

    #[test]
    fn sync_index_skips_full_walk_when_git_head_unchanged() {
        let git_ok = std::process::Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !git_ok {
            return;
        }

        let tmp = tempfile::TempDir::new().expect("temp dir");
        let root = tmp.path();
        std::fs::write(root.join("a.md"), "# hello\n\nbody text").expect("note");
        let run = |args: &[&str]| {
            assert!(
                std::process::Command::new("git")
                    .args(args)
                    .current_dir(root)
                    .output()
                    .expect("git output")
                    .status
                    .success(),
                "git {args:?} failed"
            );
        };
        run(&["init"]);
        run(&["-c", "user.email=a@b.c", "-c", "user.name=t", "add", "-A"]);
        run(&["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-m", "init"]);

        let db_tmp = tempfile::TempDir::new().expect("db temp dir");
        let conn = open_search_db_at_path(&db_tmp.path().join("test.db")).expect("db open");
        let cancel = std::sync::atomic::AtomicBool::new(false);

        let first = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("first sync");
        assert!(first.vault_stats.is_some(), "first sync performs the full walk");
        assert!(get_index_meta(&conn, "last_indexed_commit").is_some());

        let second = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("second sync");
        assert!(
            second.vault_stats.is_none(),
            "an unchanged git HEAD must skip the full vault walk"
        );
        assert_eq!(second.indexed, 0);

        // An external edit without a commit dirties the tree; HEAD is unchanged
        // but the walk must run or the edit is never indexed.
        std::fs::write(root.join("b.md"), "# added outside the app

more text").expect("note");
        let third = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("third sync");
        assert!(
            third.vault_stats.is_some(),
            "a dirty working tree must force the full vault walk"
        );
        assert_eq!(third.indexed, 1);
        assert!(
            get_index_meta(&conn, "last_indexed_commit").is_none(),
            "a sync over a dirty tree must not record a commit"
        );

        // Still dirty on the next sync: the last sync recorded a dirty tree, so
        // even an otherwise-unchanged repo walks again until it is committed.
        let fourth = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("fourth sync");
        assert!(fourth.vault_stats.is_some());

        run(&["-c", "user.email=a@b.c", "-c", "user.name=t", "add", "-A"]);
        run(&["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-m", "b"]);
        let fifth = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("fifth sync");
        assert!(fifth.vault_stats.is_some(), "a new HEAD walks once");
        let sixth = sync_index(None, "vault", &conn, root, &cancel, &|_, _| {}, &mut || {})
            .expect("sixth sync");
        assert!(sixth.vault_stats.is_none(), "clean and unchanged skips again");
    }

    fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .expect("table_info");
        let names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("rows")
            .filter_map(Result::ok)
            .collect();
        names.iter().any(|name| name == column)
    }

    #[test]
    fn init_schema_runs_its_ddl_once_per_version() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");
        let conn = open_search_db_at_path(&path).expect("open");
        assert_eq!(schema_version(&conn), SCHEMA_VERSION);

        // The guard is what makes a reopened connection cheap. Asserting the
        // pragma alone would pass with the guard removed and the ~35 ALTER
        // attempts back on every open, so the check is that the DDL block does
        // not run: a table it would recreate stays gone.
        conn.execute_batch("DROP TABLE note_code_blocks")
            .expect("drop");
        init_schema(&conn).expect("second init");

        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'note_code_blocks'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(
            remaining, 0,
            "a current schema version must not replay the DDL block"
        );
    }

    #[test]
    fn init_schema_migrates_a_database_that_predates_the_version_stamp() {
        // Every database written before this build reports 0, and so does a
        // fresh file: both must still take the full path, or an upgrade loses
        // the columns the ALTERs add and a new file comes up without them.
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE notes (
                path TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                mtime_ms INTEGER NOT NULL,
                size_bytes INTEGER NOT NULL
            );",
        )
        .expect("legacy notes table");

        init_schema(&conn).expect("migrate");

        assert_eq!(schema_version(&conn), SCHEMA_VERSION);
        assert!(
            has_column(&conn, "notes", "content_hash"),
            "the metrics columns are added on the unmigrated path"
        );
        assert!(
            has_column(&conn, "notes", "citekey"),
            "the linked-source columns come from the same ALTER loop"
        );
    }

    const LEGACY_SECTIONS_DDL: &str = "CREATE TABLE note_sections (
            path TEXT NOT NULL,
            heading_id TEXT NOT NULL,
            level INTEGER NOT NULL,
            title TEXT NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            word_count INTEGER NOT NULL,
            PRIMARY KEY (path, heading_id)
        );";

    #[test]
    fn a_text_index_rebuild_that_stops_leaves_the_old_table_for_the_next_open() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");
        let conn = open_search_db_at_path(&path).expect("open");
        conn.execute_batch(
            "DROP TABLE notes_fts;
             CREATE VIRTUAL TABLE notes_fts USING fts5(
                 title, name, path, body, tokenize='unicode61 remove_diacritics 2'
             );",
        )
        .expect("older table");
        for n in 0..200 {
            conn.execute(
                "INSERT INTO notes_fts VALUES ('t', 'n', ?1, ?2)",
                params![format!("{n}.md"), "学习 words ".repeat(500)],
            )
            .expect("row");
        }
        let pages: i64 = conn.query_row("PRAGMA page_count", [], |row| row.get(0)).expect("pages");
        conn.query_row(&format!("PRAGMA max_page_count = {}", pages + 20), [], |_| Ok(()))
            .expect("limit");

        let error = init_schema(&conn).expect_err("the disk is full");

        assert!(error.contains("full"), "{error}");
        assert!(fts_tokenizer_needs_migration(&conn));
        assert_eq!(count_table(&conn, "notes_fts"), 200);
        drop(conn);

        let reopened = open_search_db_at_path(&path).expect("the next open repairs it");
        assert!(!fts_tokenizer_needs_migration(&reopened));
        assert_eq!(count_table(&reopened, "notes_fts"), 200);
        assert_eq!(count_table(&reopened, "sqlite_master WHERE name LIKE 'notes_fts_next%'"), 0);
    }

    #[test]
    fn a_full_disk_opens_the_index_with_the_older_text_index() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let conn = open_search_db_at_path(&tmp.path().join("search.db")).expect("open");
        conn.execute_batch(
            "DROP TABLE notes_fts;
             CREATE VIRTUAL TABLE notes_fts USING fts5(
                 title, name, path, body, tokenize='unicode61 remove_diacritics 2'
             );
             PRAGMA user_version = 2;",
        )
        .expect("older table");
        for n in 0..200 {
            conn.execute(
                "INSERT INTO notes_fts VALUES ('t', 'n', ?1, ?2)",
                params![format!("{n}.md"), "older words ".repeat(500)],
            )
            .expect("row");
        }
        let pages: i64 = conn.query_row("PRAGMA page_count", [], |row| row.get(0)).expect("pages");
        conn.query_row(&format!("PRAGMA max_page_count = {}", pages + 20), [], |_| Ok(()))
            .expect("limit");

        init_schema_for_open(&conn).expect("the index opens");

        assert!(fts_tokenizer_needs_migration(&conn));
        assert_eq!(count_table(&conn, "notes_fts WHERE notes_fts MATCH 'older'"), 200);
        assert_eq!(schema_version(&conn), 2, "the next open tries again");
    }

    #[test]
    fn a_connection_without_the_tokenizer_reports_it_and_does_not_crash() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");
        drop(open_search_db_at_path(&path).expect("open"));

        let older_app = Connection::open(&path).expect("raw open");

        let error = older_app
            .query_row("SELECT COUNT(*) FROM notes_fts", [], |row| row.get::<_, i64>(0))
            .expect_err("no tokenizer");
        assert!(error.to_string().contains("no such tokenizer"), "{error}");
        assert_eq!(note_count(&older_app), 0);
    }

    fn count_table(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
            .expect("count")
    }

    fn seed_note(conn: &Connection) {
        conn.execute(
            "INSERT INTO notes (path, title, mtime_ms, size_bytes) VALUES ('a.md', 'A', 1, 1)",
            [],
        )
        .expect("seed note");
    }

    fn note_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
            .expect("count notes")
    }

    #[test]
    fn init_schema_rebuilds_sections_that_predate_heading_path() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(&format!(
            "CREATE TABLE notes (
                path TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                mtime_ms INTEGER NOT NULL,
                size_bytes INTEGER NOT NULL
            );
            CREATE TABLE outlinks (
                source_path TEXT NOT NULL,
                target_path TEXT NOT NULL,
                PRIMARY KEY (source_path, target_path)
            );
            {LEGACY_SECTIONS_DDL}
            PRAGMA user_version = 1;"
        ))
        .expect("legacy schema");
        seed_note(&conn);

        init_schema(&conn).expect("migrate");

        assert!(has_column(&conn, "note_sections", "heading_path"));
        assert_eq!(
            note_count(&conn),
            0,
            "clearing notes is what makes the next scan refill every section"
        );
        assert_eq!(schema_version(&conn), SCHEMA_VERSION);
    }

    #[test]
    fn init_schema_repairs_drift_on_a_current_version_database() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");
        let conn = open_search_db_at_path(&path).expect("open");
        assert_eq!(schema_version(&conn), SCHEMA_VERSION);
        conn.execute_batch(&format!(
            "DROP TABLE note_sections;
            {LEGACY_SECTIONS_DDL}"
        ))
        .expect("drift the sections table");
        seed_note(&conn);

        init_schema(&conn).expect("repair");

        assert!(
            has_column(&conn, "note_sections", "heading_path"),
            "the drift probes must run before the version guard"
        );
        assert_eq!(note_count(&conn), 0);
    }

    #[test]
    fn vector_schema_init_writes_once_per_database() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");

        let first = open_search_db_at_path(&path).expect("first open");
        try_init_vector_tables(&first);
        assert!(
            first.total_changes() >= 1,
            "first open creates the tables and seeds the meta row"
        );
        assert_eq!(
            vector_db::get_model_version(&first).as_deref(),
            Some(vector_db::default_model_version().as_str())
        );

        let second = open_search_db_at_path(&path).expect("second open");
        try_init_vector_tables(&second);
        assert_eq!(
            second.total_changes(),
            0,
            "second open must not write; the schema-init insert is what starved on busy_timeout"
        );
    }

    #[test]
    fn vector_schema_init_reruns_after_db_file_recreation() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");

        {
            let conn = open_search_db_at_path(&path).expect("open");
            try_init_vector_tables(&conn);
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(tmp.path().join(format!("search.db{suffix}")));
        }

        let conn = open_search_db_at_path(&path).expect("reopen");
        try_init_vector_tables(&conn);
        assert!(
            vector_db::get_model_version(&conn).is_some(),
            "a recreated db file (vault removed with delete_data and re-added) is re-initialized"
        );
    }

    #[test]
    fn vector_schema_init_survives_concurrent_write_transaction() {
        let tmp = tempfile::TempDir::new().expect("temp dir");
        let path = tmp.path().join("search.db");

        {
            let setup = open_search_db_at_path(&path).expect("open");
            try_init_vector_tables(&setup);
        }

        let writer = Connection::open(&path).expect("writer open");
        writer
            .busy_timeout(std::time::Duration::from_millis(5000))
            .expect("writer busy timeout");
        writer
            .execute_batch(
                "BEGIN IMMEDIATE; INSERT INTO index_meta (key, value) VALUES ('guard_test', 'held');",
            )
            .expect("hold write transaction");

        let started = std::time::Instant::now();
        let guarded = open_search_db_at_path(&path).expect("guarded open under write lock");
        try_init_vector_tables(&guarded);
        assert_eq!(guarded.total_changes(), 0, "guarded open performs no write");
        assert!(vector_db::get_model_version(&guarded).is_some());
        assert!(
            started.elapsed() < std::time::Duration::from_secs(4),
            "guarded open must not wait out the 5s busy timeout"
        );

        let unguarded = Connection::open(&path).expect("unguarded open");
        unguarded
            .busy_timeout(std::time::Duration::from_millis(250))
            .expect("unguarded busy timeout");
        assert!(
            vector_db::init_vector_schema(&unguarded).is_err(),
            "the unguarded init write genuinely contends with the held transaction"
        );

        writer.execute_batch("ROLLBACK").expect("rollback");
    }

    #[test]
    fn invalidate_changed_embeddings_reembeds_only_changed_sections() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        vector_db::init_vector_schema(&conn).expect("vector schema");

        let path = "n.md";
        let body = |label: &str| {
            (1..=10)
                .map(|i| format!("{label}-line-{i}"))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let raw_v1 = format!("# Alpha\n\n{}\n\n# Beta\n\n{}\n", body("a"), body("b"));

        // Seed embeddings exactly as the embed pass would have for v1.
        let v1 = embeddable_section_hashes(&raw_v1, "n");
        assert_eq!(v1.len(), 2, "two embeddable sections expected");
        for (heading, hash) in &v1 {
            vector_db::upsert_block_embeddings(&conn, path, heading, &[vec![0.1f32; 384]], hash).unwrap();
        }
        vector_db::upsert_embedding(&conn, path, &[0.1f32; 384]).unwrap();

        // Convergence: re-indexing identical content invalidates nothing.
        assert!(!invalidate_changed_embeddings(&conn, path, &raw_v1, "n").unwrap());
        assert_eq!(vector_db::get_block_embedding_count(&conn), 2);
        assert!(vector_db::get_embedding(&conn, path).is_some());

        // Only Beta's body changes: Beta's block is dropped, Alpha's kept, the
        // note vector cleared for recomposition.
        let raw_v2 = format!("# Alpha\n\n{}\n\n# Beta\n\n{}\n", body("a"), body("CHANGED"));
        assert!(invalidate_changed_embeddings(&conn, path, &raw_v2, "n").unwrap());
        let remaining = vector_db::get_block_hashes(&conn, path);
        let v2 = embeddable_section_hashes(&raw_v2, "n");
        for (heading, hash) in &v1 {
            if v2.get(heading) == Some(hash) {
                assert!(remaining.contains_key(heading), "unchanged section dropped");
            } else {
                assert!(!remaining.contains_key(heading), "changed section kept");
            }
        }
        assert!(vector_db::get_embedding(&conn, path).is_none(), "note vector not cleared");
    }

    #[test]
    fn is_attachment_target_recognizes_html() {
        assert!(is_attachment_target("chart.html"));
        assert!(is_attachment_target("legacy.HTM"));
        assert!(is_attachment_target("dashboards/quarter.html"));
        assert!(!is_attachment_target("notes/page.md"));
    }

    #[test]
    fn resolve_batch_outlinks_replaces_removed_links_with_empty_snapshot() {
        let conn = Connection::open_in_memory().expect("in-memory db should open");
        init_schema(&conn).expect("schema should initialize");

        let source = note("notes/source.md", "Source");
        let target = note("notes/target.md", "Target");
        upsert_note(&conn, &source, "body").expect("source should upsert");
        upsert_note(&conn, &target, "body").expect("target should upsert");
        set_outlinks(&conn, &source.path, &[target.path.clone()]).expect("outlinks should set");

        resolve_batch_outlinks(&conn, &[(source.path.clone(), Vec::new())])
            .expect("empty snapshot should clear old outlinks");

        let outlinks = get_outlinks(&conn, &source.path).expect("outlinks should load");
        assert!(outlinks.is_empty());
        let orphans = get_orphan_outlinks(&conn, &source.path).expect("orphans should load");
        assert!(orphans.is_empty());
    }

    #[test]
    fn get_fts_body_strips_nul_bytes() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("@linked/papers/scan.pdf", "Scan");
        upsert_note(&conn, &meta, "page one\0page two\0").expect("upsert");

        let body = get_fts_body(&conn, "@linked/papers/scan.pdf").expect("body");
        assert!(!body.contains('\0'));
        assert_eq!(body, "page onepage two");
    }

    #[test]
    fn upsert_note_computes_stats() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("test.md", "Test");
        let body = "---\ntitle: Test\n---\n# Heading One\n\nSome words here today.\n\n## Heading Two\n\nMore content.";
        upsert_note(&conn, &meta, body).expect("upsert");

        let stats = get_note_stats(&conn, "test.md").expect("stats");
        assert_eq!(stats.heading_count, 2);
        assert!(stats.word_count > 0);
        assert!(stats.char_count > 0);
        assert!(stats.reading_time_secs > 0);
        assert!(stats.last_indexed_at > 0);
    }

    #[test]
    fn upsert_note_stats_no_frontmatter() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("plain.md", "Plain");
        let body = "Just some plain text with no frontmatter and no headings.";
        upsert_note(&conn, &meta, body).expect("upsert");

        let stats = get_note_stats(&conn, "plain.md").expect("stats");
        assert_eq!(stats.heading_count, 0);
        assert_eq!(stats.word_count, 10);
    }

    #[test]
    fn set_outlinks_updates_outlink_count() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let source = note("s.md", "S");
        let t1 = note("t1.md", "T1");
        let t2 = note("t2.md", "T2");
        upsert_note(&conn, &source, "body").expect("upsert source");
        upsert_note(&conn, &t1, "body").expect("upsert t1");
        upsert_note(&conn, &t2, "body").expect("upsert t2");

        set_outlinks(&conn, "s.md", &["t1.md".to_string(), "t2.md".to_string()])
            .expect("set outlinks");

        let stats = get_note_stats(&conn, "s.md").expect("stats");
        assert_eq!(stats.outlink_count, 2);
    }

    #[test]
    fn index_meta_roundtrip() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        assert!(get_index_meta(&conn, "last_indexed_commit").is_none());

        set_index_meta(&conn, "last_indexed_commit", "abc123").expect("set");
        assert_eq!(
            get_index_meta(&conn, "last_indexed_commit"),
            Some("abc123".to_string())
        );

        set_index_meta(&conn, "last_indexed_commit", "def456").expect("overwrite");
        assert_eq!(
            get_index_meta(&conn, "last_indexed_commit"),
            Some("def456".to_string())
        );
    }

    fn open_mem_db() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        apply_connection_pragmas(&conn).expect("pragmas");
        init_schema(&conn).expect("schema");
        conn
    }

    #[test]
    fn open_mem_db_enforces_foreign_keys() {
        let conn = open_mem_db();
        let enabled: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("pragma");
        assert_eq!(enabled, 1);
    }

    fn insert_prop(conn: &Connection, path: &str, key: &str, value: &str, typ: &str) {
        conn.execute(
            "INSERT INTO note_properties (path, key, value, type) VALUES (?1, ?2, ?3, ?4)",
            params![path, key, value, typ],
        )
        .expect("insert prop");
    }

    fn insert_tag(conn: &Connection, path: &str, tag: &str, line: i64, source: &str) {
        conn.execute(
            "REPLACE INTO note_inline_tags (path, tag, line, source) VALUES (?1, ?2, ?3, ?4)",
            params![path, tag, line, source],
        )
        .expect("insert tag");
    }

    fn count_rows(conn: &Connection, table: &str, path: &str) -> usize {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE path = ?1"),
            params![path],
            |row| row.get(0),
        )
        .unwrap_or(0)
    }

    fn make_query(
        filters: Vec<crate::features::search::model::BaseFilter>,
        sort: Vec<crate::features::search::model::BaseSort>,
        limit: usize,
        offset: usize,
    ) -> crate::features::search::model::BaseQuery {
        crate::features::search::model::BaseQuery {
            filters,
            sort,
            limit,
            offset,
        }
    }

    fn filter(
        property: &str,
        operator: &str,
        value: &str,
    ) -> crate::features::search::model::BaseFilter {
        crate::features::search::model::BaseFilter {
            property: property.to_string(),
            operator: operator.to_string(),
            value: value.to_string(),
        }
    }

    fn sort(property: &str, descending: bool) -> crate::features::search::model::BaseSort {
        crate::features::search::model::BaseSort {
            property: property.to_string(),
            descending,
        }
    }

    #[test]
    fn resolve_bases_property_maps_date_aliases() {
        assert_eq!(resolve_bases_property("modified"), "mtime_ms");
        assert_eq!(resolve_bases_property("created"), "ctime_ms");
        assert_eq!(resolve_bases_property("accessed"), "mtime_ms");
        assert_eq!(resolve_bases_property("status"), "status");
    }

    #[test]
    fn resolve_bases_now_value_parses_relative_offsets() {
        let now = 1_000_000_000_000i64;
        assert_eq!(resolve_bases_now_value("now()", now), Some(now));
        assert_eq!(
            resolve_bases_now_value("now()-7d", now),
            Some(now - 7 * 86_400_000)
        );
        assert_eq!(
            resolve_bases_now_value("now()+1h", now),
            Some(now + 3_600_000)
        );
        assert_eq!(resolve_bases_now_value("draft", now), None);
        assert_eq!(resolve_bases_now_value("now()-x", now), None);
        assert_eq!(resolve_bases_now_value("now()-7y", now), None);
    }

    #[test]
    fn query_bases_modified_filter_uses_mtime_and_now() {
        let conn = open_mem_db();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let mut recent = note("q/recent.md", "Recent");
        recent.mtime_ms = now_ms - 86_400_000;
        upsert_note(&conn, &recent, "body").expect("recent");

        let mut stale = note("q/stale.md", "Stale");
        stale.mtime_ms = now_ms - 30 * 86_400_000;
        upsert_note(&conn, &stale, "body").expect("stale");

        let result = query_bases(
            &conn,
            make_query(vec![filter("modified", "gt", "now()-7d")], vec![], 100, 0),
        )
        .expect("query");

        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/recent.md");
    }

    #[test]
    fn query_bases_accessed_filter_selects_stale_notes() {
        let conn = open_mem_db();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let mut recent = note("q/recent.md", "Recent");
        recent.mtime_ms = now_ms - 86_400_000;
        upsert_note(&conn, &recent, "body").expect("recent");

        let mut stale = note("q/stale.md", "Stale");
        stale.mtime_ms = now_ms - 45 * 86_400_000;
        upsert_note(&conn, &stale, "body").expect("stale");

        let result = query_bases(
            &conn,
            make_query(vec![filter("accessed", "lt", "now()-30d")], vec![], 100, 0),
        )
        .expect("query");

        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/stale.md");
    }

    #[test]
    fn count_bases_many_batches_counts_per_query() {
        let conn = open_mem_db();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let mut recent = note("q/recent.md", "Recent");
        recent.mtime_ms = now_ms - 86_400_000;
        upsert_note(&conn, &recent, "body").expect("recent");

        let mut stale = note("q/stale.md", "Stale");
        stale.mtime_ms = now_ms - 30 * 86_400_000;
        upsert_note(&conn, &stale, "body").expect("stale");

        insert_prop(&conn, "q/recent.md", "status", "done", "string");

        let counts = count_bases_many(
            &conn,
            &[
                make_query(vec![], vec![], 100, 0),
                make_query(vec![filter("modified", "gt", "now()-7d")], vec![], 100, 0),
                make_query(vec![filter("status", "eq", "done")], vec![], 100, 0),
                make_query(vec![filter("status", "eq", "missing")], vec![], 100, 0),
            ],
        )
        .expect("count");

        assert_eq!(counts, vec![2, 1, 1, 0]);
    }

    #[test]
    fn remove_note_cleans_up_rows() {
        let conn = open_mem_db();
        let meta = note("notes/c.md", "Note C");
        upsert_note(&conn, &meta, "body").expect("upsert");
        insert_prop(&conn, "notes/c.md", "status", "done", "string");
        insert_tag(&conn, "notes/c.md", "x", 0, "frontmatter");

        remove_note(&conn, "notes/c.md").expect("remove");

        assert_eq!(count_rows(&conn, "note_properties", "notes/c.md"), 0);
        assert_eq!(count_rows(&conn, "note_inline_tags", "notes/c.md"), 0);
        let note_count: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM notes WHERE path = ?1",
                params!["notes/c.md"],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(note_count, 0);
    }

    #[test]
    fn rename_note_path_updates_properties_and_tags() {
        let conn = open_mem_db();
        let meta = note("old/note.md", "Old Note");
        upsert_note(&conn, &meta, "body").expect("upsert");
        insert_prop(&conn, "old/note.md", "status", "draft", "string");
        insert_tag(&conn, "old/note.md", "renamed", 0, "frontmatter");

        rename_note_path(&conn, "old/note.md", "new/note.md").expect("rename");

        assert_eq!(count_rows(&conn, "note_properties", "old/note.md"), 0);
        assert_eq!(count_rows(&conn, "note_inline_tags", "old/note.md"), 0);
        assert_eq!(count_rows(&conn, "note_properties", "new/note.md"), 1);
        assert_eq!(count_rows(&conn, "note_inline_tags", "new/note.md"), 1);
    }

    #[test]
    fn rename_folder_paths_batch_updates_properties_and_tags() {
        let conn = open_mem_db();
        let a = note("folder/a.md", "A");
        let b = note("folder/b.md", "B");
        upsert_note(&conn, &a, "body a").expect("upsert a");
        upsert_note(&conn, &b, "body b").expect("upsert b");
        insert_prop(&conn, "folder/a.md", "status", "a", "string");
        insert_tag(&conn, "folder/a.md", "ta", 0, "frontmatter");
        insert_prop(&conn, "folder/b.md", "status", "b", "string");
        insert_tag(&conn, "folder/b.md", "tb", 0, "frontmatter");

        rename_folder_paths(&conn, "folder", "archive").expect("rename");

        assert_eq!(count_rows(&conn, "note_properties", "folder/a.md"), 0);
        assert_eq!(count_rows(&conn, "note_inline_tags", "folder/a.md"), 0);
        assert_eq!(count_rows(&conn, "note_properties", "archive/a.md"), 1);
        assert_eq!(count_rows(&conn, "note_inline_tags", "archive/a.md"), 1);
        assert_eq!(count_rows(&conn, "note_properties", "archive/b.md"), 1);
        assert_eq!(count_rows(&conn, "note_inline_tags", "archive/b.md"), 1);
    }

    #[test]
    fn list_all_properties_aggregates_by_key_and_type() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("p/a.md", "A"), "body a").expect("upsert a");
        upsert_note(&conn, &note("p/b.md", "B"), "body b").expect("upsert b");
        insert_prop(&conn, "p/a.md", "status", "active", "string");
        insert_prop(&conn, "p/a.md", "priority", "1", "number");
        insert_prop(&conn, "p/b.md", "status", "done", "string");

        let props = list_all_properties(&conn).expect("list");
        let status = props
            .iter()
            .find(|p| p.name == "status")
            .expect("status key");
        assert_eq!(status.property_type, "string");
        assert_eq!(status.count, 2);

        let priority = props
            .iter()
            .find(|p| p.name == "priority")
            .expect("priority key");
        assert_eq!(priority.property_type, "number");
        assert_eq!(priority.count, 1);
    }

    #[test]
    fn list_all_properties_returns_unique_values_when_low_cardinality() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("uv/a.md", "A"), "body").expect("upsert");
        upsert_note(&conn, &note("uv/b.md", "B"), "body").expect("upsert");
        upsert_note(&conn, &note("uv/c.md", "C"), "body").expect("upsert");
        insert_prop(&conn, "uv/a.md", "status", "active", "string");
        insert_prop(&conn, "uv/b.md", "status", "done", "string");
        insert_prop(&conn, "uv/c.md", "status", "active", "string");
        insert_prop(&conn, "uv/a.md", "priority", "1", "number");

        let props = list_all_properties(&conn).expect("list");
        let status = props.iter().find(|p| p.name == "status").unwrap();
        let uv = status
            .unique_values
            .as_ref()
            .expect("should have unique_values");
        assert_eq!(uv.len(), 2);
        assert!(uv.contains(&"active".to_string()));
        assert!(uv.contains(&"done".to_string()));

        let priority = props.iter().find(|p| p.name == "priority").unwrap();
        let uv = priority
            .unique_values
            .as_ref()
            .expect("should have unique_values");
        assert_eq!(uv, &vec!["1".to_string()]);
    }

    #[test]
    fn list_all_properties_skips_unique_values_when_high_cardinality() {
        let conn = open_mem_db();
        for i in 0..101 {
            let path = format!("hc/{}.md", i);
            upsert_note(&conn, &note(&path, &format!("N{}", i)), "body").expect("upsert");
            insert_prop(&conn, &path, "id", &format!("id-{}", i), "string");
        }

        let props = list_all_properties(&conn).expect("list");
        let id_prop = props.iter().find(|p| p.name == "id").unwrap();
        assert!(id_prop.unique_values.is_none());
    }

    #[test]
    fn list_all_properties_unique_values_sorted_and_capped_at_20() {
        let conn = open_mem_db();
        for i in 0..25 {
            let path = format!("cap/{}.md", i);
            upsert_note(&conn, &note(&path, &format!("N{}", i)), "body").expect("upsert");
            insert_prop(&conn, &path, "color", &format!("color-{:02}", i), "string");
        }

        let props = list_all_properties(&conn).expect("list");
        let color = props.iter().find(|p| p.name == "color").unwrap();
        let uv = color
            .unique_values
            .as_ref()
            .expect("should have unique_values");
        assert_eq!(uv.len(), 20);
        assert_eq!(uv[0], "color-00");
        assert_eq!(uv[19], "color-19");
    }

    #[test]
    fn query_bases_no_filters_returns_all_notes() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");

        let result = query_bases(&conn, make_query(vec![], vec![], 100, 0)).expect("query");
        assert_eq!(result.total, 3);
        assert_eq!(result.rows.len(), 3);
    }

    #[test]
    fn query_bases_filter_by_tag() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_tag(&conn, "q/a.md", "rust", 0, "frontmatter");
        insert_tag(&conn, "q/b.md", "python", 0, "frontmatter");

        let result = query_bases(
            &conn,
            make_query(vec![filter("tag", "eq", "rust")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_filter_by_property_equality() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_prop(&conn, "q/a.md", "status", "draft", "string");
        insert_prop(&conn, "q/b.md", "status", "done", "string");

        let result = query_bases(
            &conn,
            make_query(vec![filter("status", "eq", "draft")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_filter_by_property_contains() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_prop(&conn, "q/a.md", "title_prop", "hello world", "string");
        insert_prop(&conn, "q/b.md", "title_prop", "goodbye", "string");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("title_prop", "contains", "hello")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_filter_property_numeric_gt() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_prop(&conn, "q/a.md", "score", "10", "number");
        insert_prop(&conn, "q/b.md", "score", "5", "number");

        let result = query_bases(
            &conn,
            make_query(vec![filter("score", "gt", "7")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_filter_property_numeric_lte() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_prop(&conn, "q/a.md", "score", "3", "number");
        insert_prop(&conn, "q/b.md", "score", "7", "number");
        insert_prop(&conn, "q/c.md", "score", "10", "number");

        let result = query_bases(
            &conn,
            make_query(vec![filter("score", "lte", "7")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 2);
    }

    #[test]
    fn query_bases_filter_by_neq() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_prop(&conn, "q/a.md", "status", "draft", "string");
        insert_prop(&conn, "q/b.md", "status", "done", "string");

        let result = query_bases(
            &conn,
            make_query(vec![filter("status", "neq", "draft")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/b.md");
    }

    #[test]
    fn query_bases_filter_by_not_contains_property() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C no-prop"), "body").expect("c");
        insert_prop(&conn, "q/a.md", "desc", "hello world", "string");
        insert_prop(&conn, "q/b.md", "desc", "goodbye", "string");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("desc", "not_contains", "hello")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 2);
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert!(!paths.contains(&"q/a.md"));
    }

    #[test]
    fn query_bases_filter_by_not_contains_direct_col() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/alpha.md", "Alpha Note"), "body").expect("a");
        upsert_note(&conn, &note("q/beta.md", "Beta Note"), "body").expect("b");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("title", "not_contains", "Alpha")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/beta.md");
    }

    #[test]
    fn query_bases_filter_tag_neq() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_tag(&conn, "q/a.md", "rust", 0, "frontmatter");
        insert_tag(&conn, "q/b.md", "python", 0, "frontmatter");

        let result = query_bases(
            &conn,
            make_query(vec![filter("tag", "neq", "rust")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 2);
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert!(!paths.contains(&"q/a.md"));
    }

    #[test]
    fn query_bases_filter_tag_contains() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        insert_tag(&conn, "q/a.md", "programming/rust", 0, "frontmatter");
        insert_tag(&conn, "q/b.md", "cooking", 0, "frontmatter");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("tag", "contains", "programming")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_filter_tag_not_contains() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_tag(&conn, "q/a.md", "programming/rust", 0, "frontmatter");
        insert_tag(&conn, "q/b.md", "cooking", 0, "frontmatter");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("tag", "not_contains", "programming")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 2);
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert!(!paths.contains(&"q/a.md"));
    }

    #[test]
    fn query_bases_sort_by_property_asc() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_prop(&conn, "q/b.md", "rank", "2", "number");
        insert_prop(&conn, "q/a.md", "rank", "1", "number");
        insert_prop(&conn, "q/c.md", "rank", "3", "number");

        let result = query_bases(&conn, make_query(vec![], vec![sort("rank", false)], 100, 0))
            .expect("query");
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert_eq!(paths, vec!["q/a.md", "q/b.md", "q/c.md"]);
    }

    #[test]
    fn query_bases_sort_by_property_desc() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_prop(&conn, "q/a.md", "rank", "1", "number");
        insert_prop(&conn, "q/b.md", "rank", "2", "number");
        insert_prop(&conn, "q/c.md", "rank", "3", "number");

        let result = query_bases(&conn, make_query(vec![], vec![sort("rank", true)], 100, 0))
            .expect("query");
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert_eq!(paths, vec!["q/c.md", "q/b.md", "q/a.md"]);
    }

    #[test]
    fn query_bases_sort_by_property_asc_puts_notes_without_property_last() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_prop(&conn, "q/b.md", "rank", "2", "number");
        insert_prop(&conn, "q/c.md", "rank", "1", "number");

        let result = query_bases(&conn, make_query(vec![], vec![sort("rank", false)], 100, 0))
            .expect("query");
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert_eq!(paths, vec!["q/c.md", "q/b.md", "q/a.md"]);
    }

    #[test]
    fn query_bases_sort_by_title_asc() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/z.md", "Zebra"), "body").expect("z");
        upsert_note(&conn, &note("q/a.md", "Apple"), "body").expect("a");

        let result = query_bases(
            &conn,
            make_query(vec![], vec![sort("title", false)], 100, 0),
        )
        .expect("query");
        assert_eq!(result.rows[0].note.title, "Apple");
        assert_eq!(result.rows[1].note.title, "Zebra");
    }

    #[test]
    fn query_bases_pagination_limit_and_offset() {
        let conn = open_mem_db();
        for i in 0..5u32 {
            upsert_note(
                &conn,
                &note(&format!("q/{i}.md"), &format!("Note {i}")),
                "body",
            )
            .expect("upsert");
        }

        let page1 = query_bases(&conn, make_query(vec![], vec![], 2, 0)).expect("page1");
        let page2 = query_bases(&conn, make_query(vec![], vec![], 2, 2)).expect("page2");
        let page3 = query_bases(&conn, make_query(vec![], vec![], 2, 4)).expect("page3");

        assert_eq!(page1.rows.len(), 2);
        assert_eq!(page2.rows.len(), 2);
        assert_eq!(page3.rows.len(), 1);
        assert_eq!(page1.total, 5);
        assert_eq!(page2.total, 5);
    }

    #[test]
    fn query_bases_multiple_filters_anded() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("q/b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("q/c.md", "C"), "body").expect("c");
        insert_prop(&conn, "q/a.md", "status", "active", "string");
        insert_tag(&conn, "q/a.md", "x", 0, "frontmatter");
        insert_prop(&conn, "q/b.md", "status", "active", "string");
        insert_tag(&conn, "q/b.md", "y", 0, "frontmatter");
        insert_prop(&conn, "q/c.md", "status", "done", "string");
        insert_tag(&conn, "q/c.md", "x", 0, "frontmatter");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("status", "eq", "active"), filter("tag", "eq", "x")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "q/a.md");
    }

    #[test]
    fn query_bases_empty_result_set() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("a");

        let result = query_bases(
            &conn,
            make_query(vec![filter("status", "eq", "nonexistent")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 0);
        assert!(result.rows.is_empty());
    }

    #[test]
    fn query_bases_returns_properties_and_tags_per_row() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("q/a.md", "A"), "body").expect("upsert");
        insert_prop(&conn, "q/a.md", "status", "active", "string");
        insert_tag(&conn, "q/a.md", "foo", 0, "frontmatter");
        insert_tag(&conn, "q/a.md", "bar", 0, "frontmatter");

        let result = query_bases(&conn, make_query(vec![], vec![], 100, 0)).expect("query");
        assert_eq!(result.rows.len(), 1);
        let row = &result.rows[0];
        assert!(row.properties.contains_key("status"));
        assert!(row.tags.contains(&"foo".to_string()));
        assert!(row.tags.contains(&"bar".to_string()));
    }

    #[test]
    fn upsert_note_has_no_properties_or_tags_by_default() {
        let conn = open_mem_db();
        let meta = note("q/plain.md", "Plain");
        upsert_note(&conn, &meta, "Just plain body text.").expect("upsert");

        assert_eq!(count_rows(&conn, "note_properties", "q/plain.md"), 0);
        assert_eq!(count_rows(&conn, "note_inline_tags", "q/plain.md"), 0);
    }

    #[test]
    fn get_note_properties_returns_all_for_path() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("props/a.md", "A"), "body").expect("upsert");
        insert_prop(&conn, "props/a.md", "status", "draft", "string");
        insert_prop(&conn, "props/a.md", "priority", "5", "number");

        let props = get_note_properties(&conn, "props/a.md").expect("props");
        assert_eq!(props.len(), 2);
        assert_eq!(props["status"].0, "draft");
        assert_eq!(props["status"].1, "string");
        assert_eq!(props["priority"].0, "5");
        assert_eq!(props["priority"].1, "number");
    }

    #[test]
    fn get_note_properties_empty_for_missing_path() {
        let conn = open_mem_db();
        let props = get_note_properties(&conn, "nonexistent.md").expect("props");
        assert!(props.is_empty());
    }

    #[test]
    fn get_note_tags_returns_sorted() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("tags/a.md", "A"), "body").expect("upsert");
        insert_tag(&conn, "tags/a.md", "zebra", 0, "frontmatter");
        insert_tag(&conn, "tags/a.md", "alpha", 0, "frontmatter");
        insert_tag(&conn, "tags/a.md", "mid", 0, "frontmatter");

        let tags = get_note_tags(&conn, "tags/a.md").expect("tags");
        assert_eq!(tags, vec!["alpha", "mid", "zebra"]);
    }

    #[test]
    fn get_note_tags_empty_for_missing_path() {
        let conn = open_mem_db();
        let tags = get_note_tags(&conn, "nonexistent.md").expect("tags");
        assert!(tags.is_empty());
    }

    #[test]
    fn remove_note_clears_side_tables() {
        let conn = open_mem_db();
        let meta = note("rm/a.md", "A");
        upsert_note(&conn, &meta, "body").expect("upsert");
        insert_tag(&conn, "rm/a.md", "x", 0, "frontmatter");
        insert_prop(&conn, "rm/a.md", "status", "draft", "string");

        remove_note(&conn, "rm/a.md").expect("remove");

        assert_eq!(count_rows(&conn, "note_inline_tags", "rm/a.md"), 0);
        assert_eq!(count_rows(&conn, "note_properties", "rm/a.md"), 0);
    }

    #[test]
    fn rebuild_property_registry_aggregates() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("reg/a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("reg/b.md", "B"), "body").expect("b");
        insert_prop(&conn, "reg/a.md", "status", "draft", "string");
        insert_prop(&conn, "reg/b.md", "status", "active", "string");
        insert_prop(&conn, "reg/b.md", "priority", "1", "number");

        rebuild_property_registry(&conn).expect("rebuild");

        let mut stmt = conn
            .prepare("SELECT key, inferred_type, note_count FROM property_registry ORDER BY key")
            .expect("prepare");
        let rows: Vec<(String, String, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("collect");

        assert_eq!(rows.len(), 2);
        let status = rows.iter().find(|(k, _, _)| k == "status").expect("status");
        assert_eq!(status.1, "string");
        assert_eq!(status.2, 2);
        let priority = rows
            .iter()
            .find(|(k, _, _)| k == "priority")
            .expect("priority");
        assert_eq!(priority.2, 1);
    }

    #[test]
    fn query_bases_filter_by_content_fts() {
        let conn = open_mem_db();
        upsert_note(
            &conn,
            &note("fts/a.md", "Alpha"),
            "The quick brown fox jumps over the lazy dog",
        )
        .expect("a");
        upsert_note(
            &conn,
            &note("fts/b.md", "Beta"),
            "Rust programming language is fast and safe",
        )
        .expect("b");
        upsert_note(
            &conn,
            &note("fts/c.md", "Gamma"),
            "The lazy cat sleeps all day",
        )
        .expect("c");

        let result = query_bases(
            &conn,
            make_query(vec![filter("content", "matches", "lazy")], vec![], 100, 0),
        )
        .expect("query");
        assert_eq!(result.total, 2);
        let paths: Vec<&str> = result.rows.iter().map(|r| r.note.path.as_str()).collect();
        assert!(paths.contains(&"fts/a.md"));
        assert!(paths.contains(&"fts/c.md"));
    }

    #[test]
    fn query_bases_content_fts_no_match() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("fts/a.md", "A"), "hello world").expect("a");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("content", "matches", "zzzznotfound")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 0);
    }

    #[test]
    fn query_bases_content_fts_combined_with_property() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("fts/a.md", "A"), "rust is great").expect("a");
        upsert_note(&conn, &note("fts/b.md", "B"), "rust is fast").expect("b");
        upsert_note(&conn, &note("fts/c.md", "C"), "python is slow").expect("c");
        insert_prop(&conn, "fts/a.md", "status", "draft", "string");
        insert_prop(&conn, "fts/b.md", "status", "done", "string");

        let result = query_bases(
            &conn,
            make_query(
                vec![
                    filter("content", "matches", "rust"),
                    filter("status", "eq", "draft"),
                ],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "fts/a.md");
    }

    #[test]
    fn query_bases_filter_content_not_contains() {
        let conn = open_mem_db();
        upsert_note(
            &conn,
            &note("fts/a.md", "Alpha"),
            "The quick brown fox jumps over the lazy dog",
        )
        .expect("a");
        upsert_note(
            &conn,
            &note("fts/b.md", "Beta"),
            "Rust programming language is fast and safe",
        )
        .expect("b");
        upsert_note(
            &conn,
            &note("fts/c.md", "Gamma"),
            "The lazy cat sleeps all day",
        )
        .expect("c");

        let result = query_bases(
            &conn,
            make_query(
                vec![filter("content", "not_contains", "lazy")],
                vec![],
                100,
                0,
            ),
        )
        .expect("query");
        assert_eq!(result.total, 1);
        assert_eq!(result.rows[0].note.path, "fts/b.md");
    }

    #[test]
    fn tag_prefix_query_matches_exact_and_descendants() {
        let conn = open_mem_db();
        upsert_note(&conn, &note("a.md", "A"), "body").expect("a");
        upsert_note(&conn, &note("b.md", "B"), "body").expect("b");
        upsert_note(&conn, &note("c.md", "C"), "body").expect("c");
        upsert_note(&conn, &note("d.md", "D"), "body").expect("d");
        insert_tag(&conn, "a.md", "status", 0, "frontmatter");
        insert_tag(&conn, "b.md", "status/active", 2, "inline");
        insert_tag(&conn, "c.md", "status/done", 2, "inline");
        insert_tag(&conn, "d.md", "other", 2, "inline");

        let tag = "status";
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT path FROM note_inline_tags WHERE (tag = ?1 OR tag LIKE ?2) ORDER BY path ASC",
            )
            .expect("prepare");
        let rows: Vec<String> = stmt
            .query_map(params![tag, format!("{tag}/%")], |r| r.get(0))
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("collect");

        assert_eq!(rows, vec!["a.md", "b.md", "c.md"]);
        assert!(!rows.contains(&"d.md".to_string()));
    }

    #[test]
    fn extract_tags_inline_simple() {
        let md = "Some text #project and #status/active here";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["project", "status/active"]);
        assert!(tags.iter().all(|t| t.source == "inline"));
    }

    #[test]
    fn extract_tags_frontmatter_array() {
        let md = "---\ntags:\n  - rust\n  - web\n---\nBody text";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["rust", "web"]);
        assert!(tags.iter().all(|t| t.source == "frontmatter"));
    }

    #[test]
    fn extract_tags_frontmatter_inline_array() {
        let md = "---\ntags: [alpha, beta]\n---\nBody";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["alpha", "beta"]);
    }

    #[test]
    fn extract_tags_frontmatter_strips_hash_prefix() {
        let md = "---\ntags:\n  - \"#read\"\n  - plain\n---\nBody text";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["read", "plain"]);
    }

    #[test]
    fn extract_tags_frontmatter_inline_array_strips_hash() {
        let md = "---\ntags: [#alpha, beta]\n---\nBody";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["alpha", "beta"]);
    }

    #[test]
    fn extract_tags_mixed_frontmatter_and_inline() {
        let md = "---\ntags:\n  - fm-tag\n---\n\nSome #inline-tag here";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["fm-tag", "inline-tag"]);
    }

    #[test]
    fn extract_tags_skips_headings() {
        let md = "# Heading\n## Subheading\nBody #real-tag";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["real-tag"]);
    }

    #[test]
    fn extract_tags_skips_code_blocks() {
        let md = "Before #visible\n```\n#hidden\n```\nAfter #also-visible";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["visible", "also-visible"]);
    }

    #[test]
    fn extract_tags_skips_pure_numbers() {
        let md = "Issue #123 but #real-tag";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["real-tag"]);
    }

    #[test]
    fn extract_tags_nested_path() {
        let md = "#project/sub/deep";
        let tags = extract_tags(md);
        assert_eq!(tags[0].tag, "project/sub/deep");
    }

    #[test]
    fn extract_tags_strips_hash_from_frontmatter_inline_array() {
        let md = "---\ntags: [\"#meeting\", \"#project\"]\n---\nBody";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["meeting", "project"]);
    }

    #[test]
    fn extract_tags_strips_hash_from_frontmatter_yaml_list() {
        let md = "---\ntags:\n  - \"#tagged\"\n  - plain\n---\nBody";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["tagged", "plain"]);
    }

    #[test]
    fn extract_tags_strips_hash_from_frontmatter_single() {
        let md = "---\ntags: \"#solo\"\n---\nBody";
        let tags = extract_tags(md);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert_eq!(names, vec!["solo"]);
    }

    #[test]
    fn sync_tags_populates_and_replaces() {
        let conn = open_search_db_at_path(Path::new(":memory:")).unwrap();
        let meta = note("t.md", "T");
        upsert_note_simple(&conn, &meta, "# Title\n#alpha #beta").unwrap();

        let all = list_all_tags(&conn).unwrap();
        let names: Vec<&str> = all.iter().map(|t| t.tag.as_str()).collect();
        assert!(names.contains(&"alpha"));
        assert!(names.contains(&"beta"));

        upsert_note_simple(&conn, &meta, "# Title\n#gamma").unwrap();
        let all = list_all_tags(&conn).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].tag, "gamma");
    }

    #[test]
    fn update_linked_metadata_partial_preserves_existing_fields() {
        use crate::features::search::model::LinkedSourceMeta;

        let conn = open_mem_db();
        let meta = note("linked/paper.md", "Paper");
        upsert_note(&conn, &meta, "body").expect("upsert");

        let full = LinkedSourceMeta {
            citekey: Some("smith2024".into()),
            authors: Some("Smith, J.".into()),
            year: Some(2024),
            doi: Some("10.1234/test".into()),
            isbn: Some("978-0-123456-78-9".into()),
            arxiv_id: Some("2401.00001".into()),
            journal: Some("Nature".into()),
            r#abstract: Some("An abstract.".into()),
            item_type: Some("article".into()),
            external_file_path: Some("/files/paper.pdf".into()),
            linked_source_id: Some("zotero-123".into()),
            vault_relative_path: Some("papers/paper.pdf".into()),
            home_relative_path: Some("~/papers/paper.pdf".into()),
        };
        update_linked_metadata(&conn, "linked/paper.md", &full).expect("full update");

        let partial = LinkedSourceMeta {
            vault_relative_path: Some("papers/moved.pdf".into()),
            ..Default::default()
        };
        update_linked_metadata(&conn, "linked/paper.md", &partial).expect("partial update");

        let row = conn
            .query_row(
                "SELECT citekey, authors, year, doi, isbn, arxiv_id, journal, abstract, \
                 item_type, external_file_path, linked_source_id, vault_relative_path, \
                 home_relative_path FROM notes WHERE path = ?1",
                params!["linked/paper.md"],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<i32>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, Option<String>>(10)?,
                        r.get::<_, Option<String>>(11)?,
                        r.get::<_, Option<String>>(12)?,
                    ))
                },
            )
            .expect("select row");

        assert_eq!(row.0.as_deref(), Some("smith2024"), "citekey preserved");
        assert_eq!(row.1.as_deref(), Some("Smith, J."), "authors preserved");
        assert_eq!(row.2, Some(2024), "year preserved");
        assert_eq!(row.3.as_deref(), Some("10.1234/test"), "doi preserved");
        assert_eq!(
            row.4.as_deref(),
            Some("978-0-123456-78-9"),
            "isbn preserved"
        );
        assert_eq!(row.5.as_deref(), Some("2401.00001"), "arxiv_id preserved");
        assert_eq!(row.6.as_deref(), Some("Nature"), "journal preserved");
        assert_eq!(row.7.as_deref(), Some("An abstract."), "abstract preserved");
        assert_eq!(row.8.as_deref(), Some("article"), "item_type preserved");
        assert_eq!(
            row.9.as_deref(),
            Some("/files/paper.pdf"),
            "external_file_path preserved"
        );
        assert_eq!(
            row.10.as_deref(),
            Some("zotero-123"),
            "linked_source_id preserved"
        );
        assert_eq!(
            row.11.as_deref(),
            Some("papers/moved.pdf"),
            "vault_relative_path updated"
        );
        assert_eq!(
            row.12.as_deref(),
            Some("~/papers/paper.pdf"),
            "home_relative_path preserved"
        );
    }

    #[test]
    fn upsert_note_populates_headings_table() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("h.md", "H");
        let body = "# First\n\nSome text.\n\n## Second\n\nMore text.\n\n### Third";
        upsert_note(&conn, &meta, body).expect("upsert");

        let rows: Vec<(i32, String, i64)> = conn
            .prepare(
                "SELECT level, text, line FROM note_headings WHERE note_path = ?1 ORDER BY line",
            )
            .unwrap()
            .query_map(params!["h.md"], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0], (1, "First".to_string(), 0));
        assert_eq!(rows[1], (2, "Second".to_string(), 4));
        assert_eq!(rows[2], (3, "Third".to_string(), 8));
    }

    #[test]
    fn get_note_headings_returns_ordered_results() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("gh.md", "GH");
        let body = "# Alpha\n\nText.\n\n## Beta\n\nMore.\n\n### Gamma";
        upsert_note(&conn, &meta, body).expect("upsert");

        let headings = get_note_headings(&conn, "gh.md").expect("query");
        assert_eq!(headings.len(), 3);
        assert_eq!(headings[0].level, 1);
        assert_eq!(headings[0].text, "Alpha");
        assert_eq!(headings[0].line, 0);
        assert_eq!(headings[1].level, 2);
        assert_eq!(headings[1].text, "Beta");
        assert_eq!(headings[2].level, 3);
        assert_eq!(headings[2].text, "Gamma");
    }

    #[test]
    fn get_note_headings_returns_empty_for_missing_note() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let headings = get_note_headings(&conn, "nonexistent.md").expect("query");
        assert!(headings.is_empty());
    }

    #[test]
    fn upsert_note_populates_note_links_table() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("links.md", "Links");
        let body = "# Section A\n\nSee [[other-note]] and [[folder/deep|Deep Note]].\n\n## Section B\n\nEmbed: ![[image.png]]";
        upsert_note(&conn, &meta, body).expect("upsert");

        let links = get_note_links(&conn, "links.md").expect("query");
        assert_eq!(links.len(), 3);

        assert_eq!(links[0].target_path, "other-note");
        assert_eq!(links[0].link_text, "other-note");
        assert_eq!(links[0].link_type, "wikilink");
        assert_eq!(links[0].section_heading.as_deref(), Some("Section A"));
        assert!(links[0].target_anchor.is_none());

        assert_eq!(links[1].target_path, "folder/deep");
        assert_eq!(links[1].link_text, "Deep Note");
        assert_eq!(links[1].link_type, "wikilink");

        assert_eq!(links[2].target_path, "image.png");
        assert_eq!(links[2].link_type, "embed");
        assert_eq!(links[2].section_heading.as_deref(), Some("Section B"));
    }

    #[test]
    fn extract_links_with_anchors() {
        let headings = vec![];
        let links = extract_links("Check [[note#heading]] here", &headings);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "note");
        assert_eq!(links[0].anchor.as_deref(), Some("heading"));
        assert_eq!(links[0].display_text, "note#heading");
    }

    #[test]
    fn extract_links_skips_code_blocks() {
        let headings = vec![];
        let md = "[[visible]]\n```\n[[hidden]]\n```\n[[also-visible]]";
        let links = extract_links(md, &headings);
        let targets: Vec<&str> = links.iter().map(|l| l.target.as_str()).collect();
        assert_eq!(targets, vec!["visible", "also-visible"]);
    }

    #[test]
    fn extract_links_skips_frontmatter() {
        let headings = vec![];
        let md = "---\naliases: [[hidden]]\n---\n[[visible]]";
        let links = extract_links(md, &headings);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "visible");
    }

    #[test]
    fn extract_links_multiple_per_line() {
        let headings = vec![];
        let md = "See [[alpha]] and [[beta]] and ![[gamma]]";
        let links = extract_links(md, &headings);
        assert_eq!(links.len(), 3);
        assert_eq!(links[0].target, "alpha");
        assert_eq!(links[1].target, "beta");
        assert_eq!(links[2].target, "gamma");
        assert_eq!(links[2].link_type, "embed");
    }

    #[test]
    fn upsert_note_simple_returns_wikilink_targets() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("src.md", "Src");
        let body = "Link to [[target-a]] and ![[embed.png]] and [[target-b]]";
        let targets = upsert_note_simple(&conn, &meta, body).expect("upsert");
        assert_eq!(targets, ["target-a", "target-b"].map(|t| LinkTarget::Wiki(t.into())));
    }

    #[test]
    fn get_note_links_returns_empty_for_missing_note() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let links = get_note_links(&conn, "nonexistent.md").expect("query");
        assert!(links.is_empty());
    }

    #[test]
    fn upsert_note_populates_sections_table() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("s.md", "S");
        let body = "# Intro\n\nHello world.\n\n## Details\n\nOne two three four five.";
        upsert_note(&conn, &meta, body).expect("upsert");

        let rows: Vec<(String, i32, String, i64, i64, i64)> = conn
            .prepare("SELECT heading_id, level, title, start_line, end_line, word_count FROM note_sections WHERE path = ?1 ORDER BY start_line")
            .unwrap()
            .query_map(params!["s.md"], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "h-1-intro-0");
        assert_eq!(rows[0].1, 1);
        assert_eq!(rows[0].3, 0); // start_line
        assert_eq!(rows[0].4, 3); // end_line (before next heading)
        assert_eq!(rows[1].0, "h-2-details-0");
        assert_eq!(rows[1].1, 2);
        assert_eq!(rows[1].3, 4); // start_line
    }

    fn plugin_section_fixture() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let alpha = "# Project A\n\nIntro line.\n\n## Draft plan\n\nDraft body.\n\n### Nested detail\n\nNested body.\n\n## Other plan\n\nOther body.\n";
        upsert_note(&conn, &note("notes/alpha.md", "Alpha"), alpha).expect("upsert alpha");
        upsert_note(&conn, &note("notes/beta.md", "Beta"), "## Draft plan\n\nBody.\n")
            .expect("upsert beta");
        conn
    }

    // The plugin's own filter JSON, pasted exactly as `build_section_filter`
    // emits it, must deserialize and pick the rows the panel expects.
    #[test]
    fn test_plugin_section_query_json_matches_the_panel_filter() {
        let conn = plugin_section_fixture();

        let filter: crate::features::search::model::SectionFilter = serde_json::from_str(
            r#"{"limit":200,"title":"draft","level_min":2,"level_max":2,"heading_path_under":"Project A"}"#,
        )
        .expect("the panel's section filter should deserialize");

        let hits = query_sections(&conn, filter).expect("query should run");
        assert_eq!(hits.len(), 1, "only the level-2 draft under Project A");
        assert_eq!(hits[0].note.path, "notes/alpha.md");
        assert_eq!(hits[0].title, "Draft plan");
        assert_eq!(hits[0].level, 2);
        assert_eq!(hits[0].heading_path, "Project A/Draft plan");
        // 0-based markdown line of the `## Draft plan` heading: the coordinate
        // the panel hands to `note.open`'s `line`.
        assert_eq!(hits[0].start_line, 4);
    }

    #[test]
    fn test_plugin_section_under_query_json_returns_the_nested_set() {
        let conn = plugin_section_fixture();

        let filter: crate::features::search::model::SectionFilter = serde_json::from_str(
            r#"{"limit":200,"heading_path_under":"Project A"}"#,
        )
        .expect("the panel's under filter should deserialize");

        let hits = query_sections(&conn, filter).expect("query should run");
        let outline: Vec<(&str, i32, i64)> = hits
            .iter()
            .map(|hit| (hit.title.as_str(), hit.level, hit.start_line))
            .collect();
        assert_eq!(
            outline,
            vec![
                ("Project A", 1, 0),
                ("Draft plan", 2, 4),
                ("Nested detail", 3, 8),
                ("Other plan", 2, 12),
            ],
            "the heading itself and everything nested under it"
        );
        assert!(
            hits.iter().all(|hit| hit.note.path == "notes/alpha.md"),
            "beta's identically named section is not under Project A"
        );
    }

    #[test]
    fn test_plugin_section_level_query_json_returns_only_that_level() {
        let conn = plugin_section_fixture();

        let filter: crate::features::search::model::SectionFilter = serde_json::from_str(
            r#"{"limit":200,"level_min":2,"level_max":2}"#,
        )
        .expect("the panel's level filter should deserialize");

        let hits = query_sections(&conn, filter).expect("query should run");
        assert_eq!(hits.len(), 3, "both notes' level-2 sections");
        assert!(hits.iter().all(|hit| hit.level == 2));
        assert_eq!(
            hits.iter().map(|hit| hit.note.path.as_str()).collect::<Vec<_>>(),
            vec!["notes/alpha.md", "notes/alpha.md", "notes/beta.md"],
        );
    }

    #[test]
    fn upsert_note_populates_code_blocks_table() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("c.md", "C");
        let body = "# Code\n\n```rust\nfn main() {}\n```\n\nText.\n\n```\nplain\nblock\n```";
        upsert_note(&conn, &meta, body).expect("upsert");

        let rows: Vec<(i64, Option<String>, i64)> = conn
            .prepare(
                "SELECT line, language, length FROM note_code_blocks WHERE path = ?1 ORDER BY line",
            )
            .unwrap()
            .query_map(params!["c.md"], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], (2, Some("rust".to_string()), 1));
        assert_eq!(rows[1], (8, None, 2));
    }

    #[test]
    fn upsert_note_headings_inside_code_blocks_ignored() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("cb.md", "CB");
        let body = "# Real\n\n```\n# Fake heading\n## Also fake\n```\n\n## Also Real";
        upsert_note(&conn, &meta, body).expect("upsert");

        let stats = get_note_stats(&conn, "cb.md").expect("stats");
        assert_eq!(stats.heading_count, 2);

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM note_headings WHERE note_path = ?1",
                params!["cb.md"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn get_file_cache_assembles_all_tables() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("cache.md", "Cache Test");
        let body = "---\ntitle: Cache Test\ntags: [rust, test]\n---\n# Heading\n\nSome content with [[target]] and ![[embed.png]].\n\n## Sub heading";
        upsert_note(&conn, &meta, body).expect("upsert");

        let props = extract_frontmatter_properties(body);
        save_properties(&conn, "cache.md", &props).expect("properties");

        let cache = get_file_cache(&conn, "cache.md").expect("file cache");

        assert_eq!(cache.mtime_ms, 100);
        assert_eq!(cache.ctime_ms, 50);
        assert_eq!(cache.size_bytes, 10);
        assert!(cache.stats.word_count > 0);
        assert_eq!(cache.headings.len(), 2);
        assert_eq!(cache.headings[0].text, "Heading");
        assert_eq!(cache.headings[1].text, "Sub heading");
        assert!(cache.frontmatter.contains_key("title"));
        assert_eq!(cache.frontmatter["title"].0, "Cache Test");
    }

    #[test]
    fn get_file_cache_separates_links_and_embeds() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("linky.md", "Linky");
        let body = "Hello [[note-a]] and ![[embed.png]] plus [[note-b]].";
        upsert_note(&conn, &meta, body).expect("upsert");

        let cache = get_file_cache(&conn, "linky.md").expect("file cache");

        let link_targets: Vec<&str> = cache.links.iter().map(|l| l.target_path.as_str()).collect();
        let embed_targets: Vec<&str> = cache
            .embeds
            .iter()
            .map(|l| l.target_path.as_str())
            .collect();

        assert!(link_targets.contains(&"note-a"));
        assert!(link_targets.contains(&"note-b"));
        assert!(embed_targets.contains(&"embed.png"));
        assert!(!link_targets.contains(&"embed.png"));
    }

    #[test]
    fn get_file_cache_returns_error_for_missing_note() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let result = get_file_cache(&conn, "nonexistent.md");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Note not found"));
    }

    #[test]
    fn get_embeddable_sections_for_note_filters_by_threshold() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("e.md", "Embed");
        let body = "# Short\n\nTwo words.\n\n## Long Section\n\nOne two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty-one words here.";
        upsert_note(&conn, &meta, body).expect("upsert");

        let sections = get_embeddable_sections_for_note(&conn, "e.md", 20, 10).expect("query");
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].0, "e.md");
        assert_eq!(sections[0].1, "h-2-long-section-0");
    }

    #[test]
    fn get_section_resolves_heading_to_title_and_bounds() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("s.md", "Sections");
        let body = "# Intro\n\nIntro words here.\n\n## Details\n\nThe answer lives in this section with plenty of words.";
        upsert_note(&conn, &meta, body).expect("upsert");

        let sections = get_embeddable_sections_for_note(&conn, "s.md", 0, 0).expect("sections");
        assert!(!sections.is_empty());
        for (path, heading_id, start, end) in &sections {
            let (title, s_start, s_end) = get_section(&conn, path, heading_id)
                .expect("query")
                .expect("section present");
            assert_eq!((s_start, s_end), (*start, *end));
            assert!(!title.is_empty());
        }

        assert!(get_section(&conn, "s.md", "no-such-heading")
            .expect("query")
            .is_none());
    }

    #[test]
    fn get_embeddable_sections_for_note_line_count_gate() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("lines.md", "Lines");
        let mut lines = vec!["# Code Heavy"];
        for i in 0..12 {
            lines.push(if i == 0 {
                "```"
            } else if i == 11 {
                "```"
            } else {
                "x"
            });
        }
        let body = lines.join("\n");
        upsert_note(&conn, &meta, &body).expect("upsert");

        let sections = get_embeddable_sections_for_note(&conn, "lines.md", 20, 10).expect("query");
        assert_eq!(
            sections.len(),
            1,
            "section with >10 lines should qualify via line gate"
        );
    }

    #[test]
    fn sync_plan_preserves_linked_source_paths() {
        let mut manifest = BTreeMap::new();
        manifest.insert("@linked/Papers/paper.pdf".to_string(), (200, 1000));

        let vault_root = PathBuf::from("/vault");
        let disk_files: Vec<PathBuf> = vec![];

        let plan = compute_sync_plan(&vault_root, &manifest, &disk_files);

        assert!(
            plan.removed.is_empty(),
            "@linked paths should not be removed, got: {:?}",
            plan.removed
        );
    }

    #[test]
    fn sync_plan_still_removes_regular_missing_paths() {
        let mut manifest = BTreeMap::new();
        manifest.insert("deleted.md".to_string(), (100, 30));
        manifest.insert("@linked/Papers/paper.pdf".to_string(), (200, 1000));

        let vault_root = PathBuf::from("/vault");
        let disk_files: Vec<PathBuf> = vec![];

        let plan = compute_sync_plan(&vault_root, &manifest, &disk_files);

        assert_eq!(plan.removed, vec!["deleted.md".to_string()]);
    }

    #[test]
    fn resolve_linked_note_file_path_returns_triple() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = crate::features::search::model::LinkedSourceMeta {
            external_file_path: Some("/Users/old/Zotero/paper.pdf".to_string()),
            home_relative_path: Some("~/Zotero/paper.pdf".to_string()),
            vault_relative_path: Some("linked/paper.pdf".to_string()),
            ..Default::default()
        };

        upsert_linked_content(
            &conn,
            "zotero",
            "/Users/old/Zotero",
            "/Users/old/Zotero/paper.pdf",
            "paper",
            "body text",
            &[],
            "pdf",
            100,
            &meta,
        )
        .expect("upsert");

        let result =
            resolve_linked_note_file_path(&conn, "@linked/zotero/paper.pdf").expect("query");
        let (ext, home, vault) = result.expect("should have row");
        assert_eq!(ext, Some("/Users/old/Zotero/paper.pdf".to_string()));
        assert_eq!(home, Some("~/Zotero/paper.pdf".to_string()));
        assert_eq!(vault, Some("linked/paper.pdf".to_string()));
    }

    #[test]
    fn resolve_linked_note_file_path_returns_none_for_missing() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let result =
            resolve_linked_note_file_path(&conn, "@linked/zotero/missing.pdf").expect("query");
        assert!(result.is_none());
    }

    #[test]
    fn extract_links_standard_markdown_link() {
        let md = "Some text [My Note](note.md) more text";
        let links = extract_links(md, &[]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "note.md");
        assert_eq!(links[0].display_text, "My Note");
        assert_eq!(links[0].link_type, "markdown");
    }

    #[test]
    fn extract_links_angle_bracket_url() {
        let md = "[Daily Note](<Daily Note.md>)";
        let links = extract_links(md, &[]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "Daily Note.md");
        assert_eq!(links[0].link_type, "markdown");
    }

    #[test]
    fn extract_links_skips_external_urls() {
        let md = "[Google](https://example.com) and [Mail](mailto:a@b.com)";
        let links = extract_links(md, &[]);
        assert!(links.is_empty());
    }

    #[test]
    fn extract_links_image_embed() {
        let md = "![img](image.png)";
        let links = extract_links(md, &[]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "image.png");
        assert_eq!(links[0].link_type, "embed");
    }

    #[test]
    fn extract_links_percent_encoded() {
        let md = "[Note](Daily%20Note.md)";
        let links = extract_links(md, &[]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "Daily Note.md");
    }

    #[test]
    fn extract_links_with_anchor() {
        let md = "[Section](note.md#heading)";
        let links = extract_links(md, &[]);
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].target, "note.md");
        assert_eq!(links[0].anchor, Some("heading".to_string()));
    }

    #[test]
    fn upsert_note_simple_returns_markdown_link_targets() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("notes/source.md", "Source");
        let body = "Check [Target](target.md) for details.";
        let targets = upsert_note_simple(&conn, &meta, body).expect("upsert_note_simple");

        assert_eq!(targets, [LinkTarget::Markdown("target.md".into())]);
    }

    #[test]
    fn search_headings_returns_hierarchical_paths_ranked_by_match_kind() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let a = note("notes/a.md", "A");
        let b = note("notes/b.md", "B");
        upsert_note(
            &conn,
            &a,
            "# Project DLCM\n## Outcomes\n### Pilot\nbody\n## Tasks\nbody",
        )
        .expect("upsert a");
        upsert_note(
            &conn,
            &b,
            "# Unrelated\n## DLCM mention in sub\nbody\n# DLCM Standalone\nbody",
        )
        .expect("upsert b");

        let hits = search_headings(&conn, "DLCM", 20).expect("search_headings");
        assert!(hits.len() >= 4, "expected at least 4 hits, got {:?}", hits);

        // First hits must be exact-prefix / exact matches (score 1.0).
        assert!(hits[0].score >= 0.999);

        // Hierarchical heading_path is populated for descendant matches.
        let pilot = hits
            .iter()
            .find(|h| h.text == "Pilot" && h.note_path == "notes/a.md");
        assert!(pilot.is_some(), "Pilot should be returned via hierarchy path");
        if let Some(p) = pilot {
            assert_eq!(p.heading_path, "Project DLCM/Outcomes/Pilot");
        }

        let standalone = hits
            .iter()
            .find(|h| h.text == "DLCM Standalone");
        assert!(standalone.is_some());
        let standalone = standalone.unwrap();
        assert_eq!(standalone.heading_path, "DLCM Standalone");
        assert!(standalone.score >= 0.999);
    }

    #[test]
    fn search_headings_empty_query_returns_empty() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        let hits = search_headings(&conn, "   ", 10).expect("ok");
        assert!(hits.is_empty());
    }

    #[test]
    fn search_headings_respects_limit() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");
        let n = note("n.md", "N");
        let body = (0..50)
            .map(|i| format!("# alpha {}", i))
            .collect::<Vec<_>>()
            .join("\n");
        upsert_note(&conn, &n, &body).expect("upsert");
        let hits = search_headings(&conn, "alpha", 5).expect("search");
        assert_eq!(hits.len(), 5);
    }

    #[test]
    fn upsert_note_stores_section_heading_paths() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("p.md", "Preamble title");
        upsert_note(
            &conn,
            &meta,
            "Leading prose.\n\n# Project DLCM\n## Outcomes\n### Pilot\nbody\n## Tasks\nbody",
        )
        .expect("upsert");

        let rows: Vec<(String, String)> = conn
            .prepare(
                "SELECT title, heading_path FROM note_sections WHERE path = ?1 ORDER BY start_line",
            )
            .unwrap()
            .query_map(params!["p.md"], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        // The implicit level-0 section is its own path, and each heading carries
        // its ancestry including itself.
        assert_eq!(
            rows,
            vec![
                ("Preamble title".to_string(), "Preamble title".to_string()),
                ("Project DLCM".to_string(), "Project DLCM".to_string()),
                (
                    "Outcomes".to_string(),
                    "Project DLCM/Outcomes".to_string()
                ),
                (
                    "Pilot".to_string(),
                    "Project DLCM/Outcomes/Pilot".to_string()
                ),
                ("Tasks".to_string(), "Project DLCM/Tasks".to_string()),
            ]
        );
    }

    #[test]
    fn search_headings_reads_the_stored_heading_path() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_schema(&conn).expect("schema");

        let meta = note("d.md", "D");
        upsert_note(&conn, &meta, "# Parent\n## Child\nbody").expect("upsert");

        conn.execute(
            "UPDATE note_sections SET heading_path = 'Stored/Path' WHERE path = ?1 AND title = 'Child'",
            params!["d.md"],
        )
        .expect("stored path update");

        let hits = search_headings(&conn, "Child", 10).expect("search");
        let child = hits
            .iter()
            .find(|h| h.text == "Child")
            .expect("Child should be returned");
        assert_eq!(child.heading_path, "Stored/Path");
    }
}

pub fn get_orphan_outlinks(conn: &Connection, path: &str) -> Result<Vec<OrphanLink>, String> {
    let sql = "SELECT o.target_path,
                      (SELECT COUNT(*)
                       FROM outlinks refs
                       WHERE refs.target_path = o.target_path) as ref_count
               FROM outlinks o
               LEFT JOIN notes n ON n.path = o.target_path
               WHERE o.source_path = ?1 AND n.path IS NULL
               ORDER BY o.target_path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok(OrphanLink {
                target_path: row.get(0)?,
                ref_count: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// The notes below `old_prefix` that the index also has at their new path. The
/// row of the new path was made from the moved file, so its text is the newest.
pub fn notes_indexed_at_both_paths(
    conn: &Connection,
    old_prefix: &str,
    new_prefix: &str,
) -> Result<Vec<String>, String> {
    if old_prefix == new_prefix {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT path FROM notes AS old
             WHERE path LIKE ?1 ESCAPE '\\' AND substr(path, 1, ?2) = ?3
               AND EXISTS (SELECT 1 FROM notes WHERE path = ?4 || substr(old.path, ?2 + 1))",
        )
        .map_err(|e| e.to_string())?;
    let old_len = old_prefix.chars().count() as i64;
    let paths = stmt
        .query_map(
            params![like_prefix_pattern(old_prefix), old_len, old_prefix, new_prefix],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    paths.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn is_indexed_at_both_paths(
    conn: &Connection,
    old_path: &str,
    new_path: &str,
) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) = 2 FROM notes WHERE path IN (?1, ?2)",
        params![old_path, new_path],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

pub fn rename_folder_paths(
    conn: &Connection,
    old_prefix: &str,
    new_prefix: &str,
) -> Result<usize, String> {
    // LIKE ignores ASCII case, so each query compares the prefix with `=`:
    // `notes/` must not take the rows of `NOTES/`.
    // SQLite substr() is character-based for TEXT; a byte count would strip
    // extra characters when the prefix contains multi-byte UTF-8.
    let old_len = old_prefix.chars().count() as i64;

    let count: usize = conn
        .query_row(
            "SELECT COUNT(*) FROM notes WHERE substr(path, 1, ?1) = ?2",
            params![old_len, old_prefix],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    if count == 0 {
        return Ok(0);
    }

    let replaced = notes_indexed_at_both_paths(conn, old_prefix, new_prefix)?;

    conn.execute_batch("PRAGMA defer_foreign_keys = ON; BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;

    let result = remove_notes(conn, &replaced).and_then(|()| conn.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS _fts_rename(title TEXT, name TEXT, path TEXT, body TEXT)",
    )
    .and_then(|_| conn.execute("DELETE FROM _fts_rename", []))
    .and_then(|_| conn.execute(
        "INSERT INTO _fts_rename SELECT title, name, ?1 || substr(path, ?2 + 1), body
         FROM notes_fts WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "DELETE FROM notes_fts WHERE substr(path, 1, ?1) = ?2",
        params![old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "INSERT INTO notes_fts(title, name, path, body) SELECT * FROM _fts_rename",
        [],
    ))
    .and_then(|_| conn.execute("DROP TABLE IF EXISTS _fts_rename", []))
    .and_then(|_| conn.execute(
        "UPDATE notes SET path = ?1 || substr(path, ?2 + 1) WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE outlinks SET source_path = ?1 || substr(source_path, ?2 + 1)
         WHERE substr(source_path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE OR REPLACE outlinks SET target_path = ?1 || substr(target_path, ?2 + 1)
         WHERE substr(target_path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_properties SET path = ?1 || substr(path, ?2 + 1)
         WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_inline_tags SET path = ?1 || substr(path, ?2 + 1)
         WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_sections SET path = ?1 || substr(path, ?2 + 1)
         WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_code_blocks SET path = ?1 || substr(path, ?2 + 1)
         WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_headings SET note_path = ?1 || substr(note_path, ?2 + 1)
         WHERE substr(note_path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_links SET source_path = ?1 || substr(source_path, ?2 + 1)
         WHERE substr(source_path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE note_links SET target_path = ?1 || substr(target_path, ?2 + 1)
         WHERE substr(target_path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .and_then(|_| conn.execute(
        "UPDATE tasks SET path = ?1 || substr(path, ?2 + 1),
         id = ?1 || substr(path, ?2 + 1) || ':' || line_number
         WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    ))
    .map_err(|e| e.to_string()));

    match result {
        Ok(_) => {
            commit_or_rollback(conn)?;
            if let Err(e) = vector_db::rename_embeddings_by_prefix(conn, old_prefix, new_prefix) {
                log::debug!("vector_db::rename_embeddings_by_prefix skipped: {e}");
            }
            if let Err(e) =
                vector_db::rename_block_embeddings_by_prefix(conn, old_prefix, new_prefix)
            {
                log::debug!("vector_db::rename_block_embeddings_by_prefix skipped: {e}");
            }
            Ok(count)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Renames a single note. Returns whether its title changed with the name, in
/// which case its note and block vectors are dropped rather than rekeyed: every
/// embedded text carries the title.
pub fn rename_note_path(conn: &Connection, old_path: &str, new_path: &str) -> Result<bool, String> {
    let replaced = is_indexed_at_both_paths(conn, old_path, new_path)?;

    conn.execute_batch("PRAGMA defer_foreign_keys = ON; BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;

    if replaced {
        return match remove_note(conn, old_path).and_then(|()| retarget_outlinks(conn, old_path, new_path)) {
            Ok(()) => commit_or_rollback(conn).map(|()| false),
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(e)
            }
        };
    }

    let result = conn
        .execute(
            "UPDATE notes_fts SET path = ?1 WHERE path = ?2",
            params![new_path, old_path],
        )
        .and_then(|_| {
            conn.execute(
                "UPDATE notes SET path = ?1 WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE outlinks SET source_path = ?1 WHERE source_path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_properties SET path = ?1 WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_inline_tags SET path = ?1 WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_sections SET path = ?1 WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_code_blocks SET path = ?1 WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_headings SET note_path = ?1 WHERE note_path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE note_links SET source_path = ?1 WHERE source_path = ?2",
                params![new_path, old_path],
            )
        })
        .and_then(|_| {
            conn.execute(
                "UPDATE tasks SET path = ?1, id = ?1 || ':' || line_number WHERE path = ?2",
                params![new_path, old_path],
            )
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
        .and_then(|()| retarget_outlinks(conn, old_path, new_path))
        .and_then(|()| retitle_renamed_note(conn, old_path, new_path));

    match result {
        Ok(retitled) => {
            commit_or_rollback(conn)?;
            if retitled {
                drop_note_vectors(conn, old_path);
            } else {
                rekey_note_vectors(conn, old_path, new_path);
            }
            Ok(retitled)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

fn retarget_outlinks(conn: &Connection, old_path: &str, new_path: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE OR REPLACE outlinks SET target_path = ?1 WHERE target_path = ?2",
        params![new_path, old_path],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn retitle_renamed_note(conn: &Connection, old_path: &str, new_path: &str) -> Result<bool, String> {
    let Some(current) = get_note_title(conn, new_path) else {
        return Ok(false);
    };
    let renamed = renamed_note_title(conn, old_path, new_path, &current);
    if renamed == current {
        return Ok(false);
    }
    conn.execute(
        "UPDATE notes SET title = ?1 WHERE path = ?2",
        params![renamed, new_path],
    )
    .and_then(|_| {
        conn.execute(
            "UPDATE notes_fts SET title = ?1, name = ?2 WHERE path = ?3",
            params![renamed, note_name(Path::new(new_path)), new_path],
        )
    })
    .map_err(|e| e.to_string())?;
    Ok(true)
}

/// The title the indexer would derive for the note once it lives at
/// `new_path`. HTML and EPUB titles come from file content the index does not
/// keep, so theirs only follows the name when it was the name-derived fallback.
fn renamed_note_title(conn: &Connection, old_path: &str, new_path: &str, current: &str) -> String {
    let new = Path::new(new_path);
    if new.extension().and_then(|x| x.to_str()) == Some("md") {
        return get_fts_body(conn, new_path)
            .and_then(|body| extract_title_from_markdown(&body))
            .unwrap_or_else(|| note_name(new));
    }
    match classify_file(new) {
        FileCategory::Html | FileCategory::Epub if current != note_name(Path::new(old_path)) => {
            current.to_string()
        }
        _ => note_name(new),
    }
}

fn drop_note_vectors(conn: &Connection, path: &str) {
    if let Err(e) = vector_db::remove_embedding(conn, path) {
        log::debug!("vector_db::remove_embedding skipped: {e}");
    }
    if let Err(e) = vector_db::remove_block_embeddings(conn, path) {
        log::debug!("vector_db::remove_block_embeddings skipped: {e}");
    }
}

fn rekey_note_vectors(conn: &Connection, old_path: &str, new_path: &str) {
    if let Err(e) = vector_db::rename_embedding_path(conn, old_path, new_path) {
        log::debug!("vector_db::rename_embedding_path skipped: {e}");
    }
    if let Err(e) = vector_db::rename_block_embedding_path(conn, old_path, new_path) {
        log::debug!("vector_db::rename_block_embedding_path skipped: {e}");
    }
}

pub fn rebuild_property_registry(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM property_registry", [])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO property_registry (key, inferred_type, note_count)
         SELECT key,
                COALESCE((SELECT type FROM note_properties np2 WHERE np2.key = np.key AND np2.value != ''
                 GROUP BY type ORDER BY COUNT(*) DESC LIMIT 1), 'string') AS inferred_type,
                COUNT(DISTINCT path) AS note_count
         FROM note_properties np
         GROUP BY key",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_linked_paths_batch(
    conn: &Connection,
    paths: &[String],
) -> Result<std::collections::HashMap<String, std::collections::HashSet<String>>, String> {
    let mut result: std::collections::HashMap<String, std::collections::HashSet<String>> = paths
        .iter()
        .map(|p| (p.clone(), std::collections::HashSet::new()))
        .collect();

    // The caller passes every node in the graph snapshot, uncapped, so a large
    // vault would blow past SQLITE_MAX_VARIABLE_NUMBER on a single IN list.
    for chunk in paths.chunks(SQL_IN_CHUNK) {
        let placeholders: String = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");

        // Both statements yield (key, linked): outlinks keyed by source, then
        // backlinks keyed by target.
        for sql in [
            format!(
                "SELECT source_path, target_path FROM outlinks WHERE source_path IN ({})",
                placeholders
            ),
            format!(
                "SELECT target_path, source_path FROM outlinks WHERE target_path IN ({})",
                placeholders
            ),
        ] {
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                let (key, linked) = row;
                if let Some(set) = result.get_mut(&key) {
                    set.insert(linked);
                }
            }
        }
    }

    Ok(result)
}

pub fn get_backlinks(conn: &Connection, path: &str) -> Result<Vec<IndexNoteMeta>, String> {
    let sql = "SELECT n.path, n.title, n.mtime_ms, n.size_bytes, n.file_type,
                      n.content_snippet
               FROM outlinks o
               JOIN notes n ON n.path = o.source_path
               WHERE o.target_path = ?1
               ORDER BY n.path";

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            note_meta_from_row_cols(
                row,
                MetaCols {
                    file_type: Some(4),
                    blurb: Some(5),
                },
            )
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_note_properties(
    conn: &Connection,
    path: &str,
) -> Result<BTreeMap<String, (String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT key, value, type FROM note_properties WHERE path = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_note_tags(conn: &Connection, path: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT tag FROM note_inline_tags WHERE path = ?1 ORDER BY tag")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn list_all_tags(
    conn: &Connection,
) -> Result<Vec<crate::features::search::model::TagInfo>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT tag, COUNT(*) as cnt
             FROM note_inline_tags
             GROUP BY tag
             ORDER BY cnt DESC, tag ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok(crate::features::search::model::TagInfo {
                tag: row.get(0)?,
                count: row.get(1)?,
                promoted: false,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn list_frontmatter_tags(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT tag FROM note_inline_tags WHERE source = 'frontmatter'")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_notes_for_tag(conn: &Connection, tag: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT path FROM note_inline_tags WHERE tag = ?1 ORDER BY path ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![tag], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn get_notes_for_tag_prefix(conn: &Connection, tag: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT path FROM note_inline_tags WHERE (tag = ?1 OR tag LIKE ?2 ESCAPE '\\') ORDER BY path ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![tag, like_prefix_pattern(&format!("{tag}/"))], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn list_all_properties(
    conn: &Connection,
) -> Result<Vec<crate::features::search::model::PropertyInfo>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT key, type, value = '' AS blank, COUNT(*)
             FROM note_properties
             GROUP BY key, blank, type
             ORDER BY key ASC, blank ASC, type ASC",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;

    // A key with no value has no type of its own, so it counts under a type
    // that the values of the same key have.
    let mut props: Vec<crate::features::search::model::PropertyInfo> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let read = || -> rusqlite::Result<(String, String, bool, usize)> {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        };
        let (name, property_type, blank, count) = read().map_err(|e| e.to_string())?;
        match props.last_mut().filter(|last| blank && last.name == name) {
            Some(last) => last.count += count,
            None => props.push(crate::features::search::model::PropertyInfo {
                name,
                property_type,
                count,
                unique_values: None,
            }),
        }
    }

    let mut uv_stmt = conn
        .prepare(
            "SELECT value FROM (
                 SELECT value, ROW_NUMBER() OVER (ORDER BY value) AS rn
                 FROM (SELECT DISTINCT value FROM note_properties WHERE key = ?1 AND value != '')
             ) WHERE rn <= 20",
        )
        .map_err(|e| e.to_string())?;

    let mut count_stmt = conn
        .prepare("SELECT COUNT(DISTINCT value) FROM note_properties WHERE key = ?1 AND value != ''")
        .map_err(|e| e.to_string())?;

    for prop in props.iter_mut() {
        let distinct_count: u32 = count_stmt
            .query_row(params![prop.name], |row| row.get(0))
            .map_err(|e| e.to_string())?;

        if distinct_count <= 100 {
            let values: Vec<String> = uv_stmt
                .query_map(params![prop.name], |row| row.get(0))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            prop.unique_values = Some(values);
        }
    }

    Ok(props)
}

pub fn list_types(conn: &Connection) -> Result<Vec<TypeCount>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT value AS name, COUNT(*) AS count
             FROM note_properties
             WHERE key = 'type' AND value != ''
             GROUP BY value
             ORDER BY name ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok(TypeCount {
                name: row.get(0)?,
                count: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn resolve_bases_property(prop: &str) -> &str {
    match prop {
        "modified" => "mtime_ms",
        "created" => "ctime_ms",
        "accessed" => "mtime_ms",
        other => other,
    }
}

fn resolve_bases_now_value(value: &str, now_ms: i64) -> Option<i64> {
    let v = value.trim();
    if v == "now()" {
        return Some(now_ms);
    }
    let rest = v.strip_prefix("now()")?;
    let (sign, magnitude) = match rest.as_bytes().first()? {
        b'-' => (-1i64, rest[1..].trim()),
        b'+' => (1i64, rest[1..].trim()),
        _ => return None,
    };
    let unit = magnitude.chars().last()?;
    let count: i64 = magnitude[..magnitude.len() - unit.len_utf8()]
        .trim()
        .parse()
        .ok()?;
    let unit_ms: i64 = match unit {
        's' => 1_000,
        'm' => 60_000,
        'h' => 3_600_000,
        'd' => 86_400_000,
        'w' => 604_800_000,
        _ => return None,
    };
    Some(now_ms + sign * count * unit_ms)
}

// `build_bases_where` emits `task_agg.*` predicates for the task columns, so
// every statement built from it — rows, count, and count_bases_many — has to
// carry the same join. One copy, so they cannot drift apart again.
const BASES_FROM: &str = "FROM notes \
     LEFT JOIN ( \
       SELECT path, COUNT(*) as task_count, \
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as tasks_done, \
         SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END) as tasks_todo, \
         MIN(CASE WHEN status != 'done' AND due_date IS NOT NULL THEN due_date END) as next_due_date \
       FROM tasks GROUP BY path \
     ) task_agg ON task_agg.path = notes.path";

pub fn query_bases(
    conn: &Connection,
    query: crate::features::search::model::BaseQuery,
) -> Result<crate::features::search::model::BaseQueryResults, String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let stat_columns = [
        "word_count",
        "char_count",
        "heading_count",
        "outlink_count",
        "reading_time_secs",
    ];
    let direct_columns = ["path", "title", "mtime_ms", "ctime_ms", "size_bytes", "file_type"];
    let task_agg_columns = ["task_count", "tasks_done", "tasks_todo", "next_due_date"];

    let is_direct_col = |prop: &str| direct_columns.contains(&prop) || stat_columns.contains(&prop);
    let is_task_agg_col = |prop: &str| task_agg_columns.contains(&prop);

    let (where_sql, params) = build_bases_where(&query, now_ms);

    let order_sql = if let Some(sort) = query.sort.first() {
        let sort_prop = resolve_bases_property(&sort.property);
        if is_direct_col(sort_prop) {
            format!(
                "ORDER BY notes.{} {}",
                sort_prop,
                if sort.descending { "DESC" } else { "ASC" }
            )
        } else if is_task_agg_col(sort_prop) {
            format!(
                "ORDER BY COALESCE(task_agg.{}, 0) {}",
                sort_prop,
                if sort.descending { "DESC" } else { "ASC" }
            )
        } else {
            format!(
                "ORDER BY (SELECT NULLIF(value, '') FROM note_properties WHERE path = notes.path AND key = ?{}) {} NULLS LAST",
                params.len() + 1,
                if sort.descending { "DESC" } else { "ASC" }
            )
        }
    } else {
        "ORDER BY notes.path ASC".to_string()
    };

    let params_len = params.len();
    let mut final_params = params;
    if let Some(sort) = query.sort.first() {
        let sort_prop = resolve_bases_property(&sort.property);
        if !is_direct_col(sort_prop) && !is_task_agg_col(sort_prop) {
            final_params.push(Box::new(sort_prop.to_string()));
        }
    }

    let sql = format!(
        "SELECT notes.path, title, mtime_ms, ctime_ms, size_bytes, word_count, char_count, heading_count, outlink_count, reading_time_secs, last_indexed_at, file_type, \
         COALESCE(task_agg.task_count, 0), COALESCE(task_agg.tasks_done, 0), COALESCE(task_agg.tasks_todo, 0), task_agg.next_due_date, \
         notes.content_snippet, notes.first_image_path \
         {} {} {} LIMIT {} OFFSET {}",
        BASES_FROM, where_sql, order_sql, query.limit, query.offset
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let param_refs: Vec<&dyn rusqlite::ToSql> = final_params.iter().map(|b| b.as_ref()).collect();

    let note_rows = stmt
        .query_map(&param_refs[..], |row| {
            let (meta, stats) = note_meta_with_stats_from_row(row)?;
            let content_snippet: Option<String> = row.get(16).ok().flatten();
            let first_image_path: Option<String> = row.get(17).ok().flatten();
            Ok((meta, stats, content_snippet, first_image_path))
        })
        .map_err(|e| e.to_string())?;

    let mut notes_with_stats: Vec<(
        crate::features::search::model::IndexNoteMeta,
        crate::features::search::model::NoteStats,
        Option<String>,
        Option<String>,
    )> = Vec::new();
    for note_res in note_rows {
        notes_with_stats.push(note_res.map_err(|e| e.to_string())?);
    }

    let paths: Vec<&str> = notes_with_stats
        .iter()
        .map(|(n, _, _, _)| n.path.as_str())
        .collect();

    let mut props_by_path: HashMap<
        String,
        BTreeMap<String, crate::features::search::model::PropertyValue>,
    > = HashMap::new();
    let mut tags_by_path: HashMap<String, Vec<String>> = HashMap::new();

    if !paths.is_empty() {
        let placeholders: String = paths.iter().map(|_| "?").collect::<Vec<_>>().join(",");

        let prop_sql = format!(
            "SELECT path, key, value, type FROM note_properties WHERE path IN ({})",
            placeholders
        );
        let mut prop_stmt = conn.prepare(&prop_sql).map_err(|e| e.to_string())?;
        let prop_rows = prop_stmt
            .query_map(rusqlite::params_from_iter(paths.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    crate::features::search::model::PropertyValue {
                        value: row.get(2)?,
                        property_type: row.get(3)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for prop_res in prop_rows {
            let (path, key, val) = prop_res.map_err(|e| e.to_string())?;
            props_by_path.entry(path).or_default().insert(key, val);
        }

        let tag_sql = format!(
            "SELECT path, tag FROM note_inline_tags WHERE path IN ({})",
            placeholders
        );
        let mut tag_stmt = conn.prepare(&tag_sql).map_err(|e| e.to_string())?;
        let tag_rows = tag_stmt
            .query_map(rusqlite::params_from_iter(paths.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for tag_res in tag_rows {
            let (path, tag) = tag_res.map_err(|e| e.to_string())?;
            let tags = tags_by_path.entry(path).or_default();
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
    }

    let mut rows = Vec::new();
    for (note, stats, content_snippet, first_image_path) in notes_with_stats {
        let properties = props_by_path.remove(&note.path).unwrap_or_default();
        let tags = tags_by_path.remove(&note.path).unwrap_or_default();
        rows.push(crate::features::search::model::BaseNoteRow {
            note,
            properties,
            tags,
            stats,
            content_snippet,
            first_image_path,
        });
    }

    let count_sql = format!("SELECT COUNT(*) {} {}", BASES_FROM, where_sql);
    let mut count_stmt = conn.prepare(&count_sql).map_err(|e| e.to_string())?;
    let count_param_refs = if final_params.len() > params_len {
        &param_refs[..params_len]
    } else {
        &param_refs[..]
    };

    let total: usize = count_stmt
        .query_row(count_param_refs, |row| row.get(0))
        .map_err(|e| e.to_string())?;

    Ok(crate::features::search::model::BaseQueryResults { rows, total })
}

fn build_bases_where(
    query: &crate::features::search::model::BaseQuery,
    now_ms: i64,
) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
    let stat_columns = [
        "word_count",
        "char_count",
        "heading_count",
        "outlink_count",
        "reading_time_secs",
    ];
    let direct_columns = ["path", "title", "mtime_ms", "ctime_ms", "size_bytes", "file_type"];
    let task_agg_columns = ["task_count", "tasks_done", "tasks_todo", "next_due_date"];

    let is_direct_col = |prop: &str| direct_columns.contains(&prop) || stat_columns.contains(&prop);
    let is_task_agg_col = |prop: &str| task_agg_columns.contains(&prop);

    let mut where_clauses = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    for filter in &query.filters {
        let prop = resolve_bases_property(&filter.property);
        let value = resolve_bases_now_value(&filter.value, now_ms)
            .map(|ms| ms.to_string())
            .unwrap_or_else(|| filter.value.clone());

        if filter.operator == "exists" {
            if prop == "content" {
                where_clauses.push("notes.size_bytes > 0".into());
            } else if prop == "tag" || prop == "tags" {
                where_clauses.push("notes.path IN (SELECT path FROM note_inline_tags)".into());
            } else if is_task_agg_col(prop) {
                where_clauses.push(format!("task_agg.{} IS NOT NULL", prop));
            } else if is_direct_col(prop) && prop != filter.property {
                // Only an alias such as `modified` names the column. A plain
                // column name such as `title` can also be a frontmatter key.
                where_clauses.push(format!("notes.{} IS NOT NULL", prop));
            } else {
                where_clauses.push(format!(
                    "notes.path IN (SELECT path FROM note_properties WHERE key = ?{})",
                    params.len() + 1
                ));
                params.push(Box::new(filter.property.clone()));
            }
        } else if prop == "content" {
            let fts_query = escape_fts_query(&value);
            let negated = filter.operator == "not_contains";
            let inop = if negated { "NOT IN" } else { "IN" };
            where_clauses.push(format!(
                "notes.path {} (SELECT path FROM notes_fts WHERE notes_fts MATCH ?{})",
                inop,
                params.len() + 1
            ));
            params.push(Box::new(fts_query));
        } else if prop == "tag" || prop == "tags" {
            let negated = matches!(filter.operator.as_str(), "neq" | "not_contains");
            let inop = if negated { "NOT IN" } else { "IN" };
            if filter.operator == "contains" || filter.operator == "not_contains" {
                where_clauses.push(format!(
                    "notes.path {} (SELECT path FROM note_inline_tags WHERE tag LIKE ?{})",
                    inop,
                    params.len() + 1
                ));
                params.push(Box::new(format!("%{}%", value)));
            } else {
                where_clauses.push(format!(
                    "notes.path {} (SELECT path FROM note_inline_tags WHERE tag = ?{})",
                    inop,
                    params.len() + 1
                ));
                params.push(Box::new(value.clone()));
            }
        } else if is_task_agg_col(prop) {
            let op = match filter.operator.as_str() {
                "eq" => "=",
                "neq" => "!=",
                "gt" => ">",
                "lt" => "<",
                "gte" => ">=",
                "lte" => "<=",
                _ => "=",
            };
            // Filter values arrive as strings and a COALESCE expression has no
            // column affinity, so SQLite would compare an integer against text
            // and rank every integer below it. The counts need an explicit
            // cast; next_due_date is an ISO date compared as text, and must
            // keep its NULL rather than COALESCE to 0 — a note with no due date
            // is not "due before X".
            if prop == "next_due_date" {
                where_clauses.push(format!(
                    "task_agg.next_due_date {} ?{}",
                    op,
                    params.len() + 1
                ));
            } else {
                where_clauses.push(format!(
                    "COALESCE(task_agg.{}, 0) {} CAST(?{} AS INTEGER)",
                    prop,
                    op,
                    params.len() + 1
                ));
            }
            params.push(Box::new(value.clone()));
        } else if is_direct_col(prop) && filter.operator == "in" {
            // The filter wire type carries a single string, so `in` takes its set
            // comma-separated. SQLite accepts an empty `IN ()` list and matches
            // nothing, which is what an empty set should mean.
            let members: Vec<&str> = value
                .split(',')
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .collect();
            let placeholders: Vec<String> = (0..members.len())
                .map(|i| format!("?{}", params.len() + 1 + i))
                .collect();
            where_clauses.push(format!("notes.{} IN ({})", prop, placeholders.join(", ")));
            for member in members {
                params.push(Box::new(member.to_string()));
            }
        } else if is_direct_col(prop) {
            let op = match filter.operator.as_str() {
                "eq" => "=",
                "neq" => "!=",
                "contains" => "LIKE",
                "not_contains" => "NOT LIKE",
                "gt" => ">",
                "lt" => "<",
                "gte" => ">=",
                "lte" => "<=",
                _ => "=",
            };
            let val = if filter.operator == "contains" || filter.operator == "not_contains" {
                format!("%{}%", value)
            } else {
                value.clone()
            };
            where_clauses.push(format!("notes.{} {} ?{}", prop, op, params.len() + 1));
            params.push(Box::new(val));
        } else {
            let op = match filter.operator.as_str() {
                "eq" => "=",
                "neq" => "!=",
                "contains" => "LIKE",
                "not_contains" => "NOT LIKE",
                "gt" => ">",
                "lt" => "<",
                "gte" => ">=",
                "lte" => "<=",
                _ => "=",
            };
            let val = if filter.operator == "contains" || filter.operator == "not_contains" {
                format!("%{}%", value)
            } else {
                value.clone()
            };

            let numeric_ops = matches!(filter.operator.as_str(), "gt" | "lt" | "gte" | "lte");
            if numeric_ops {
                where_clauses.push(format!(
                    "notes.path IN (SELECT path FROM note_properties WHERE key = ?{} AND value != '' AND CAST(value AS REAL) {} CAST(?{} AS REAL))",
                    params.len() + 1,
                    op,
                    params.len() + 2
                ));
            } else if filter.operator == "not_contains" || filter.operator == "neq" {
                where_clauses.push(format!(
                    "notes.path NOT IN (SELECT path FROM note_properties WHERE key = ?{} AND value {} ?{})",
                    params.len() + 1,
                    if filter.operator == "not_contains" { "LIKE" } else { "=" },
                    params.len() + 2
                ));
            } else {
                where_clauses.push(format!(
                    "notes.path IN (SELECT path FROM note_properties WHERE key = ?{} AND value {} ?{})",
                    params.len() + 1,
                    op,
                    params.len() + 2
                ));
            }
            params.push(Box::new(filter.property.clone()));
            params.push(Box::new(val));
        }
    }

    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_clauses.join(" AND "))
    };

    (where_sql, params)
}

pub fn count_bases_many(
    conn: &Connection,
    queries: &[crate::features::search::model::BaseQuery],
) -> Result<Vec<u32>, String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let mut counts = Vec::with_capacity(queries.len());
    for query in queries {
        let (where_sql, params) = build_bases_where(query, now_ms);
        let sql = format!("SELECT COUNT(*) {} {}", BASES_FROM, where_sql);
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|b| b.as_ref()).collect();
        let count: i64 = stmt
            .query_row(&param_refs[..], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        counts.push(count.max(0) as u32);
    }

    Ok(counts)
}

#[cfg(test)]
#[path = "../../../tests/session_links.rs"]
mod session_links_tests;
