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
    /// The other inputs of a command, such as `args` or a sandbox flag, as JSON.
    pub command_inputs: Option<String>,
    pub url: Option<String>,
    /// What a search looks for: file names (`**/*.md`) or text, by the tool.
    pub pattern: Option<String>,
    pub searches_web: bool,
    pub vault_id: Option<String>,
}

pub fn extract_tool_target(input: &Value) -> ToolTarget {
    let command = find_text(input, &COMMAND_KEYS, command_text);
    let command_dir = find_text(input, &COMMAND_DIR_KEYS, non_empty_text);
    let used_keys = [&command, &command_dir].map(|found| found.as_ref().map(|(key, _)| *key));
    ToolTarget {
        command_inputs: command.as_ref().and_then(|_| other_inputs(input, &used_keys)),
        command: command.map(|(_, text)| text),
        command_dir: command_dir.map(|(_, text)| text),
        url: input.get("url").and_then(non_empty_text),
        pattern: input.get("pattern").and_then(non_empty_text),
        searches_web: input.get("url").is_none()
            && input.get("query").and_then(non_empty_text).is_some(),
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

/// Whether a call with a `command` runs it in a shell. The text editor tool also
/// takes a `command`: one verb, next to the path that it acts on.
pub fn is_shell_command(input: &Value) -> bool {
    let Some((_, command)) = find_text(input, &COMMAND_KEYS, command_text) else {
        return false;
    };
    let is_editor_call = EDITOR_VERBS.contains(&command.as_str())
        && input.get("args").is_none()
        && !extract_tool_paths(input).is_empty();
    !is_editor_call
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
    let has_write_verb = input
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|verb| verb != "view" && EDITOR_VERBS.contains(&verb));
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
    /// the folder that the call searches. The folder before the first wildcard
    /// decides, if the rest of the pattern cannot go up or start again at `/`.
    pub fn bounds_pattern(&self, dir: Option<&str>, pattern: &str) -> bool {
        if pattern.starts_with('~') || pattern.contains("://") {
            return false;
        }
        let folder = fixed_folder(pattern);
        let rest = &pattern[folder.len()..];
        let goes_up = rest.split(['/', '{', '}', ',']).any(|part| part == "..");
        let restarts = rest.contains("{/") || (rest.contains('{') && rest.contains(",/"));
        if goes_up || restarts {
            return false;
        }
        let start = Path::new(dir.unwrap_or_default()).join(folder);
        let Some(start) = self.resolve(&start.to_string_lossy()) else {
            return false;
        };
        start.starts_with(&self.path)
            || dir
                .and_then(|dir| self.resolve(dir))
                .is_some_and(|dir| start.starts_with(dir))
    }

    /// The real location of a path from a tool call, below `path` when it is in
    /// the vault. `None` when only the agent knows the location (`~/x`,
    /// `file:///x`), or when the file system cannot tell it.
    pub fn resolve(&self, path: &str) -> Option<PathBuf> {
        if path.starts_with('~') || path.contains("://") {
            return None;
        }
        let real = real_location(&self.path.join(path))?;
        Some(match real.strip_prefix(&self.real_path) {
            Ok(inside) => lexically_normalize(&self.path.join(inside)),
            Err(_) => real,
        })
    }
}

fn fixed_folder(pattern: &str) -> &str {
    let Some(wildcard) = pattern.find(['*', '?', '[', '{']) else {
        return pattern;
    };
    let end = pattern[..wildcard].rfind('/').map_or(0, |slash| slash + 1);
    &pattern[..end]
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
