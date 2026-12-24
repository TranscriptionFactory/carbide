use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::features::ai::native_agent::READ_NOTE_MAX_CHARS;
use crate::features::mcp::shared_ops::{
    self, yaml_quote, CreateResult, NoteText, OpError, VAULT_ID_OPTIONAL_DESC,
};
use crate::features::mcp::tools::{op_err_to_tool_result, parse_args, prop};
use crate::features::mcp::types::{ContentBlock, InputSchema, PropertySchema, ToolDefinition, ToolResult};
use crate::features::search::db as search_db;
use crate::features::search::model::{
    BaseFilter, BaseNoteRow, BaseQuery, BaseQueryResults, BaseSort,
};
use crate::features::search::service as search_service;
use crate::features::vault_settings::service::get_vault_setting_value;

pub(crate) const DEFAULT_MEMORY_FOLDER: &str = "Memory";
const MEMORY_PROPERTY: &str = "memory";
const MEMORY_LIST_DEFAULT: usize = 50;
const MEMORY_LIST_MAX: usize = 200;
const MEMORY_LOOKUP_LIMIT: usize = 10_000;

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct NoteContentArgs {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub expected_mtime: Option<i64>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct ReadNoteArgs {
    pub vault_id: String,
    pub path: String,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub expected_mtime: Option<i64>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct EditNoteArgs {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub path: String,
    #[serde(default)]
    pub old_string: String,
    #[serde(default)]
    pub new_string: String,
    #[serde(default)]
    pub operation: Option<crate::features::notes::edit_operation::StructuredEditOperation>,
    #[serde(default)]
    pub replace_all: bool,
    #[serde(default)]
    pub expected_mtime: Option<i64>,
}

pub fn tool_definitions() -> Vec<ToolDefinition> {
    vec![
        list_notes_def(),
        read_note_def(),
        create_note_def(),
        update_note_def(),
        edit_note_def(),
        delete_note_def(),
        append_note_def(),
        prepend_note_def(),
        ensure_frontmatter_def(),
        list_memories_def(),
        save_memory_def(),
    ]
}

pub fn dispatch(app: &AppHandle, name: &str, arguments: Option<&Value>) -> Option<ToolResult> {
    match name {
        "list_notes" => Some(handle_list_notes(app, arguments)),
        "read_note" => Some(handle_read_note(app, arguments)),
        "create_note" => Some(handle_create_note(app, arguments)),
        "update_note" => Some(handle_update_note(app, arguments)),
        "edit_note" => Some(handle_edit_note(app, arguments)),
        "delete_note" => Some(handle_delete_note(app, arguments)),
        "append_note" => Some(handle_append_note(app, arguments)),
        "prepend_note" => Some(handle_prepend_note(app, arguments)),
        "ensure_frontmatter" => Some(handle_ensure_frontmatter(app, arguments)),
        "list_memories" => Some(handle_list_memories(app, arguments)),
        "save_memory" => Some(handle_save_memory(app, arguments)),
        _ => None,
    }
}

fn expected_mtime_prop() -> PropertySchema {
    prop(
        "integer",
        "Optional, but always send it after read_note. The mtime that read_note or your last change of this note returned. If the note changed after that time, nothing is written and the tool returns an error.",
    )
}

fn list_notes_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "folder".into(),
        prop("string", "Optional. Vault-relative folder path to filter by (e.g. 'projects/active'). Omit to list all notes."),
    );
    properties.insert(
        "limit".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "integer".into(),
            description: Some("Optional. Maximum number of results to return (default: 200, max: 500)".into()),
            enum_values: None,
            default: Some(Value::Number(200.into())),
        },
    );
    properties.insert(
        "offset".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "integer".into(),
            description: Some("Optional. Number of results to skip for pagination (default: 0)".into()),
            enum_values: None,
            default: Some(Value::Number(0.into())),
        },
    );

    ToolDefinition {
        name: "list_notes".into(),
        mutating: false,
        description: "List notes in a vault with pagination. Returns tab-separated lines of path and title, plus a count summary. The title is the file name when the search index does not have the present version of the note. Use folder to filter by directory. Use search_notes for full-text search, or query_notes_by_property to filter by frontmatter fields.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec![],
        },
    }
}

