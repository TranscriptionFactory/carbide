use agent_client_protocol::schema::v1::SessionUpdate;
use serde_json::{json, Value};

use crate::features::ai::acp::TurnTranslator;
use crate::features::ai::agent_stream::{
    summarize_json, AgentEvent, ToolCallStatus, ToolContent, ToolKind, ToolLocation,
};
use crate::features::ai::harness::MutatingToolSet;
use crate::features::mcp::types::{InputSchema, ToolDefinition};

fn tool(name: &str, mutating: bool) -> ToolDefinition {
    ToolDefinition {
        name: name.to_string(),
        description: String::new(),
        mutating,
        input_schema: InputSchema {
            schema_type: "object".to_string(),
            properties: Default::default(),
            required: Vec::new(),
        },
    }
}

fn translator() -> TurnTranslator {
    TurnTranslator::new(MutatingToolSet::from_catalog(&[
        tool("notes_read", false),
        tool("notes_write", true),
    ]))
}

fn update(value: Value) -> SessionUpdate {
    serde_json::from_value(value).expect("fixture should deserialize as a SessionUpdate")
}

#[test]
fn message_chunk_becomes_text() {
    let events = translator().on_update(&update(json!({
        "sessionUpdate": "agent_message_chunk",
        "content": { "type": "text", "text": "hello" }
    })));

    assert_eq!(
        events,
        vec![AgentEvent::Text {
            delta: "hello".to_string()
        }]
    );
}

#[test]
fn thought_chunk_becomes_reasoning() {
    let events = translator().on_update(&update(json!({
        "sessionUpdate": "agent_thought_chunk",
        "content": { "type": "text", "text": "thinking" }
    })));

    assert_eq!(
        events,
        vec![AgentEvent::Reasoning {
            delta: "thinking".to_string()
        }]
    );
}

#[test]
fn tool_call_carries_kind_locations_and_input_paths() {
    let events = translator().on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-1",
        "title": "Read note",
        "kind": "read",
        "status": "pending",
        "locations": [{ "path": "/vault/a.md", "line": 12 }],
        "rawInput": { "file_path": "/vault/b.md" }
    })));

    let AgentEvent::ToolStart {
        id,
        name,
        kind,
        input_summary,
        paths,
        mutating,
        locations,
    } = events.into_iter().next().expect("a tool_start event")
    else {
        panic!("expected a tool_start event");
    };

    assert_eq!(id, "call-1");
    assert_eq!(name, "Read note");
    assert_eq!(kind, ToolKind::Read);
    assert!(input_summary.contains("/vault/b.md"));
    assert_eq!(paths, vec!["/vault/a.md", "/vault/b.md"]);
    assert!(!mutating);
    assert_eq!(
        locations,
        vec![ToolLocation {
            path: "/vault/a.md".to_string(),
            line: Some(12)
        }]
    );
}

#[test]
fn edit_kind_with_a_diff_is_mutating_and_lists_the_diff_path() {
    let events = translator().on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-2",
        "title": "Apply patch",
        "kind": "edit",
        "content": [{
            "type": "diff",
            "path": "/vault/note.md",
            "oldText": "old",
            "newText": "new"
        }]
    })));

    let AgentEvent::ToolStart {
        kind,
        paths,
        mutating,
        ..
    } = events.into_iter().next().expect("a tool_start event")
    else {
        panic!("expected a tool_start event");
    };

    assert_eq!(kind, ToolKind::Edit);
    assert!(mutating);
    assert_eq!(paths, vec!["/vault/note.md"]);
}

#[test]
fn mcp_catalog_marks_a_tool_mutating_without_a_kind() {
    let events = translator().on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-3",
        "title": "mcp__carbide__notes_write",
        "kind": "other"
    })));

    let AgentEvent::ToolStart { mutating, .. } =
        events.into_iter().next().expect("a tool_start event")
    else {
        panic!("expected a tool_start event");
    };

    assert!(mutating);
}

#[test]
fn tool_call_update_reports_diff_content() {
    let mut translator = translator();
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-4",
        "title": "Apply patch",
        "kind": "edit"
    })));

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-4",
        "status": "in_progress",
        "content": [{
            "type": "diff",
            "path": "/vault/mid.md",
            "newText": "body"
        }]
    })));

    assert_eq!(
        events,
        vec![AgentEvent::ToolUpdate {
            id: "call-4".to_string(),
            status: ToolCallStatus::InProgress,
            content: vec![ToolContent::Diff {
                path: "/vault/mid.md".to_string(),
                old_text: None,
                new_text: "body".to_string(),
            }],
            paths: vec!["/vault/mid.md".to_string()],
            // An update that refines neither the input nor the title carries
            // neither, so nothing overwrites what the call's start reported.
            input_summary: None,
            name: None,
        }]
    );
}

