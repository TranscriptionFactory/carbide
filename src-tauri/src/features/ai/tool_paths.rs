use std::path::{Component, Path, PathBuf};

use serde_json::Value;

use crate::shared::storage::vault_id_for_path;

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

/// What a tool call acts on apart from the paths it names.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolTarget {
    pub command: Option<String>,
    pub command_dir: Option<String>,
    pub url: Option<String>,
    pub searches_web: bool,
    pub vault_id: Option<String>,
}

pub fn extract_tool_target(input: &Value) -> ToolTarget {
    ToolTarget {
        command: COMMAND_KEYS
            .iter()
            .find_map(|key| command_text(input.get(key)?)),
        command_dir: COMMAND_DIR_KEYS
            .iter()
            .find_map(|key| non_empty_text(input.get(key)?)),
        url: input.get("url").and_then(non_empty_text),
        searches_web: input.get("url").is_none()
            && input.get("query").and_then(non_empty_text).is_some(),
        vault_id: input.get("vault_id").and_then(non_empty_text),
    }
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
        let path = normalize(Path::new(vault_path));
        let real_path = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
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

    /// The absolute form of a path from a tool call. `None` for a form whose
    /// real location only the agent knows, such as `~/x` or `file:///x`.
    pub fn resolve(&self, path: &str) -> Option<PathBuf> {
        if path.starts_with('~') || path.contains("://") {
            return None;
        }
        let resolved = normalize(&self.path.join(path));
        Some(match resolved.strip_prefix(&self.real_path) {
            Ok(inside) => normalize(&self.path.join(inside)),
            Err(_) => resolved,
        })
    }
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}
