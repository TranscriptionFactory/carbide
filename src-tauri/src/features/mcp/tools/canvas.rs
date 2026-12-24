use serde_json::{json, Value};

use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::mcp::router::{unknown_tool, McpRouter};
use crate::features::mcp::types::{
    method, JsonRpcError, JsonRpcRequest, JsonRpcResponse, ToolCallParams, INVALID_PARAMS,
    METHOD_NOT_FOUND,
};
use crate::shared::blocking::blocking;

fn operation_schema(op: &str, fields: &[&str]) -> Value {
    let mut properties = json!({"op": {"const": op}, "id": {"type":"string","minLength":1}});
    let mut required = vec!["op", "id"];
    for &field in fields {
        properties[field] = json!({"type":"string"});
        required.push(field);
    }
    if op == "add" {
        for coordinate in ["x", "y"] {
            properties[coordinate] =
                json!({"type":"number","description":"Supply both coordinates or neither."});
        }
    }
    if op == "connect" {
        properties["label"] = json!({"type":"string","description":"Omit to preserve an existing label. An explicit label must match on replay."});
    }
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}

fn is_board_tool(name: &str) -> bool {
    catalog()["tools"]
        .as_array()
        .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name))
}

fn catalog() -> Value {
    json!({"tools":[
        {"name":"canvas_read","description":"Read the watched JSON Canvas. The first text block is the full document; the second contains displayName, boardId and revision.","inputSchema":{
            "type":"object","properties":{},"additionalProperties":false
        },"annotations":{"readOnlyHint":true,"destructiveHint":false}},
        {"name":"canvas_apply","description":"Apply an ordered batch atomically. Use stable card and edge IDs. Omit coordinates for automatic placement. Success returns the resulting revision and ordered results (op, id, status: created/updated/removed/unchanged); card removal includes removedEdgeIds.","inputSchema":{
            "type":"object","additionalProperties":false,"required":["operations"],"properties":{
                "expectedBoardId":{"type":"string","description":"Apply only to this share."},
                "expectedRevision":{"type":"string","description":"Apply only if the current file bytes match this revision."},
                "operations":{"type":"array","items":{"oneOf":[
                    operation_schema("add", &["text"]), operation_schema("update", &["text"]),
                    operation_schema("remove", &[]), operation_schema("connect", &["fromNode","toNode"]),
                    operation_schema("disconnect", &[])
                ]}}
            }
        },"annotations":{"readOnlyHint":false,"destructiveHint":true}}
    ]})
}

pub async fn handle(
    board: WatchedBoard,
    token: String,
    request: &JsonRpcRequest,
) -> Option<JsonRpcResponse> {
    let id = request.id.clone();
    if let Err(error) = request.validate() {
        return Some(JsonRpcResponse::error(id, error));
    }
    if request.is_notification() {
        return None;
    }
    let result = match request.method.as_str() {
        method::INITIALIZE => {
            let mut response = McpRouter::new().handle_request(request)?;
            if let Some(result) = response.result.as_mut() {
                result["capabilities"] = json!({"tools":{}});
            }
            return Some(response);
        }
        method::PING => json!({}),
        method::TOOLS_LIST => catalog(),
        method::TOOLS_CALL => {
            let params = request.params.clone().unwrap_or(Value::Null);
            let Ok(call) = serde_json::from_value::<ToolCallParams>(params) else {
                return Some(JsonRpcResponse::error(
                    id,
                    JsonRpcError {
                        code: INVALID_PARAMS,
                        message: "Expected tool name and arguments".into(),
                        data: None,
                    },
                ));
            };
            if !is_board_tool(&call.name) {
                return Some(JsonRpcResponse::error(id, unknown_tool(&call.name)));
            }
            let result = blocking("watched_board_call", move || {
                board.call(
                    &token,
                    &call.name,
                    call.arguments.unwrap_or_else(|| json!({})),
                )
            })
            .await;
            match result {
                Ok(values) => {
                    json!({"content":values.into_iter().map(|value| json!({"type":"text","text":value.to_string()})).collect::<Vec<_>>(),"isError":false})
                }
                Err(message) => json!({"content":[{"type":"text","text":message}],"isError":true}),
            }
        }
        _ => {
            return Some(JsonRpcResponse::error(
                id,
                JsonRpcError {
                    code: METHOD_NOT_FOUND,
                    message: "Method unavailable for watched boards".into(),
                    data: None,
                },
            ))
        }
    };
    Some(JsonRpcResponse::success(id, result))
}
