use std::collections::{BTreeSet, HashMap, HashSet};
use std::ops::Range;

use rusqlite::Connection;

use super::db::{mask_inline_code, simple_percent_decode, MD_LINK_RE, WIKI_LINK_RE};
use super::service::{resolve_relative_path, source_dir, RewriteLinksResult};

#[derive(Default)]
pub(crate) struct FenceTracker {
    open: Option<(char, usize)>,
}

impl FenceTracker {
    /// `true` when the line is a fence or is inside a fenced block.
    pub(crate) fn covers(&mut self, line: &str) -> bool {
        let line = line.trim();
        let marker = line.chars().next().filter(|c| matches!(c, '`' | '~'));
        let run = marker.map_or(0, |marker| line.chars().take_while(|c| *c == marker).count());
        let info = &line[run..];
        match (self.open, marker) {
            (Some((open_marker, open_run)), _) => {
                if marker == Some(open_marker) && run >= open_run && info.is_empty() {
                    self.open = None;
                }
                true
            }
            (None, Some(marker)) if run >= 3 && !(marker == '`' && info.contains('`')) => {
                self.open = Some((marker, run));
                true
            }
            _ => false,
        }
    }
}

fn without_extension(path: &str) -> &str {
    path.strip_suffix(".md").unwrap_or(path)
}

fn with_extension(path: &str) -> String {
    format!("{}.md", without_extension(path))
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn name_key(path: &str) -> String {
    without_extension(file_name(path)).to_ascii_lowercase()
}

#[derive(Default)]
struct NoteSet {
    paths_by_name: HashMap<String, BTreeSet<String>>,
}

impl NoteSet {
    fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let mut set = Self::default();
        for path in paths.into_iter().filter(|path| path.ends_with(".md")) {
            set.paths_by_name.entry(name_key(&path)).or_default().insert(path);
        }
        set
    }

    fn contains(&self, path: &str) -> bool {
        self.paths_by_name.get(&name_key(path)).is_some_and(|paths| paths.contains(path))
    }

    fn has_unique_name(&self, path: &str) -> bool {
        self.paths_by_name.get(&name_key(path)).is_some_and(|paths| paths.len() == 1)
    }

    /// Follows `resolve_wikilink_targets` in `db.rs`: a name that more than one
    /// note has means the note in the vault root.
    fn resolve_name(&self, name: &str) -> Option<String> {
        let paths = self.paths_by_name.get(&name_key(name))?;
        let root_path = with_extension(name);
        let mut matches = paths.iter().filter(|path| path.contains('/') || **path == root_path);
        match (matches.next(), matches.next()) {
            (Some(only), None) => Some(only.clone()),
            (None, _) => paths.first().cloned(),
            _ => paths.get(&root_path).cloned(),
        }
    }
}

/// The notes of the vault before and after a set of moves (old path → new path).
pub struct LinkMoves<'a> {
    moves: &'a HashMap<String, String>,
    before: NoteSet,
    after: NoteSet,
}

impl<'a> LinkMoves<'a> {
    /// `note_paths` can hold the old paths, the new paths or both: the index
    /// follows a move at a different time for each caller.
    pub fn new(
        note_paths: impl IntoIterator<Item = String>,
        moves: &'a HashMap<String, String>,
    ) -> Self {
        let new_paths: HashSet<&String> = moves.values().collect();
        let before: HashSet<String> = note_paths
            .into_iter()
            .filter(|path| !new_paths.contains(path))
            .chain(moves.keys().cloned())
            .collect();
        let after: Vec<String> = before
            .iter()
            .map(|path| moves.get(path).unwrap_or(path).clone())
            .collect();
        Self {
            moves,
            before: NoteSet::new(before),
            after: NoteSet::new(after),
        }
    }

    fn new_path_of(&self, path: &str) -> String {
        self.moves.get(path).cloned().unwrap_or_else(|| path.to_string())
    }
}

struct Source<'a> {
    old_dir: &'a str,
    new_dir: &'a str,
}

