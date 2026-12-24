use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::features::mcp::shared_ops::VAULT_ID_OPTIONAL_DESC;
use crate::features::mcp::tools::{add_page_properties, list_page, parse_args, prop};
use crate::features::mcp::types::{InputSchema, PropertySchema, ToolDefinition, ToolResult};
use crate::features::search::db as search_db;
use crate::features::search::model::{BaseFilter, BaseQuery};
use crate::features::search::service as search_service;

pub fn tool_definitions() -> Vec<ToolDefinition> {
    vec![
        get_backlinks_def(),
        get_outgoing_links_def(),
        list_properties_def(),
        query_notes_by_property_def(),
    ]
}

pub fn dispatch(app: &AppHandle, name: &str, arguments: Option<&Value>) -> Option<ToolResult> {
    match name {
        "get_backlinks" => Some(handle_get_backlinks(app, arguments)),
        "get_outgoing_links" => Some(handle_get_outgoing_links(app, arguments)),
        "list_properties" => Some(handle_list_properties(app, arguments)),
        "query_notes_by_property" => Some(handle_query_notes_by_property(app, arguments)),
        _ => None,
    }
}

fn get_backlinks_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop(
            "string",
            "Vault-relative path to the note (e.g. 'folder/note.md')",
        ),
    );
    add_page_properties(&mut properties);

    ToolDefinition {
        name: "get_backlinks".into(),
        mutating: false,
        description: "Get all notes that link to the specified note (incoming links). Returns tab-separated lines of path and title. Use get_outgoing_links for the reverse direction.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

fn get_outgoing_links_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "path".into(),
        prop(
            "string",
            "Vault-relative path to the note (e.g. 'folder/note.md')",
        ),
    );
    add_page_properties(&mut properties);

    ToolDefinition {
        name: "get_outgoing_links".into(),
        mutating: false,
        description:
            "Get all notes that the specified note links to (outgoing links, resolved to existing notes only). Returns tab-separated lines of path and title. Use get_backlinks for the reverse direction."
                .into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["path".into()],
        },
    }
}

fn list_properties_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    add_page_properties(&mut properties);

    ToolDefinition {
        name: "list_properties".into(),
        mutating: false,
        description: "List all frontmatter property names across the vault with their inferred types, occurrence counts, and sample values. A sample that ends in … is cut. Use this to discover available property names before calling query_notes_by_property.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec![],
        },
    }
}