fn read_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop(
            "string",
            "Vault-relative path to the note (e.g. 'folder/note.md')",
        ),
    );
    properties.insert(
        "offset".into(),
        PropertySchema {
            schema: Default::default(),
            prop_type: "integer".into(),
            description: Some("Optional. Number of characters to skip from the start of the note (default: 0)".into()),
            enum_values: None,
            default: Some(Value::Number(0.into())),
        },
    );
    properties.insert(
        "limit".into(),
        prop("integer", &format!("Optional. Maximum number of characters to return (default for an agent: {READ_NOTE_MAX_CHARS}). A cut result ends with the offset for the next call.")),
    );
    properties.insert(
        "expected_mtime".into(),
        prop("integer", "Optional. Send it with an offset: the mtime that the first page returned. If the note changed after that time, the page gives no mtime and tells you to read the note again from the start."),
    );

    ToolDefinition {
        name: "read_note".into(),
        mutating: false,
        description: "Read the markdown content of a note, including frontmatter. The first text block is the raw markdown. If it stops before the end of the note, its last line gives the offset for the next call. The second text block gives the mtime of the note: send it as expected_mtime when you read the next page and when you change the note. Use get_note_metadata instead if you only need title, tags, properties, or stats.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

fn create_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop(
            "string",
            "Vault-relative path for the new note. Must end in .md (e.g. 'projects/new-idea.md'). Parent directories are created automatically.",
        ),
    );
    properties.insert("content".into(), prop("string", "Initial markdown content (including any frontmatter)"));
    properties.insert(
        "overwrite".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "boolean".into(),
            description: Some("Optional. If true, replace the note when one already exists at the path instead of failing (default: false).".into()),
            enum_values: None,
            default: Some(Value::Bool(false)),
        },
    );

    properties.insert("expected_mtime".into(), expected_mtime_prop());

    ToolDefinition {
        name: "create_note".into(),
        mutating: true,
        description: "Create a new note. Fails with a conflict error if a note already exists at the given path, unless overwrite is true. An overwrite keeps the old text in the trash of the app for 7 days. Use update_note or edit_note to modify existing notes. Returns the created (or overwritten) path on success.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into(), "content".into()],
        },
    }
}

fn update_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path to the note (e.g. 'folder/note.md')"),
    );
    properties.insert(
        "content".into(),
        prop("string", "New markdown content (replaces entire file, including frontmatter)"),
    );

    properties.insert("expected_mtime".into(), expected_mtime_prop());

    ToolDefinition {
        name: "update_note".into(),
        mutating: true,
        description: "Replace the full content of an existing note. If read_note gave you only a part of the note, read the rest first or use edit_note: text that you do not send is removed. Fails if the note does not exist — use create_note for new notes. The old text stays in the trash of the app for 7 days. Returns the updated path and the new mtime.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into(), "content".into()],
        },
    }
}