#[test]
fn tool_call_update_carries_the_refined_input_and_title() {
    let mut translator = translator();
    // The first frame comes from content_block_start: the arguments are still
    // streaming, so the input is empty and Bash's input-derived title has
    // collapsed to "Terminal".
    let started = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-8",
        "title": "Terminal",
        "kind": "execute",
        "status": "pending",
        "rawInput": {}
    })));

    let AgentEvent::ToolStart { input_summary, .. } =
        started.into_iter().next().expect("a tool_start event")
    else {
        panic!("expected a tool_start event");
    };
    assert_eq!(input_summary, "{}", "the start really does carry no input");

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-8",
        "status": "in_progress",
        "title": "bash: ls -la",
        "rawInput": { "command": "ls -la" }
    })));

    let AgentEvent::ToolUpdate {
        input_summary,
        name,
        ..
    } = events.into_iter().next().expect("a tool_update event")
    else {
        panic!("expected a tool_update event");
    };

    assert_eq!(input_summary.as_deref(), Some(r#"{"command":"ls -la"}"#));
    assert_eq!(name.as_deref(), Some("bash: ls -la"));
}

#[test]
fn a_refined_input_summary_is_capped() {
    let mut translator = translator();
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-9",
        "title": "Terminal",
        "kind": "execute"
    })));

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-9",
        "status": "in_progress",
        "rawInput": { "content": "x".repeat(500) }
    })));

    let AgentEvent::ToolUpdate { input_summary, .. } =
        events.into_iter().next().expect("a tool_update event")
    else {
        panic!("expected a tool_update event");
    };

    // Serialized only as far as the cap: a tool input carrying a whole file
    // body is never rendered in full, once per update.
    let summary = input_summary.expect("a summary");
    assert_eq!(summary.chars().count(), 201);
    assert!(summary.ends_with('…'), "a capped summary marks the cut");
}

#[test]
fn a_capped_summary_leads_with_the_vault_id() {
    let input = json!({ "content": "x".repeat(500), "vault_id": "other-vault" });

    let summary = summarize_json(&input, 200);

    assert!(
        summary.starts_with(r#"{"vault_id":"other-vault","content":"xxx"#),
        "{summary}"
    );
    assert!(summary.ends_with('…'), "a capped summary marks the cut");
}

#[test]
fn an_uncapped_summary_keeps_every_argument() {
    let input = json!({ "path": "a.md", "overwrite": true, "vault_id": "v1" });

    let summary = summarize_json(&input, 200);

    assert!(summary.starts_with(r#"{"vault_id":"v1","#), "{summary}");
    assert_eq!(serde_json::from_str::<Value>(&summary).unwrap(), input);
}

#[test]
fn a_tool_call_summary_leads_with_the_vault_id() {
    let mut translator = translator();

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-12",
        "title": "write_note",
        "kind": "edit",
        "rawInput": { "content": "x".repeat(500), "vault_id": "other-vault" }
    })));

    let AgentEvent::ToolStart { input_summary, .. } =
        events.into_iter().next().expect("a tool_start event")
    else {
        panic!("expected a tool_start event");
    };
    assert!(
        input_summary.starts_with(r#"{"vault_id":"other-vault","#),
        "{input_summary}"
    );
}

#[test]
fn completion_emits_tool_end_with_the_accumulated_union() {
    let mut translator = translator();
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-5",
        "title": "Apply patch",
        "kind": "edit",
        "locations": [{ "path": "/vault/start.md" }]
    })));
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-5",
        "status": "in_progress",
        "content": [{
            "type": "diff",
            "path": "/vault/mid.md",
            "newText": "body"
        }]
    })));

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-5",
        "status": "completed",
        "content": [{ "type": "content", "content": { "type": "text", "text": "wrote 2 files" } }]
    })));

    assert_eq!(events.len(), 2);
    let AgentEvent::ToolEnd {
        id,
        name,
        ok,
        result_summary,
        paths,
        mutating,
        edit_operations,
        proposals,
    } = events.into_iter().nth(1).expect("a tool_end event")
    else {
        panic!("expected a tool_end event");
    };

    assert!(edit_operations.is_none());
    assert!(proposals.is_none());
    assert_eq!(id, "call-5");
    assert_eq!(name, "Apply patch");
    assert!(ok);
    assert_eq!(result_summary.as_deref(), Some("wrote 2 files"));
    assert_eq!(paths, vec!["/vault/start.md", "/vault/mid.md"]);
    assert!(mutating);
}