fn query_notes_by_property_def() -> ToolDefinition {
    let mut properties = HashMap::new();
    properties.insert("vault_id".into(), prop("string", VAULT_ID_OPTIONAL_DESC));
    properties.insert(
        "property".into(),
        prop("string", "Property name to filter on. Use list_properties to discover frontmatter names. Also accepts pseudo-properties: 'modified'/'accessed' (note mtime), 'created' (note ctime), 'tag'/'tags' (matches the note's tags), and 'content' (full-text body match)."),
    );
    properties.insert(
        "value".into(),
        prop(
            "string",
            "Optional. Value to compare against. Omit to check for property existence only. For date properties, supports 'now()' and relative offsets like 'now()-7d' or 'now()+1h' (units: s, m, h, d, w) which resolve against the current time.",
        ),
    );
    properties.insert(
        "operator".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "string".into(),
            description: Some("Optional. Comparison operator: eq (equal), neq (not equal), contains (substring match), gt (greater than), gte (greater or equal), lt (less than), lte (less or equal). Default: eq.".into()),
            enum_values: Some(vec![
                "eq".into(),
                "neq".into(),
                "contains".into(),
                "gt".into(),
                "gte".into(),
                "lt".into(),
                "lte".into(),
            ]),
            default: Some(Value::String("eq".into())),
        },
    );
    properties.insert(
        "limit".into(),
        PropertySchema {
        schema: Default::default(),
            prop_type: "integer".into(),
            description: Some("Optional. Maximum number of results to return (default: 50, max: 200)".into()),
            enum_values: None,
            default: Some(Value::Number(50.into())),
        },
    );

    ToolDefinition {
        name: "query_notes_by_property".into(),
        mutating: false,
        description: "Find notes matching a property filter. Filters on frontmatter properties, or on pseudo-properties: modified/accessed/created (timestamps, comparable with now()-style relative values), tag/tags, and content (full-text body match). Operators gt/gte/lt/lte compare numerically when both sides are numeric. Returns tab-separated lines of path, title, property values, and tags, with a result count header. Use list_properties first to discover available property names.".into(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties,
            required: vec!["property".into()],
        },
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct PathArgs {
    pub vault_id: String,
    pub path: String,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct VaultArgs {
    pub vault_id: String,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct QueryByPropertyArgs {
    pub vault_id: String,
    pub property: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub operator: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

fn handle_get_backlinks(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: PathArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match search_service::with_read_conn(app, &args.vault_id, |conn| {
        search_db::get_backlinks(conn, &args.path)
    }) {
        Ok(notes) => {
            if notes.is_empty() {
                return ToolResult::text("No backlinks found.".into());
            }
            let lines: Vec<String> = notes
                .iter()
                .map(|n| format!("{}\t{}", n.path, n.title))
                .collect();
            ToolResult::text(list_page("get_backlinks", &lines, args.offset, args.limit))
        }
        Err(e) => ToolResult::error(e),
    }
}

fn handle_get_outgoing_links(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: PathArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match search_service::with_read_conn(app, &args.vault_id, |conn| {
        search_db::get_outlinks(conn, &args.path)
    }) {
        Ok(notes) => {
            if notes.is_empty() {
                return ToolResult::text("No outgoing links found.".into());
            }
            let lines: Vec<String> = notes
                .iter()
                .map(|n| format!("{}\t{}", n.path, n.title))
                .collect();
            ToolResult::text(list_page("get_outgoing_links", &lines, args.offset, args.limit))
        }
        Err(e) => ToolResult::error(e),
    }
}

fn handle_list_properties(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: VaultArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match search_service::with_read_conn(app, &args.vault_id, |conn| {
        search_db::list_all_properties(conn)
    }) {
        Ok(props) => {
            if props.is_empty() {
                return ToolResult::text("No properties found.".into());
            }
            let lines: Vec<String> = props
                .iter()
                .map(|p| {
                    let values_str = match p.unique_values.as_deref() {
                        None | Some([]) => String::new(),
                        Some(values) => {
                            let samples: Vec<String> =
                                values.iter().map(|value| sample_value(value)).collect();
                            format!("\n  values: {}", samples.join(", "))
                        }
                    };
                    format!(
                        "{} ({})\t{} notes{}",
                        p.name, p.property_type, p.count, values_str
                    )
                })
                .collect();
            ToolResult::text(list_page("list_properties", &lines, args.offset, args.limit))
        }
        Err(e) => ToolResult::error(e),
    }
}

const SAMPLE_VALUE_CHARS: usize = 100;

fn sample_value(value: &str) -> String {
    match value.char_indices().nth(SAMPLE_VALUE_CHARS) {
        Some((end, _)) => format!("{}…", &value[..end]),
        None => value.to_string(),
    }
}

pub(crate) fn property_query(args: QueryByPropertyArgs) -> BaseQuery {
    let (operator, value) = match args.value {
        Some(value) => (args.operator.unwrap_or_else(|| "eq".into()), value),
        None => ("exists".into(), String::new()),
    };

    BaseQuery {
        filters: vec![BaseFilter {
            property: args.property,
            operator,
            value,
        }],
        sort: vec![],
        limit: args.limit.unwrap_or(50).min(200),
        offset: 0,
    }
}

fn handle_query_notes_by_property(app: &AppHandle, arguments: Option<&Value>) -> ToolResult {
    let args: QueryByPropertyArgs = match parse_args(arguments) {
        Ok(a) => a,
        Err(e) => return e,
    };

    let vault_id = args.vault_id.clone();

    match search_service::with_read_conn(app, &vault_id, |conn| {
        search_db::query_bases(conn, property_query(args))
    }) {
        Ok(results) => {
            if results.rows.is_empty() {
                return ToolResult::text("No matching notes found.".into());
            }
            let lines: Vec<String> = results
                .rows
                .iter()
                .map(|row| {
                    let props_str: Vec<String> = row
                        .properties
                        .iter()
                        .map(|(k, v)| format!("{}={}", k, v.value))
                        .collect();
                    let tags_str = if row.tags.is_empty() {
                        String::new()
                    } else {
                        format!("\ttags: {}", row.tags.join(", "))
                    };
                    format!(
                        "{}\t{}\t{{{}}}{}",
                        row.note.path,
                        row.note.title,
                        props_str.join(", "),
                        tags_str
                    )
                })
                .collect();
            ToolResult::text(format!(
                "{} results (of {} total)\n{}",
                results.rows.len(),
                results.total,
                lines.join("\n")
            ))
        }
        Err(e) => ToolResult::error(e),
    }
}