fn edit_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path to the note (e.g. 'folder/note.md')"),
    );
    properties.insert(
        "old_string".into(),
        prop("string", "The exact text to replace. Must match a unique occurrence in the note unless replace_all is true."),
    );
    properties.insert(
        "new_string".into(),
        prop("string", "The text to replace old_string with. Must differ from old_string."),
    );
    properties.insert(
        "replace_all".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "boolean".into(),
            description: Some("Optional. Replace every occurrence of old_string instead of requiring a unique match (default: false).".into()),
            enum_values: None,
            default: Some(Value::Bool(false)),
        },
    );

    let mut operation = prop("object", "Typed proposal-only edit; no files change until the user accepts it. Use instead of old_string/new_string. Missing base_revision and hunk_id are filled from the current note.");
    operation.schema.insert("anyOf".into(), crate::features::notes::edit_operation::operation_schema());
    properties.insert("operation".into(), operation);

    properties.insert("expected_mtime".into(), expected_mtime_prop());

    ToolDefinition {
        name: "edit_note".into(),
        mutating: true,
        description: "Make a targeted edit to an existing note by replacing old_string with new_string. Fails if old_string is not found, or if it matches more than once and replace_all is not set. Prefer this over update_note when changing part of a note. The old text stays in the trash of the app for 7 days. Returns the path, the number of replacements and the new mtime.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

/// Only the native agent loop turns a proposal into a review item, so other
/// callers do not get the typed operation.
pub(crate) fn without_typed_operation(mut defs: Vec<ToolDefinition>) -> Vec<ToolDefinition> {
    for def in defs.iter_mut().filter(|def| def.name == "edit_note") {
        def.input_schema.properties.remove("operation");
    }
    defs
}

/// The tools whose result is the text of a note.
pub(crate) const PAGED_READS: [&str; 2] = ["read_note", "read_note_version"];

/// A long note must not fill the context of an agent that sets no limit. A
/// plugin call does not come through here, because a plugin can write back the
/// text that it read.
pub(crate) fn with_default_page(name: &str, arguments: Option<&Value>) -> Option<Value> {
    let mut arguments = arguments.cloned();
    if let Some(Value::Object(fields)) = arguments.as_mut().filter(|_| PAGED_READS.contains(&name)) {
        let limit = fields.entry("limit").or_insert(Value::Null);
        if limit.is_null() || limit.as_u64() == Some(0) {
            *limit = READ_NOTE_MAX_CHARS.into();
        }
    }
    arguments
}

pub(crate) fn refuse_typed_operation(name: &str, arguments: Option<&Value>) -> Option<ToolResult> {
    let typed = arguments
        .and_then(|arguments| arguments.get("operation"))
        .is_some_and(|operation| !operation.is_null());
    (name == "edit_note" && typed).then(|| {
        ToolResult::error(
            "edit_note does not accept operation from this client: no proposal was made and no file changed. Use old_string and new_string.".into(),
        )
    })
}

fn delete_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path to the note to delete (e.g. 'folder/note.md')"),
    );

    ToolDefinition {
        name: "delete_note".into(),
        mutating: true,
        description: "Move a note from the vault to the trash of the app, which keeps it for 7 days. Fails if the note does not exist. Returns the deleted path on success.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

fn handle_list_notes(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: shared_ops::ListNotesArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let limit = args.limit.unwrap_or(200).min(500);
    let offset = args.offset.unwrap_or(0);

    match shared_ops::list_notes(app, &args.vault_id, args.folder.as_deref(), limit, offset) {
        Ok(paginated) => {
            let lines: Vec<String> = paginated
                .items
                .iter()
                .map(|n| format!("{}\t{}", n.path, n.title))
                .collect();
            let end = (offset + paginated.items.len()).min(paginated.total);
            let mut output = lines.join("\n");
            output.push_str(&format!(
                "\n(showing {}-{} of {})",
                if paginated.items.is_empty() {
                    0
                } else {
                    offset + 1
                },
                end,
                paginated.total
            ));
            ToolResult::text(output)
        }
        Err(e) => op_err_to_tool_result(e),
    }
}

fn handle_read_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: ReadNoteArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match shared_ops::read_note(app, &args.vault_id, &args.path) {
        Ok(note) => read_result(&note, &args),
        Err(e) => op_err_to_tool_result(e),
    }
}

pub(crate) fn read_result(note: &NoteText, args: &ReadNoteArgs) -> ToolResult {
    let offset = args.offset.unwrap_or(0);
    let mut page = note_page_result("read_note", &note.content, offset, args.limit);
    if offset == 0 || args.expected_mtime == Some(note.mtime_ms) {
        return with_mtime(page, note.mtime_ms);
    }
    let notice = if args.expected_mtime.is_some() {
        "[The note changed after you read its first page, so this page gives no mtime. Read the note again from offset 0 before you replace it.]"
    } else {
        "[This page gives no mtime. To get it, send the mtime of the first page as expected_mtime.]"
    };
    page.content.push(ContentBlock::Text { text: notice.into() });
    page
}

const MTIME_MARK: &str = "[mtime=";

/// A separate block, so that the time does not become part of the note text.
pub(crate) fn with_mtime(mut result: ToolResult, mtime_ms: i64) -> ToolResult {
    if !result.is_error {
        result.content.push(ContentBlock::Text {
            text: format!("{MTIME_MARK}{mtime_ms}. Send it as expected_mtime when you read the next page of this note and when you change it.]"),
        });
    }
    result
}

