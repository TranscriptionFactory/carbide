use serde_json::{json, Value};

use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::mcp::router::McpRouter;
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
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}

fn catalog() -> Value {
    json!({"tools":[
        {"name":"canvas_read","description":"Read the watched JSON Canvas.","inputSchema":{
            "type":"object","properties":{},"additionalProperties":false
        }},
        {"name":"canvas_apply","description":"Apply an ordered batch atomically. Use stable card and edge IDs. Omit coordinates for automatic placement. Success returns ordered results (op, id, status: created/updated/removed/unchanged); card removal includes removedEdgeIds.","inputSchema":{
            "type":"object","additionalProperties":false,"required":["operations"],"properties":{
                "operations":{"type":"array","items":{"oneOf":[
                    operation_schema("add", &["text"]), operation_schema("update", &["text"]),
                    operation_schema("remove", &[]), operation_schema("connect", &["fromNode","toNode"]),
                    operation_schema("disconnect", &[])
                ]}}
            }
        }}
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
                result["protocolVersion"] = json!("2025-03-26");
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
            let result = blocking("watched_board_call", move || {
                board.call(
                    &token,
                    &call.name,
                    call.arguments.unwrap_or_else(|| json!({})),
                )
            })
            .await;
            let (text, failed) = match result {
                Ok(value) => (value.to_string(), false),
                Err(message) => (message, true),
            };
            json!({"content":[{"type":"text","text":text}],"isError":failed})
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
