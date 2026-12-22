use std::sync::Arc;

use serde_json::{json, Value};

use crate::features::ai::agent_stream::ToolSelector;
use crate::features::ai::permissions::SessionPolicy;
use crate::features::mcp::auth::TokenScope;
use crate::features::mcp::http::handle_scoped_request;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::types::{ContentBlock, JsonRpcRequest, ToolDefinition, ToolResult};

// A router with no app answers this for each call that it does dispatch.
const DISPATCHED: &str = "No app context available";

fn over_http(method: &str, params: Value) -> Value {
    let request: JsonRpcRequest =
        serde_json::from_value(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
            .expect("request");
    let session = TokenScope {
        selector: ToolSelector::Full,
        policy: Arc::new(SessionPolicy::always_on()),
        vault_id: Some("v".into()),
    };
    handle_scoped_request(&mut McpRouter::new(), &request, &session)
        .expect("response")
        .result
        .expect("result")
}

fn text(result: &ToolResult) -> &str {
    let ContentBlock::Text { text } = &result.content[0];
    text
}

fn call_edit_note(arguments: Value) -> ToolResult {
    let result = over_http("tools/call", json!({"name": "edit_note", "arguments": arguments}));
    serde_json::from_value(result).expect("tool result")
}

fn typed_edit() -> Value {
    json!({"path": "a.md", "operation": {"kind": "set_frontmatter", "key": "status", "value": "done"}})
}

fn edit_note_def(defs: Vec<ToolDefinition>) -> ToolDefinition {
    defs.into_iter()
        .find(|def| def.name == "edit_note")
        .expect("edit_note is defined")
}

#[test]
fn tool_list_over_http_offers_no_typed_operation() {
    let mut list = over_http("tools/list", json!({}));
    let tools = list["tools"].take();
    let edit_note = tools
        .as_array()
        .expect("tools")
        .iter()
        .find(|tool| tool["name"] == "edit_note")
        .expect("edit_note is listed");

    let properties = &edit_note["inputSchema"]["properties"];
    assert!(properties.get("operation").is_none(), "{properties}");
    for name in ["vault_id", "path", "old_string", "new_string", "replace_all"] {
        assert!(properties.get(name).is_some(), "{name}");
    }
}

#[test]
fn typed_operation_over_http_is_refused_before_the_tool_runs() {
    let result = call_edit_note(typed_edit());

    assert!(result.is_error);
    assert!(result.proposals.is_empty());
    let message = text(&result);
    assert!(message.contains("no proposal was made"), "{message}");
    assert!(message.contains("no file changed"), "{message}");
    assert!(message.contains("old_string"), "{message}");
}

#[test]
fn text_edit_over_http_with_a_session_token_reaches_the_tool() {
    for arguments in [
        json!({"path": "a.md", "old_string": "a", "new_string": "b"}),
        json!({"path": "a.md", "old_string": "a", "new_string": "b", "operation": null}),
    ] {
        assert_eq!(text(&call_edit_note(arguments)), DISPATCHED);
    }
}

#[test]
fn native_loop_keeps_the_typed_operation() {
    let router = McpRouter::new();

    let def = edit_note_def(router.tool_definitions_public());
    assert!(def.input_schema.properties.contains_key("operation"));

    let result = router.dispatch_tool_public("edit_note", Some(&typed_edit()));
    assert_eq!(text(&result), DISPATCHED);
}