/// The time that `with_mtime` put in a result.
pub(crate) fn shown_mtime(result: &ToolResult) -> Option<i64> {
    result.content.iter().skip(1).find_map(|ContentBlock::Text { text }| {
        text.strip_prefix(MTIME_MARK)?.split('.').next()?.parse().ok()
    })
}

pub(crate) fn note_page_result(tool: &str, content: &str, offset: usize, limit: Option<usize>) -> ToolResult {
    let total = content.chars().count();
    if offset > 0 && offset >= total {
        return ToolResult::error(format!(
            "offset {offset} is not in the note. The note has {total} characters."
        ));
    }
    let start = content
        .char_indices()
        .nth(offset)
        .map_or(content.len(), |(index, _)| index);
    ToolResult::text(page_note(tool, &content[start..], offset, limit).text)
}

pub(crate) struct NotePage {
    pub text: String,
    /// The offset after the last character of the page.
    pub end: usize,
    pub total: usize,
}

/// `rest` is the note from `offset` to its end. A limit of 0 is no limit.
pub(crate) fn page_note(tool: &str, rest: &str, offset: usize, limit: Option<usize>) -> NotePage {
    let length = rest.chars().count();
    let total = offset + length;
    let taken = limit.filter(|limit| *limit > 0).unwrap_or(length).min(length);
    let end = offset + taken;
    let mut text: String = rest.chars().take(taken).collect();
    if end < total {
        text.push_str(&format!(
            "\n…[characters {offset}-{end} of {total}. Call {tool} with offset {end} to read on.]"
        ));
    }
    NotePage { text, end, total }
}

fn handle_create_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: shared_ops::CreateNoteArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match shared_ops::create_note(app, &args) {
        Ok(CreateResult::Created(meta)) => {
            ToolResult::text(format!("Created: {} (mtime={})", meta.path, meta.mtime_ms))
        },
        Ok(CreateResult::Overwritten { path, mtime_ms }) => {
            ToolResult::text(format!("Overwritten: {} (mtime={})", path, mtime_ms))
        }
        Err(e) => op_err_to_tool_result(e),
    }
}

fn handle_update_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: shared_ops::WriteNoteArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match shared_ops::write_note(app, &args) {
        Ok(mtime_ms) => ToolResult::text(format!("Updated: {} (mtime={})", args.path, mtime_ms)),
        Err(e) => op_err_to_tool_result(e),
    }
}

fn handle_edit_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: EditNoteArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let vault_id = match shared_ops::resolve_vault_id(app, args.vault_id) {
        Ok(v) => v,
        Err(e) => return op_err_to_tool_result(e),
    };

    if let Some(operation) = args.operation {
        if !args.old_string.is_empty() || !args.new_string.is_empty() || args.replace_all {
            return ToolResult::error("typed operations cannot be combined with find/replace arguments".into());
        }
        let content = match shared_ops::read_note(app, &vault_id, &args.path).and_then(|note| {
            shared_ops::ensure_unchanged(&args.path, args.expected_mtime, note.mtime_ms)?;
            Ok(note.content)
        }) {
            Ok(content) => content,
            Err(error) => return op_err_to_tool_result(error),
        };
        return match crate::features::notes::edit_operation::prepare_native_proposal(vault_id, args.path, content, vec![operation]) {
            Ok(proposal) => {
                let mut result = ToolResult::text("Edits proposed for review; no files changed.".into());
                result.proposals.push(proposal);
                result
            }
            Err(error) => ToolResult::error(error),
        };
    }

    match shared_ops::edit_note(
        app,
        &vault_id,
        &shared_ops::NoteEdit {
            path: &args.path,
            old_string: &args.old_string,
            new_string: &args.new_string,
            replace_all: args.replace_all,
            expected_mtime: args.expected_mtime,
        },
    ) {
        Ok(edit) => {
            let mut result = ToolResult::text(format!(
                "Edited: {} ({} replacement(s), mtime={})",
                args.path, edit.replacements, edit.mtime_ms
            ));
            result.edit_operations = edit.operations;
            result
        }
        Err(e) => op_err_to_tool_result(e),
    }
}