fn relative_path(from_dir: &str, to: &str) -> String {
    let from: Vec<&str> = from_dir.split('/').filter(|part| !part.is_empty()).collect();
    let to: Vec<&str> = to.split('/').collect();
    let shared = from
        .iter()
        .zip(&to[..to.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec![".."; from.len() - shared];
    parts.extend(&to[shared..]);
    parts.join("/")
}

/// The new path for a link that is relative to its note, or `None` when the
/// link still leads to its target.
fn moved_relative_path(target: &str, source: &Source, links: &LinkMoves) -> Option<String> {
    let path = with_extension(target);
    let old_path = resolve_relative_path(source.old_dir, &path)?;
    if !links.before.contains(&old_path) {
        return None;
    }
    let new_path = links.new_path_of(&old_path);
    if resolve_relative_path(source.new_dir, &path).as_ref() == Some(&new_path) {
        return None;
    }
    Some(relative_path(source.new_dir, &new_path))
}

fn with_style_of(target: &str, new_path: &str) -> String {
    if target.ends_with(".md") {
        new_path.to_string()
    } else {
        without_extension(new_path).to_string()
    }
}

fn new_wiki_target(target: &str, source: &Source, links: &LinkMoves) -> Option<String> {
    if target.is_empty() || target.starts_with('◈') {
        return None;
    }
    if target.starts_with("./") || target.starts_with("../") {
        let path = moved_relative_path(target, source, links)?;
        let prefix = if path.starts_with("../") { "" } else { "./" };
        return Some(with_style_of(target, &format!("{prefix}{path}")));
    }
    let rootless = target.trim_start_matches('/');
    let is_name = !target.contains('/');
    let old_path = if is_name {
        links.before.resolve_name(target)?
    } else {
        with_extension(rootless)
    };
    let new_path = links.moves.get(&old_path)?;
    let written = if is_name && links.after.has_unique_name(new_path) {
        file_name(new_path)
    } else {
        new_path
    };
    let root = &target[..target.len() - rootless.len()];
    Some(with_style_of(target, &format!("{root}{written}")))
}

/// A link that is not relative to its note can be a path from the vault root,
/// also with no slash at the start.
fn new_markdown_target(target: &str, source: &Source, links: &LinkMoves) -> Option<String> {
    let rootless = target.trim_start_matches('/');
    let path = with_extension(rootless);
    let is_relative = rootless.len() == target.len()
        && (target.starts_with('.')
            || resolve_relative_path(source.old_dir, &path)
                .is_some_and(|path| links.before.contains(&path)));
    if is_relative {
        let path = moved_relative_path(target, source, links)?;
        let prefix = if target.starts_with("./") && !path.starts_with("../") { "./" } else { "" };
        return Some(with_style_of(target, &format!("{prefix}{path}")));
    }
    let new_path = links.moves.get(&path)?;
    let root = &target[..target.len() - rootless.len()];
    Some(with_style_of(target, &format!("{root}{new_path}")))
}

fn encode_url_path(path: &str, in_angle_brackets: bool) -> String {
    path.chars()
        .map(|c| match c {
            ' ' if in_angle_brackets => c.to_string(),
            ' ' | '%' | '#' | '?' | '(' | ')' | '<' | '>' => format!("%{:02X}", c as u32),
            _ => c.to_string(),
        })
        .collect()
}

fn trimmed_range(text: &str, range: Range<usize>) -> Range<usize> {
    let part = &text[range.clone()];
    let start = range.start + part.len() - part.trim_start().len();
    start..start + part.trim().len()
}

/// The range of the target in a link, without the part from the first delimiter.
fn target_range(line: &str, range: Range<usize>, delimiters: &[char]) -> Range<usize> {
    let end = line[range.clone()]
        .find(delimiters)
        .map_or(range.end, |offset| range.start + offset);
    trimmed_range(line, range.start..end)
}

type TargetEdit = (Range<usize>, String);

fn line_edits(line: &str, source: &Source, links: &LinkMoves) -> Vec<TargetEdit> {
    let masked = mask_inline_code(line);
    let mut edits: Vec<TargetEdit> = Vec::new();

    for caps in WIKI_LINK_RE.captures_iter(&masked) {
        let range = target_range(line, caps.get(2).expect("link text").range(), &['|', '#']);
        if let Some(target) = new_wiki_target(&line[range.clone()], source, links) {
            edits.push((range, target));
        }
    }
    for caps in MD_LINK_RE.captures_iter(&masked) {
        let url = caps.get(3).expect("link url").range();
        let in_angle_brackets = line[..url.start].ends_with('<');
        let range = target_range(line, url, &['?', '#']);
        let old_target = simple_percent_decode(&line[range.clone()]);
        if old_target.is_empty() {
            continue;
        }
        if let Some(target) = new_markdown_target(&old_target, source, links) {
            edits.push((range, encode_url_path(&target, in_angle_brackets)));
        }
    }

    edits.retain(|(range, target)| line[range.clone()] != **target);
    edits.sort_by_key(|(range, _)| range.start);
    edits
}

pub fn rewrite_links(
    markdown: String,
    old_source_path: &str,
    new_source_path: &str,
    links: &LinkMoves,
) -> RewriteLinksResult {
    let source = Source {
        old_dir: source_dir(old_source_path),
        new_dir: source_dir(new_source_path),
    };
    let mut result = String::with_capacity(markdown.len());
    let mut in_frontmatter = false;
    let mut fence = FenceTracker::default();

    for (index, line) in markdown.split_inclusive('\n').enumerate() {
        let is_frontmatter_mark = line.trim() == "---" && (index == 0 || in_frontmatter);
        if is_frontmatter_mark {
            in_frontmatter = index == 0;
        }
        if is_frontmatter_mark || in_frontmatter || fence.covers(line) {
            result.push_str(line);
            continue;
        }
        let mut copied = 0;
        for (range, target) in line_edits(line, &source, links) {
            if range.start < copied {
                continue;
            }
            result.push_str(&line[copied..range.start]);
            result.push_str(&target);
            copied = range.end;
        }
        result.push_str(&line[copied..]);
    }

    RewriteLinksResult {
        changed: result != markdown,
        markdown: result,
    }
}

/// The notes that can hold a link to a moved note, without the moved notes.
/// `note_links` has each link as its note writes it, also an embed and a link
/// that `outlinks` does not resolve, so the names are compared here and
/// `rewrite_links` decides on each link.
pub fn find_link_sources(
    conn: &Connection,
    moves: &HashMap<String, String>,
) -> Result<Vec<String>, String> {
    let names: HashSet<String> = moves.keys().map(|path| name_key(path)).collect();
    let moved: HashSet<&String> = moves.iter().flat_map(|(old, new)| [old, new]).collect();
    let mut stmt = conn
        .prepare("SELECT DISTINCT source_path, target_path FROM note_links WHERE source_path NOT LIKE '@linked/%'")
        .map_err(|e| e.to_string())?;
    let links = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;

    let mut sources = BTreeSet::new();
    for link in links {
        let (source, target) = link.map_err(|e| e.to_string())?;
        if names.contains(&name_key(target.trim())) && !moved.contains(&source) {
            sources.insert(source);
        }
    }
    Ok(sources.into_iter().collect())
}

pub fn list_note_paths(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM notes WHERE path LIKE '%.md' AND path NOT LIKE '@linked/%'")
        .map_err(|e| e.to_string())?;
    let paths = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    paths.collect::<Result<_, _>>().map_err(|e| e.to_string())
}
