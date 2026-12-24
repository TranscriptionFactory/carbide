use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde_json::Value;

use crate::shared::storage::{lexically_normalize, vault_id_for_path};

pub const PATH_KEYS: [&str; 5] = [
    "file_path",
    "path",
    "old_path",
    "new_path",
    "notebook_path",
];

// Tool inputs that carry per-item paths rather than a top-level one:
// MultiEdit-style `edits`, codex `file_change` `changes`.
const NESTED_KEYS: [&str; 2] = ["edits", "changes"];

/// Paths a tool call touches, read from the *untruncated* input. The frontend
/// cannot recover these from `input_summary`: serde emits object keys
/// alphabetically, so `content` precedes `file_path` and the path falls outside
/// the summary's character budget.
pub fn extract_tool_paths(input: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    collect_paths(input, &mut paths);
    paths
}

fn collect_paths(input: &Value, out: &mut Vec<String>) {
    let Some(object) = input.as_object() else {
        return;
    };
    for key in PATH_KEYS {
        push_path(object.get(key), out);
    }
    for key in NESTED_KEYS {
        let Some(items) = object.get(key).and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            collect_paths(item, out);
        }
    }
}

fn push_path(value: Option<&Value>, out: &mut Vec<String>) {
    let Some(path) = value.and_then(Value::as_str) else {
        return;
    };
    push_unique(out, path.to_string());
}

/// Path lists are order-sensitive (the frontend shows the first one) and reach
/// the same accumulator from locations, diffs and raw input, so every producer
/// has to skip blanks and repeats the same way.
pub fn push_unique(out: &mut Vec<String>, path: String) {
    if path.is_empty() || out.iter().any(|seen| seen == &path) {
        return;
    }
    out.push(path);
}

const COMMAND_KEYS: [&str; 2] = ["command", "cmd"];
const COMMAND_DIR_KEYS: [&str; 4] = ["cwd", "workdir", "working_directory", "directory"];

/// Inputs that change nothing about what a command does: text for people, the
/// time limit, and the ids of the call. Any other input is part of the command.
const COMMAND_NOTE_KEYS: [&str; 6] = [
    "description",
    "reason",
    "timeout",
    "call_id",
    "turn_id",
    "approval_id",
];

/// The `command` values of the text editor tool, which are not shell commands.
const EDITOR_VERBS: [&str; 5] = ["view", "create", "str_replace", "insert", "undo_edit"];

/// What a tool call acts on apart from the paths it names.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolTarget {
    pub command: Option<String>,
    pub command_dir: Option<String>,
    /// Each folder that the call can run in. A relative path can start there.
    pub start_dirs: Vec<String>,
    /// The other inputs of a command, such as `args` or a sandbox flag, as JSON.
    pub command_inputs: Option<String>,
    pub url: Option<String>,
    /// What a search looks for: file names (`**/*.md`) or text, by the tool.
    pub pattern: Option<String>,
    pub query: Option<String>,
    pub searches_web: bool,
    pub vault_id: Option<String>,
    /// Each other text of the input, at any depth. A search can take its folder
    /// under any key, so each one is a possible path.
    pub texts: Vec<String>,
    /// Whether the input has more than a call of this kind needs, so a call with
    /// that label can be something else.
    pub exceeds_read: bool,
    pub exceeds_search: bool,
    pub exceeds_think: bool,
}

pub fn extract_tool_target(input: &Value) -> ToolTarget {
    let command = find_text(input, &COMMAND_KEYS, command_text);
    let command_dir = find_text(input, &COMMAND_DIR_KEYS, non_empty_text);
    let used_keys = [&command, &command_dir].map(|found| found.as_ref().map(|(key, _)| *key));
    let url = input.get("url").and_then(non_empty_text);
    let pattern = input.get("pattern").and_then(non_empty_text);
    let query = input.get("query").and_then(non_empty_text);
    let own_fields = [("url", &url), ("pattern", &pattern), ("query", &query)]
        .map(|(key, value)| value.as_ref().map(|_| key));
    ToolTarget {
        texts: other_texts(input, &own_fields),
        exceeds_read: !is_read_input(input),
        exceeds_search: !is_search_input(input),
        exceeds_think: !is_think_input(input),
        command_inputs: command.as_ref().and_then(|_| other_inputs(input, &used_keys)),
        command: command.map(|(_, text)| text),
        command_dir: command_dir.map(|(_, text)| text),
        start_dirs: COMMAND_DIR_KEYS
            .iter()
            .filter_map(|key| non_empty_text(input.get(key)?))
            .collect(),
        searches_web: input.get("url").is_none() && query.is_some(),
        url,
        pattern,
        query,
        vault_id: input.get("vault_id").and_then(non_empty_text),
    }
}