fn handle_delete_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: shared_ops::VaultPathArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match shared_ops::delete_note(app, &args.vault_id, &args.path) {
        Ok(()) => ToolResult::text(format!("Deleted: {}", args.path)),
        Err(e) => op_err_to_tool_result(e),
    }
}

fn append_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path of the note to append to"),
    );
    properties.insert(
        "content".into(),
        prop("string", "Content to append at the end of the note"),
    );

    properties.insert("expected_mtime".into(), expected_mtime_prop());

    ToolDefinition {
        name: "append_note".into(),
        mutating: true,
        description: "Append content to the end of an existing note. Use this to add new sections, paragraphs, or entries without overwriting existing content.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into(), "content".into()],
        },
    }
}

fn prepend_note_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path of the note to prepend to"),
    );
    properties.insert(
        "content".into(),
        prop("string", "Content to insert after frontmatter (or at the start if no frontmatter)"),
    );

    properties.insert("expected_mtime".into(), expected_mtime_prop());

    ToolDefinition {
        name: "prepend_note".into(),
        mutating: true,
        description: "Insert content at the beginning of a note, after any YAML frontmatter. Use this to add content to the top of a note without disturbing metadata.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into(), "content".into()],
        },
    }
}

fn handle_append_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: NoteContentArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let vault_id = match shared_ops::resolve_vault_id(app, args.vault_id) {
        Ok(v) => v,
        Err(e) => return op_err_to_tool_result(e),
    };

    match shared_ops::append_to_note(app, &vault_id, &args.path, &args.content, args.expected_mtime) {
        Ok(mtime_ms) => ToolResult::text(format!("Appended to: {} (mtime={})", args.path, mtime_ms)),
        Err(e) => op_err_to_tool_result(e),
    }
}

fn handle_prepend_note(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: NoteContentArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let vault_id = match shared_ops::resolve_vault_id(app, args.vault_id) {
        Ok(v) => v,
        Err(e) => return op_err_to_tool_result(e),
    };

    match shared_ops::prepend_to_note(app, &vault_id, &args.path, &args.content, args.expected_mtime) {
        Ok(mtime_ms) => ToolResult::text(format!("Prepended to: {} (mtime={})", args.path, mtime_ms)),
        Err(e) => op_err_to_tool_result(e),
    }
}

fn ensure_frontmatter_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert(
        "vault_id".into(),
        prop("string", VAULT_ID_OPTIONAL_DESC),
    );
    properties.insert(
        "path".into(),
        prop("string", "Vault-relative path of the note to ensure frontmatter for"),
    );

    ToolDefinition {
        name: "ensure_frontmatter".into(),
        mutating: true,
        description: "Add title and date_created frontmatter to a note if it doesn't already have any. Idempotent: no-op if frontmatter exists.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

fn handle_ensure_frontmatter(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: shared_ops::VaultPathArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match shared_ops::ensure_frontmatter(app, &args.vault_id, &args.path) {
        Ok(()) => ToolResult::text(format!("Frontmatter ensured: {}", args.path)),
        Err(e) => op_err_to_tool_result(e),
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct ListMemoriesArgs {
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct SaveMemoryArgs {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub source_session: Option<String>,
}

fn list_memories_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "limit".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "integer".into(),
            description: Some("Optional. Maximum number of memories to return (default: 50, max: 200)".into()),
            enum_values: None,
            default: Some(Value::Number(MEMORY_LIST_DEFAULT.into())),
        },
    );

    ToolDefinition {
        name: "list_memories".into(),
        mutating: false,
        description: "List the memories saved for this vault: every note with `memory: true` frontmatter, wherever it lives, newest first. Returns tab-separated lines of path, title, and modification time in ms since the epoch. Use read_note to read one in full.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec![],
        },
    }
}