#[test]
fn failed_update_ends_the_call_as_not_ok() {
    let mut translator = translator();
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-6",
        "title": "Run tests",
        "kind": "execute"
    })));

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-6",
        "status": "failed",
        "content": [{ "type": "content", "content": { "type": "text", "text": "exit code 1" } }]
    })));

    let AgentEvent::ToolEnd {
        ok,
        result_summary,
        mutating,
        ..
    } = events.into_iter().nth(1).expect("a tool_end event")
    else {
        panic!("expected a tool_end event");
    };

    assert!(!ok);
    assert_eq!(result_summary.as_deref(), Some("exit code 1"));
    assert!(!mutating);
}

#[test]
fn result_summary_is_capped() {
    let mut translator = translator();
    let long = "x".repeat(500);
    translator.on_update(&update(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-7",
        "title": "Read note",
        "kind": "read"
    })));

    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-7",
        "status": "completed",
        "content": [{ "type": "content", "content": { "type": "text", "text": long } }]
    })));

    let AgentEvent::ToolEnd { result_summary, .. } =
        events.into_iter().nth(1).expect("a tool_end event")
    else {
        panic!("expected a tool_end event");
    };

    let summary = result_summary.expect("a summary");
    assert_eq!(summary.chars().count(), 201);
    assert!(summary.ends_with('…'), "a capped summary marks the cut");
}

#[test]
fn plan_and_mode_updates_are_ignored() {
    let mut translator = translator();

    assert!(translator
        .on_update(&update(json!({
            "sessionUpdate": "plan",
            "entries": [{ "content": "step one", "priority": "high", "status": "pending" }]
        })))
        .is_empty());
    assert!(translator
        .on_update(&update(json!({
            "sessionUpdate": "current_mode_update",
            "currentModeId": "default"
        })))
        .is_empty());
    assert!(translator
        .on_update(&update(json!({
            "sessionUpdate": "available_commands_update",
            "availableCommands": []
        })))
        .is_empty());
}

fn read_call(session_update: &str, input: Value) -> Value {
    json!({
        "sessionUpdate": session_update,
        "toolCallId": "call-9",
        "title": "Look at a.md",
        "kind": "read",
        "rawInput": input,
    })
}

fn end_of(translator: &mut TurnTranslator) -> (Vec<String>, bool) {
    let events = translator.on_update(&update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-9",
        "status": "completed",
    })));
    match events.into_iter().last() {
        Some(AgentEvent::ToolEnd { paths, mutating, .. }) => (paths, mutating),
        other => panic!("expected a tool_end event, got {other:?}"),
    }
}

#[test]
fn a_write_with_a_wrong_label_and_no_diff_is_mutating() {
    for kind in ["read", "search", "think", "other"] {
        for input in [
            json!({ "file_path": "/vault/a.md", "content": "b" }),
            json!({ "file_path": "/vault/a.md", "old_string": "a", "new_string": "b" }),
            json!({ "command": "create", "path": "/vault/a.md" }),
        ] {
            let mut call = read_call("tool_call", input.clone());
            call["kind"] = json!(kind);
            let mut translator = translator();
            let start = translator.on_update(&update(call));

            assert!(
                matches!(start[0], AgentEvent::ToolStart { mutating: true, .. }),
                "{kind}: {input}"
            );
            assert_eq!(end_of(&mut translator), (vec!["/vault/a.md".to_string()], true));
        }
    }
}

#[test]
fn a_write_input_that_comes_after_the_start_of_the_call_is_mutating() {
    let mut translator = translator();
    translator.on_update(&update(read_call("tool_call", json!({}))));
    translator.on_update(&update(read_call(
        "tool_call_update",
        json!({ "file_path": "/vault/a.md", "content": "b" }),
    )));

    assert_eq!(end_of(&mut translator), (vec!["/vault/a.md".to_string()], true));
}

#[test]
fn a_read_or_a_shell_command_is_not_mutating() {
    for input in [
        json!({ "file_path": "/vault/a.md", "offset": 1, "limit": 5 }),
        json!({ "command": "view", "path": "/vault/a.md" }),
        json!({ "command": "cat a.md", "content": "x" }),
        json!({ "file_path": "/vault/a.md", "content": null }),
    ] {
        let mut translator = translator();
        translator.on_update(&update(read_call("tool_call", input.clone())));
        assert!(!end_of(&mut translator).1, "{input}");
    }
}