fn find_text(
    input: &Value,
    keys: &[&'static str],
    text: fn(&Value) -> Option<String>,
) -> Option<(&'static str, String)> {
    keys.iter()
        .find_map(|key| Some((*key, text(input.get(key)?)?)))
}

fn other_inputs(input: &Value, used_keys: &[Option<&str>]) -> Option<String> {
    let others: serde_json::Map<String, Value> = input
        .as_object()?
        .iter()
        .filter(|(key, value)| {
            !value.is_null()
                && !used_keys.contains(&Some(key.as_str()))
                && !COMMAND_NOTE_KEYS.contains(&key.as_str())
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    (!others.is_empty()).then(|| Value::Object(others).to_string())
}

fn other_texts(input: &Value, used_keys: &[Option<&str>]) -> Vec<String> {
    let mut texts = Vec::new();
    match input {
        Value::Object(object) => object
            .iter()
            .filter(|(key, _)| !used_keys.contains(&Some(key.as_str())))
            .for_each(|(_, value)| collect_texts(value, &mut texts)),
        _ => collect_texts(input, &mut texts),
    }
    texts
}

fn collect_texts(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => push_unique(out, text.clone()),
        Value::Array(items) => items.iter().for_each(|item| collect_texts(item, out)),
        Value::Object(object) => object.values().for_each(|item| collect_texts(item, out)),
        _ => {}
    }
}

/// The inputs that the read tools of the known agents take. `url` and `query`
/// have a rule of their own.
const READ_KEYS: [&str; 14] = [
    "file_path",
    "filePath",
    "absolute_path",
    "path",
    "notebook_path",
    "offset",
    "limit",
    "pages",
    "start_line",
    "end_line",
    "view_range",
    "pattern",
    "url",
    "query",
];

fn is_read_input(input: &Value) -> bool {
    let Some(object) = input.as_object() else {
        return input.is_null();
    };
    object.iter().all(|(key, value)| {
        value.is_null()
            || (READ_KEYS.contains(&key.as_str()) && is_flat(value))
            || (COMMAND_KEYS.contains(&key.as_str()) && value.as_str() == Some("view"))
    })
}

/// The text inputs that the search tools of the known agents take, apart from
/// those of a read. `url` and the domain lists have a rule of their own.
const SEARCH_TEXT_KEYS: [&str; 22] = [
    "regex",
    "glob",
    "type",
    "output_mode",
    "include",
    "exclude",
    "include_pattern",
    "exclude_pattern",
    "includePattern",
    "excludePattern",
    "ignore",
    "dir_path",
    "directory",
    "target_directories",
    "cwd",
    "workdir",
    "working_directory",
    "paths",
    "description",
    "explanation",
    "allowed_domains",
    "blocked_domains",
];

/// A search has many options that are flags or numbers. They cannot hold the
/// text of a write, so only an unknown input with text counts.
fn is_search_input(input: &Value) -> bool {
    has_only_known_texts(input, |key, value| {
        ((READ_KEYS.contains(&key) || SEARCH_TEXT_KEYS.contains(&key)) && is_text_or_list(value))
            || (COMMAND_KEYS.contains(&key) && value.as_str() == Some("view"))
    })
}

/// The text inputs of the calls that agents label as thinking: a thought, a plan,
/// and the start of a subagent.
const THINK_TEXT_KEYS: [&str; 14] = [
    "thought",
    "thoughts",
    "thinking",
    "reasoning",
    "plan",
    "todos",
    "prompt",
    "description",
    "subagent_type",
    "model",
    "name",
    "mode",
    "isolation",
    "team_name",
];

fn is_think_input(input: &Value) -> bool {
    has_only_known_texts(input, |key, _| THINK_TEXT_KEYS.contains(&key))
}

fn has_only_known_texts(input: &Value, is_known: impl Fn(&str, &Value) -> bool) -> bool {
    let Some(object) = input.as_object() else {
        return input.is_null();
    };
    object
        .iter()
        .all(|(key, value)| !has_text(value) || is_known(key, value))
}

fn has_text(value: &Value) -> bool {
    match value {
        Value::String(_) => true,
        Value::Array(items) => items.iter().any(has_text),
        Value::Object(object) => object.values().any(has_text),
        _ => false,
    }
}

fn is_text_or_list(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().all(Value::is_string),
        _ => value.is_string(),
    }
}

fn is_flat(value: &Value) -> bool {
    match value {
        Value::Object(_) => false,
        Value::Array(items) => items.iter().all(Value::is_number),
        _ => true,
    }
}

/// Whether a call with a `command` runs it in a shell. The text editor tool also
/// takes a `command`: one verb, next to the path that it acts on.
pub fn is_shell_command(input: &Value) -> bool {
    let commands: Vec<String> = COMMAND_KEYS
        .iter()
        .filter_map(|key| command_text(input.get(key)?))
        .collect();
    let is_editor_call = commands
        .iter()
        .all(|command| EDITOR_VERBS.contains(&command.as_str()))
        && input.get("args").is_none()
        && !extract_tool_paths(input).is_empty();
    !commands.is_empty() && !is_editor_call
}

/// Inputs that only a call that changes a file has.
const WRITE_KEYS: [&str; 12] = [
    "content",
    "file_text",
    "old_string",
    "new_string",
    "old_str",
    "new_str",
    "oldString",
    "newString",
    "new_source",
    "edits",
    "changes",
    "patch",
];

pub fn is_write_input(input: &Value) -> bool {
    let has_write_verb = COMMAND_KEYS
        .iter()
        .filter_map(|key| input.get(key)?.as_str())
        .any(|verb| verb != "view" && EDITOR_VERBS.contains(&verb));
    has_write_verb
        || WRITE_KEYS
            .iter()
            .any(|key| input.get(key).is_some_and(|value| !value.is_null()))
}

/// An argument list stays JSON: joining it with spaces would make
/// `["rm", "a b"]` and `["rm", "a", "b"]` the same command.
fn command_text(value: &Value) -> Option<String> {
    match value {
        Value::Array(args) if !args.is_empty() => Some(value.to_string()),
        _ => non_empty_text(value),
    }
}

fn non_empty_text(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    (!text.trim().is_empty()).then(|| text.to_string())
}

/// The folder a session works in. Agents resolve symlinks before they report a
/// path, so a path below the real location counts as a path below `path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultRoot {
    id: String,
    path: PathBuf,
    real_path: PathBuf,
}

