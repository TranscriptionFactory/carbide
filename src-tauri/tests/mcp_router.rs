use crate::features::mcp::resources::GUIDES;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::types::*;
use serde_json::json;

fn make_request(method: &str, params: Option<serde_json::Value>, id: i64) -> JsonRpcRequest {
    JsonRpcRequest {
        jsonrpc: "2.0".into(),
        method: method.into(),
        params,
        id: Some(JsonRpcId::Number(id)),
    }
}

fn make_notification(method: &str) -> JsonRpcRequest {
    JsonRpcRequest {
        jsonrpc: "2.0".into(),
        method: method.into(),
        params: None,
        id: None,
    }
}

#[test]
fn ping_returns_empty_object() {
    let mut router = McpRouter::new();
    let req = make_request("ping", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert!(resp.error.is_none());
    assert_eq!(resp.result.unwrap(), json!({}));
}

#[test]
fn unknown_method_returns_error() {
    let mut router = McpRouter::new();
    let req = make_request("nonexistent/method", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, METHOD_NOT_FOUND);
}

#[test]
fn notification_returns_none() {
    let mut router = McpRouter::new();
    let req = make_notification("notifications/initialized");
    let resp = router.handle_request(&req);
    assert!(resp.is_none());
}

#[test]
fn initialize_succeeds() {
    let mut router = McpRouter::new();
    let req = make_request(
        "initialize",
        Some(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "test-client", "version": "1.0" }
        })),
        1,
    );
    let resp = router.handle_request(&req).unwrap();
    assert!(resp.error.is_none());
    let result = resp.result.unwrap();
    assert_eq!(result["protocolVersion"], "2024-11-05");
    assert_eq!(result["serverInfo"]["name"], "carbide");
    assert!(result["capabilities"]["tools"].is_object());
}

#[test]
fn initialize_without_params_returns_error() {
    let mut router = McpRouter::new();
    let req = make_request("initialize", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, INVALID_PARAMS);
}

#[test]
fn tools_list_returns_note_tools() {
    let mut router = McpRouter::new();
    let req = make_request("tools/list", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert!(resp.error.is_none());
    let result = resp.result.unwrap();
    let tools = result["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 30);
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"list_notes"));
    assert!(names.contains(&"read_note"));
    assert!(names.contains(&"create_note"));
    assert!(names.contains(&"update_note"));
    assert!(names.contains(&"edit_note"));
    assert!(names.contains(&"delete_note"));
    assert!(names.contains(&"search_notes"));
    assert!(names.contains(&"reindex"));
    assert!(names.contains(&"get_note_metadata"));
    assert!(names.contains(&"list_vaults"));
    assert!(names.contains(&"get_backlinks"));
    assert!(names.contains(&"get_outgoing_links"));
    assert!(names.contains(&"list_properties"));
    assert!(names.contains(&"query_notes_by_property"));
    assert!(names.contains(&"list_references"));
    assert!(names.contains(&"search_references"));
    assert!(names.contains(&"git_status"));
    assert!(names.contains(&"git_log"));
    assert!(names.contains(&"rename_note"));
}

#[test]
fn tool_definitions_have_valid_schemas() {
    let mut router = McpRouter::new();
    let req = make_request("tools/list", None, 1);
    let resp = router.handle_request(&req).unwrap();
    let result = resp.result.unwrap();
    let tools = result["tools"].as_array().unwrap();
    for tool in tools {
        assert!(!tool["description"].as_str().unwrap().is_empty());
        assert_eq!(tool["inputSchema"]["type"], "object");
        let required = &tool["inputSchema"]["required"];
        assert!(
            required.is_array() || required.is_null(),
            "required should be array or absent for {}",
            tool["name"]
        );
    }
}

#[test]
fn tools_call_without_app_returns_no_context_error() {
    let mut router = McpRouter::new();
    let req = make_request(
        "tools/call",
        Some(json!({ "name": "list_notes", "arguments": { "vault_id": "test" } })),
        1,
    );
    let resp = router.handle_request(&req).unwrap();
    assert!(resp.error.is_none());
    let result = resp.result.unwrap();
    assert!(result["isError"].as_bool().unwrap());
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("No app context"));
}

