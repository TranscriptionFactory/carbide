pub mod canvas;
pub mod git;
pub mod graph;
pub mod metadata;
pub mod notes;
pub mod rag;
pub mod references;
pub mod search;
pub mod tasks;
pub mod vault;

use crate::features::mcp::shared_ops::OpError;
use crate::features::mcp::types::{PropertySchema, ToolResult};
use serde_json::Value;
use std::collections::HashMap;

pub fn parse_args<T: serde::de::DeserializeOwned>(
    arguments: Option<&Value>,
) -> Result<T, ToolResult> {
    let value = arguments.ok_or_else(|| ToolResult::error("Missing arguments".into()))?;
    serde_json::from_value(value.clone())
        .map_err(|e| ToolResult::error(format!("Invalid arguments: {}", e)))
}

pub fn prop(prop_type: &str, description: &str) -> PropertySchema {
    PropertySchema {
        schema: Default::default(),
        prop_type: prop_type.into(),
        description: Some(description.into()),
        enum_values: None,
        default: None,
    }
}

const LIST_PAGE_DEFAULT: usize = 200;
const LIST_PAGE_MAX: usize = 500;

pub(crate) fn add_page_properties(properties: &mut HashMap<String, PropertySchema>) {
    properties.insert(
        "limit".into(),
        PropertySchema {
            default: Some(LIST_PAGE_DEFAULT.into()),
            ..prop(
                "integer",
                &format!("Optional. Maximum number of entries to return (default: {LIST_PAGE_DEFAULT}, max: {LIST_PAGE_MAX}). A list that is cut ends with the offset for the next call."),
            )
        },
    );
    properties.insert(
        "offset".into(),
        PropertySchema {
            default: Some(0.into()),
            ..prop("integer", "Optional. Number of entries to skip (default: 0)")
        },
    );
}

/// The last line says how to read on when the page does not hold the full list.
pub(crate) fn list_page(
    tool: &str,
    entries: &[String],
    offset: Option<usize>,
    limit: Option<usize>,
) -> String {
    let total = entries.len();
    let start = offset.unwrap_or(0);
    if start > 0 && start >= total {
        return format!("(no entries from offset {start}: the list has {total})");
    }
    let limit = limit
        .filter(|limit| *limit > 0)
        .unwrap_or(LIST_PAGE_DEFAULT)
        .min(LIST_PAGE_MAX);
    let end = (start + limit).min(total);
    let mut text = entries[start..end].join("\n");
    if end < total {
        text.push_str(&format!(
            "\n(showing {}-{end} of {total}. Call {tool} with offset {end} to read on.)",
            start + 1
        ));
    } else if start > 0 {
        text.push_str(&format!("\n(showing {}-{end} of {total})", start + 1));
    }
    text
}

pub fn op_err_to_tool_result(e: OpError) -> ToolResult {
    match e {
        OpError::NotFound(m)
        | OpError::BadRequest(m)
        | OpError::Conflict(m)
        | OpError::Internal(m) => ToolResult::error(m),
    }
}