fn save_memory_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "title".into(),
        prop("string", "Short, stable name for the memory. Saving again with the same title updates that memory instead of creating another."),
    );
    properties.insert(
        "body".into(),
        prop("string", "The fact to remember, as markdown."),
    );
    properties.insert(
        "source_session".into(),
        prop("string", "Optional. Session ID this memory came from; saved as a [[◈ ID]] link. Supply the ID, not wiki markup."),
    );

    ToolDefinition {
        name: "save_memory".into(),
        mutating: true,
        description: "Remember a durable fact for future sessions by writing a note with `memory: true` frontmatter into the vault's memory folder. A memory with the same title is updated in place. Returns the saved path.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["title".into(), "body".into()],
        },
    }
}

pub(crate) fn memory_query(limit: usize) -> BaseQuery {
    BaseQuery {
        filters: vec![BaseFilter {
            property: MEMORY_PROPERTY.into(),
            operator: "eq".into(),
            value: "true".into(),
        }],
        sort: vec![BaseSort {
            property: "mtime_ms".into(),
            descending: true,
        }],
        limit,
        offset: 0,
    }
}

pub(crate) fn memory_folder_from_setting(editor_settings: Option<&Value>) -> String {
    editor_settings
        .and_then(|settings| settings.get("memory_folder"))
        .and_then(Value::as_str)
        .map(|folder| folder.trim().trim_matches('/').to_string())
        .filter(|folder| !folder.is_empty())
        .unwrap_or_else(|| DEFAULT_MEMORY_FOLDER.to_string())
}

fn memory_folder(app: &AppHandle, vault_id: &str) -> String {
    let setting = get_vault_setting_value(app, vault_id, "editor")
        .ok()
        .flatten();
    memory_folder_from_setting(setting.as_ref())
}

pub(crate) fn memory_slug(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut prev_dash = false;
    for ch in title.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

pub(crate) fn memory_note_path(folder: &str, title: &str) -> String {
    let slug = memory_slug(title);
    let name = if slug.is_empty() { "memory" } else { slug.as_str() };
    format!("{}/{}.md", folder.trim_matches('/'), name)
}

pub(crate) fn render_memory_note(title: &str, body: &str, source_session: Option<&str>) -> Result<String, String> {
    let source_session = source_session.map(str::trim).filter(|s| !s.is_empty());
    if source_session.is_some_and(|session| session.starts_with('◈') || session.chars().any(|c| c.is_control() || matches!(c, '[' | ']' | '|'))) {
        return Err("source_session must be a session ID without wiki markup or control characters".into());
    }
    let mut out = String::new();
    out.push_str("---\n");
    out.push_str(&format!("{MEMORY_PROPERTY}: true\n"));
    out.push_str(&format!("title: {}\n", yaml_quote(title)));
    if let Some(session) = source_session {
        out.push_str(&format!("source_session: {}\n", yaml_quote(&format!("[[◈ {session}]]"))));
    }
    out.push_str("---\n\n");
    out.push_str(body.trim_end());
    out.push('\n');
    Ok(out)
}

pub(crate) fn memory_title(row: &BaseNoteRow) -> String {
    row.properties
        .get("title")
        .map(|property| property.value.clone())
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| row.note.title.clone())
}

pub(crate) fn find_memory_by_title<'a>(rows: &'a [BaseNoteRow], title: &str) -> Option<&'a BaseNoteRow> {
    let wanted = title.trim().to_lowercase();
    rows.iter()
        .find(|row| memory_title(row).trim().to_lowercase() == wanted)
}

pub(crate) fn format_memory_lines(rows: &[BaseNoteRow]) -> String {
    rows.iter()
        .map(|row| format!("{}\t{}\t{}", row.note.path, memory_title(row), row.note.mtime_ms))
        .collect::<Vec<_>>()
        .join("\n")
}

fn query_memories(app: &AppHandle, vault_id: &str, limit: usize) -> Result<BaseQueryResults, String> {
    search_service::with_read_conn(app, vault_id, |conn| {
        search_db::query_bases(conn, memory_query(limit))
    })
}