impl VaultRoot {
    pub fn new(vault_path: &str) -> Self {
        let path = lexically_normalize(Path::new(vault_path));
        let real_path = real_location(Path::new(vault_path)).unwrap_or_else(|| path.clone());
        Self {
            id: vault_id_for_path(vault_path),
            path,
            real_path,
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn contains(&self, path: &str) -> bool {
        self.resolve(path)
            .is_some_and(|resolved| resolved.starts_with(&self.path))
    }

    /// Whether each file that `pattern` can match is in the vault or in `dir`,
    /// the folder that the call searches. Only a pattern of a simple form is
    /// known to stay there, so each other form counts as one that leaves.
    pub fn bounds_pattern(&self, dir: Option<&str>, pattern: &str) -> bool {
        let Some((base, relative)) = self.split_base(dir, pattern) else {
            return false;
        };
        expand_braces(relative).is_some_and(|patterns| {
            patterns
                .iter()
                .all(|pattern| is_simple_pattern(pattern) && self.bounds_simple(dir, base, pattern))
        })
    }

    /// The folder that a pattern starts from, and the pattern below it. `None`
    /// for an absolute pattern that starts at neither the vault nor `dir`.
    fn split_base<'a>(
        &'a self,
        dir: Option<&'a str>,
        pattern: &'a str,
    ) -> Option<(&'a str, &'a str)> {
        if !is_absolute(pattern) {
            return Some((dir.unwrap_or_default(), pattern));
        }
        [self.path.to_str(), self.real_path.to_str(), dir]
            .into_iter()
            .flatten()
            .filter(|root| is_absolute(root) && !has_wildcard(root))
            .find_map(|root| {
                let below = pattern.strip_prefix(root.trim_end_matches('/'))?;
                (below.is_empty() || below.starts_with('/'))
                    .then(|| (root, below.trim_start_matches('/')))
            })
    }

    fn bounds_simple(&self, dir: Option<&str>, base: &str, pattern: &str) -> bool {
        let folder = fixed_folder(pattern);
        let Some(start) = self.resolve(&Path::new(base).join(folder).to_string_lossy()) else {
            return false;
        };
        let limit = dir.and_then(|dir| self.resolve(dir));
        let is_inside = |location: &Path| {
            location.starts_with(&self.path)
                || limit.as_ref().is_some_and(|limit| location.starts_with(limit))
        };
        is_inside(&start)
            && linked_folders(&start, &pattern[folder.len()..]).is_some_and(|links| {
                links.iter().all(|link| {
                    self.resolve(&link.to_string_lossy())
                        .is_some_and(|target| is_inside(&target))
                })
            })
    }

    /// The real location of a path from a tool call, below `path` when it is in
    /// the vault. `None` when only the agent knows the location (`~/x`,
    /// `$HOME/x`, `file:/x`), or when the file system cannot tell it.
    pub fn resolve(&self, path: &str) -> Option<PathBuf> {
        if path.starts_with(['~', '$', '%']) || path.contains("://") || has_file_scheme(path) {
            return None;
        }
        let real = real_location(&self.path.join(path))?;
        Some(match real.strip_prefix(&self.real_path) {
            Ok(inside) => lexically_normalize(&self.path.join(inside)),
            Err(_) => real,
        })
    }
}

fn has_file_scheme(path: &str) -> bool {
    path.get(..5)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("file:"))
}