#[test]
fn tools_call_unknown_tool_returns_a_protocol_error() {
    let mut router = McpRouter::new();
    let req = make_request("tools/call", Some(json!({ "name": "nonexistent_tool" })), 1);
    let error = router.handle_request(&req).unwrap().error.expect("an error");
    assert_eq!(error.code, INVALID_PARAMS);
    assert!(error.message.contains("nonexistent_tool"), "{}", error.message);
}

#[test]
fn tools_call_without_params_returns_error() {
    let mut router = McpRouter::new();
    let req = make_request("tools/call", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, INVALID_PARAMS);
}

#[test]
fn resources_list_advertises_the_help_guides() {
    let mut router = McpRouter::new();
    let req = make_request("resources/list", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert!(resp.error.is_none());

    let result = resp.result.unwrap();
    let resources = result["resources"].as_array().unwrap();
    assert_eq!(resources.len(), GUIDES.len());
    assert!(resources
        .iter()
        .any(|r| r["uri"] == "carbide://help/getting_started"));
    assert!(resources.iter().all(|r| r["mimeType"] == "text/markdown"));
}

#[test]
fn resources_read_without_params_returns_invalid_params() {
    let mut router = McpRouter::new();
    let req = make_request("resources/read", None, 1);
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, INVALID_PARAMS);
}

#[test]
fn resources_read_unknown_uri_returns_invalid_params() {
    let mut router = McpRouter::new();
    let req = make_request(
        "resources/read",
        Some(json!({ "uri": "carbide://help/../etc/passwd" })),
        1,
    );
    let resp = router.handle_request(&req).unwrap();
    let error = resp.error.as_ref().unwrap();
    assert_eq!(error.code, INVALID_PARAMS);
    assert!(error.message.starts_with("Resource not found"));
}

#[test]
fn resources_read_without_app_context_returns_internal_error() {
    let mut router = McpRouter::new();
    let req = make_request(
        "resources/read",
        Some(json!({ "uri": "carbide://help/getting_started" })),
        1,
    );
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, INTERNAL_ERROR);
}

#[test]
fn initialize_advertises_the_resources_capability() {
    let mut router = McpRouter::new();
    let req = make_request(
        "initialize",
        Some(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "test" }
        })),
        1,
    );
    let resp = router.handle_request(&req).unwrap();
    let result = resp.result.unwrap();
    assert_eq!(result["capabilities"]["resources"]["subscribe"], json!(false));
    assert_eq!(
        result["capabilities"]["resources"]["listChanged"],
        json!(false)
    );
}

#[test]
fn invalid_jsonrpc_version_returns_error() {
    let mut router = McpRouter::new();
    let req = JsonRpcRequest {
        jsonrpc: "1.0".into(),
        method: "ping".into(),
        params: None,
        id: Some(JsonRpcId::Number(1)),
    };
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.error.as_ref().unwrap().code, INVALID_REQUEST);
}

#[test]
fn response_id_matches_request_id() {
    let mut router = McpRouter::new();
    let req = make_request("ping", None, 42);
    let resp = router.handle_request(&req).unwrap();
    assert_eq!(resp.id, Some(JsonRpcId::Number(42)));
}

fn initialize_with(version: &str) -> serde_json::Value {
    let params = json!({
        "protocolVersion": version,
        "capabilities": {},
        "clientInfo": { "name": "test" }
    });
    let request = make_request("initialize", Some(params), 1);
    McpRouter::new().handle_request(&request).unwrap().result.unwrap()
}

#[test]
fn initialize_answers_with_the_version_that_the_client_asks_for() {
    for version in ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] {
        assert_eq!(initialize_with(version)["protocolVersion"], version);
    }
}

#[test]
fn initialize_answers_an_unknown_version_with_the_newest_one() {
    for version in ["2026-07-28", "1.0", ""] {
        assert_eq!(initialize_with(version)["protocolVersion"], "2025-11-25", "{version}");
    }
}