fn handle_list_memories(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: ListMemoriesArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let vault_id = match shared_ops::resolve_vault_id(app, args.vault_id) {
        Ok(v) => v,
        Err(e) => return op_err_to_tool_result(e),
    };
    let limit = args.limit.unwrap_or(MEMORY_LIST_DEFAULT).min(MEMORY_LIST_MAX);

    match query_memories(app, &vault_id, limit) {
        Ok(results) if results.rows.is_empty() => ToolResult::text("No memories saved yet.".into()),
        Ok(results) => ToolResult::text(format!(
            "{} memories (of {} total)\n{}",
            results.rows.len(),
            results.total,
            format_memory_lines(&results.rows)
        )),
        Err(e) => ToolResult::error(e),
    }
}

pub(crate) fn verify_memory_target(path: &str, content: &str, title: &str) -> Result<(), OpError> {
    let conflict = || OpError::Conflict(format!("{} is not a verified memory with the same title", path));
    let mut lines = content.lines();
    if lines.next() != Some("---") {
        return Err(conflict());
    }
    let mut memory = false;
    let mut found_title = None;
    let mut closed = false;
    for line in lines {
        if line == "---" {
            closed = true;
            break;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        // Index extraction is intentionally permissive; it is not proof of file identity.
        if line.starts_with(char::is_whitespace) {
            return Err(conflict());
        }
        let (key, value) = line.split_once(':').ok_or_else(conflict)?;
        let key = key.trim();
        if key.is_empty() || !key.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-') {
            return Err(conflict());
        }
        let value = value.trim();
        let decoded = if value.starts_with('"') {
            serde_json::from_str::<String>(value).map_err(|_| conflict())?
        } else if !value.is_empty() && value.chars().all(|ch| ch.is_alphanumeric() || " -_./".contains(ch)) {
            value.to_string()
        } else {
            return Err(conflict());
        };
        match key {
            "memory" => {
                if memory || value != "true" {
                    return Err(conflict());
                }
                memory = true;
            }
            "title" => {
                if found_title.is_some() {
                    return Err(conflict());
                }
                found_title = Some(decoded);
            }
            _ => {}
        }
    }
    let actual_title = found_title.or_else(|| {
        Path::new(path).file_stem().and_then(|stem| stem.to_str()).map(str::to_string)
    });
    if closed && memory && actual_title.is_some_and(|actual| actual.trim().to_lowercase() == title.trim().to_lowercase()) {
        Ok(())
    } else {
        Err(conflict())
    }
}

fn handle_save_memory(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: SaveMemoryArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };
    let title = args.title.trim();
    if title.is_empty() {
        return ToolResult::error("title must not be empty".into());
    }

    let content = match render_memory_note(title, &args.body, args.source_session.as_deref()) {
        Ok(content) => content,
        Err(error) => return ToolResult::error(error),
    };

    let vault_id = match shared_ops::resolve_vault_id(app, args.vault_id) {
        Ok(v) => v,
        Err(e) => return op_err_to_tool_result(e),
    };

    let results = match query_memories(app, &vault_id, MEMORY_LOOKUP_LIMIT) {
        Ok(results) => results,
        Err(error) => return ToolResult::error(error),
    };
    let existing = find_memory_by_title(&results.rows, title).map(|row| row.note.path.clone());
    let path = existing.clone().unwrap_or_else(|| memory_note_path(&memory_folder(app, &vault_id), title));

    let replaced = shared_ops::replace_note(app, &vault_id, &path, &content, |current| {
        verify_memory_target(&path, current, title)
    });
    let written = match replaced {
        Ok(_) => Ok((path, true)),
        Err(OpError::NotFound(_)) if existing.is_none() => shared_ops::create_note(
            app,
            &shared_ops::CreateNoteArgs {
                vault_id: vault_id.clone(),
                path,
                content,
                overwrite: false,
                expected_mtime: None,
            },
        )
        .map(|result| match result {
            CreateResult::Created(meta) => (meta.path, false),
            CreateResult::Overwritten { path, .. } => (path, true),
        }),
        Err(error) => Err(error),
    };

    match written {
        Ok((path, updated)) => {
            let verb = if updated { "Updated memory" } else { "Saved memory" };
            ToolResult::text(format!("{}: {}", verb, path))
        }
        Err(e) => op_err_to_tool_result(e),
    }
}