pub fn is_absolute(path: &str) -> bool {
    path.starts_with('/') || Path::new(path).is_absolute()
}

pub fn has_wildcard(text: &str) -> bool {
    text.contains(['*', '?', '[', '{'])
}

fn fixed_folder(pattern: &str) -> &str {
    let Some(wildcard) = pattern.find(['*', '?', '[']) else {
        return pattern;
    };
    let end = pattern[..wildcard].rfind('/').map_or(0, |slash| slash + 1);
    &pattern[..end]
}

/// The links to folders in `start` that the first segment of `rest` matches, if
/// the pattern goes on below them. A link in a deeper folder, or below `**`, is
/// not seen: that would need a walk of the tree. `None` if the links are not
/// known. A folder that does not exist has none.
fn linked_folders(start: &Path, rest: &str) -> Option<Vec<PathBuf>> {
    let Some((segment, _)) = rest.split_once('/').filter(|(first, _)| *first != "**") else {
        return Some(Vec::new());
    };
    let matcher = glob::Pattern::new(segment).ok()?;
    let entries = match std::fs::read_dir(start) {
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Some(Vec::new());
        }
        entries => entries.and_then(Iterator::collect::<std::io::Result<Vec<_>>>).ok()?,
    };
    let options = glob::MatchOptions {
        case_sensitive: false,
        ..Default::default()
    };
    let links = entries
        .iter()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_symlink()))
        .filter(|entry| matcher.matches_with(&entry.file_name().to_string_lossy(), options))
        .map(|entry| entry.path())
        .filter(|link| link.is_dir())
        .collect();
    Some(links)
}

const MAX_BRACE_EXPANSIONS: usize = 256;

/// Each pattern that the braces stand for. `None` if they do not match, if they
/// hold a range such as `{a..z}`, or if they stand for too many patterns.
fn expand_braces(pattern: &str) -> Option<Vec<String>> {
    let mut done = Vec::new();
    let mut open = vec![pattern.to_string()];
    while let Some(next) = open.pop() {
        if done.len() + open.len() >= MAX_BRACE_EXPANSIONS {
            return None;
        }
        let Some(end) = next.find('}') else {
            if next.contains('{') {
                return None;
            }
            done.push(next);
            continue;
        };
        let start = next[..end].rfind('{')?;
        let parts = &next[start + 1..end];
        if parts.contains("..") {
            return None;
        }
        open.extend(
            parts
                .split(',')
                .map(|part| format!("{}{part}{}", &next[..start], &next[end + 1..])),
        );
    }
    Some(done)
}

/// A relative pattern with no braces, whose characters mean the same to each
/// tool and whose segments cannot match `..`.
fn is_simple_pattern(pattern: &str) -> bool {
    !pattern.starts_with('/')
        && pattern.chars().all(is_simple_char)
        && pattern.split('/').all(is_simple_segment)
}

fn is_simple_char(c: char) -> bool {
    !c.is_ascii() || c.is_ascii_alphanumeric() || " /._-+@#&'!=*?[]".contains(c)
}

fn is_simple_segment(segment: &str) -> bool {
    let after_dots = segment.trim_start_matches('.');
    let can_match_parent =
        after_dots.len() < segment.len() && after_dots.starts_with(['*', '?', '[']);
    let has_glued_stars = segment.contains("**") && segment != "**";
    !can_match_parent
        && !has_glued_stars
        && !segment.ends_with("..")
        && !segment.starts_with(' ')
        && !segment.ends_with(' ')
        && has_simple_classes(segment)
}

/// Classes such as `[0-9]`, which cannot stand for a dot or a separator.
fn has_simple_classes(segment: &str) -> bool {
    let mut parts = segment.split('[');
    let before = parts.next().unwrap_or_default();
    !before.contains(']')
        && parts.all(|part| {
            part.split_once(']').is_some_and(|(class, after)| {
                !after.contains(']')
                    && !class.is_empty()
                    && !class.starts_with('-')
                    && !class.contains("--")
                    && class.chars().all(|c| c.is_alphanumeric() || c == '-')
            })
        })
}

/// Follows links the way the operating system does when it opens `path`, whose
/// last segments may not exist yet. `None` for a link with no target, because a
/// write creates that target, and for `..` after a segment that does not exist.
pub(crate) fn real_location(path: &Path) -> Option<PathBuf> {
    for existing in path.ancestors() {
        if let Ok(real) = std::fs::canonicalize(existing) {
            let missing = path.strip_prefix(existing).ok()?;
            let goes_up = missing.components().any(|part| part == Component::ParentDir);
            return (!goes_up).then(|| lexically_normalize(&real.join(missing)));
        }
        if std::fs::symlink_metadata(existing).is_ok() {
            return None;
        }
    }
    None
}
