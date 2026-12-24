use serde_json::{json, Value};

use crate::features::ai::native_agent::READ_NOTE_MAX_CHARS;
use crate::features::mcp::router::{mcp_list_tool_definitions_inner, McpRouter};
use crate::features::mcp::shared_ops::{LinkRepair, NoteText};
use crate::features::mcp::tools::git::rename_reply;
use crate::features::mcp::tools::notes::{read_result, with_default_page, ReadNoteArgs};
use crate::features::mcp::types::{ContentBlock, JsonRpcId, JsonRpcRequest, ADDITIVE_TOOLS};

fn listed_over_http() -> Vec<Value> {
    let request = JsonRpcRequest {
        jsonrpc: "2.0".into(),
        method: "tools/list".into(),
        params: None,
        id: Some(JsonRpcId::Number(1)),
    };
    let response = McpRouter::new().handle_request(&request).expect("response");
    response.result.expect("result")["tools"].as_array().expect("tools").clone()
}

fn listed_for_plugins() -> Vec<Value> {
    mcp_list_tool_definitions_inner().expect("list").as_array().expect("tools").clone()
}

#[test]
fn each_listed_tool_has_the_standard_hints_and_keeps_the_mutating_field() {
    for tool in listed_over_http().iter().chain(&listed_for_plugins()) {
        let mutating = tool["mutating"].as_bool().expect("mutating");
        assert_eq!(tool["annotations"]["readOnlyHint"], json!(!mutating), "{tool}");
        assert!(tool["annotations"]["destructiveHint"].is_boolean(), "{tool}");
        assert!(tool["inputSchema"].is_object(), "{tool}");
    }
}

#[test]
fn a_tool_is_destructive_when_it_can_replace_or_remove_text() {
    let tools = listed_over_http();
    let destructive: Vec<&str> = tools
        .iter()
        .filter(|tool| tool["annotations"]["destructiveHint"] == json!(true))
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(
        destructive,
        ["create_note", "update_note", "edit_note", "delete_note", "save_memory", "rename_note"]
    );
    for name in ADDITIVE_TOOLS {
        let tool = tools.iter().find(|tool| tool["name"] == name).expect(name);
        assert_eq!(tool["mutating"], json!(true), "{name}");
    }
}

#[test]
fn no_tool_makes_the_agent_look_up_a_vault_id() {
    for tool in listed_over_http() {
        let required = tool["inputSchema"].get("required").cloned().unwrap_or(json!([]));
        assert!(!required.as_array().expect("list").contains(&json!("vault_id")), "{tool}");
    }
}

#[test]
fn a_call_with_no_vault_says_what_to_do_and_other_calls_go_on() {
    let router = McpRouter::new();
    for arguments in [None, Some(json!({"path": "a.md"})), Some(json!({"vault_id": " "}))] {
        let refusal = router.refuse_missing_vault("read_note", arguments.as_ref()).expect("refusal");
        let ContentBlock::Text { text } = &refusal.content[0];
        assert!(refusal.is_error && text.contains("open a vault"), "{text}");
    }
    let named = json!({"vault_id": "v", "path": "a.md"});
    assert!(router.refuse_missing_vault("read_note", Some(&named)).is_none());
    assert!(router.refuse_missing_vault("list_vaults", None).is_none());
}

fn read(note: &NoteText, arguments: Value) -> String {
    let arguments = with_default_page("read_note", Some(&arguments)).expect("arguments");
    let args: ReadNoteArgs = serde_json::from_value(arguments).expect("args");
    let ContentBlock::Text { text } = &read_result(note, &args).content[0];
    text.clone()
}

#[test]
fn a_read_with_no_limit_stops_and_says_how_to_read_on() {
    let note = NoteText { content: "é".repeat(READ_NOTE_MAX_CHARS + 5), mtime_ms: 1 };
    for limit in [Value::Null, json!(0)] {
        let page = read(&note, json!({"vault_id": "v", "path": "a.md", "limit": limit}));
        assert!(page.contains(&format!("with offset {READ_NOTE_MAX_CHARS} to read on")), "{limit}");
    }
    let rest = read(&note, json!({"vault_id": "v", "path": "a.md", "offset": READ_NOTE_MAX_CHARS}));
    assert_eq!(rest, "é".repeat(5));
}

#[test]
fn a_short_note_and_a_stated_limit_are_not_changed() {
    let long = NoteText { content: "a".repeat(READ_NOTE_MAX_CHARS + 5), mtime_ms: 1 };
    let full = read(&long, json!({"vault_id": "v", "path": "a.md", "limit": 90_000}));
    assert_eq!(full, long.content);
    let short = NoteText { content: "short".into(), mtime_ms: 1 };
    assert_eq!(read(&short, json!({"vault_id": "v", "path": "a.md"})), "short");
}

#[test]
fn only_the_reads_of_a_note_get_the_default_page() {
    let arguments = json!({"vault_id": "v"});
    let limit = |name| with_default_page(name, Some(&arguments)).expect("arguments")["limit"].clone();
    assert_eq!(limit("read_note_version"), json!(READ_NOTE_MAX_CHARS));
    assert_eq!(limit("list_notes"), Value::Null);
    assert!(with_default_page("read_note", None).is_none());
}

#[test]
fn a_rename_gives_the_promised_count_also_when_no_note_changed() {
    assert_eq!(
        rename_reply("a.md → b.md", &LinkRepair::default()),
        "Renamed: a.md → b.md. Updated links in 0 note(s)."
    );
}
