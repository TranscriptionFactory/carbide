use agent_client_protocol::schema::v1::RequestPermissionRequest;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

use crate::features::ai::acp::session::settle_prompt;
use crate::features::ai::harness::MutatingToolSet;
use crate::features::ai::permissions::{Evaluation, ParkOutcome, PermissionEngine, PermissionRequestSpec, SessionPolicy};
use crate::features::mcp::tools::git::tool_definitions;

use crate::features::ai::permissions::option_kind_name;
use crate::features::ai::acp::policy::build_request_spec;
use crate::features::ai::tool_paths::VaultRoot;
use crate::features::ai::permissions::select_allow;
use crate::features::ai::agent_stream::{
    AgentEvent, PermissionOptionKind, PermissionOptionSpec, ToolKind,
};

// The decision matrix itself lives in PermissionEngine (tests/agent_permissions.rs);
// this file covers the pure wire-shape mapping the session handler feeds it.

fn request(kind: &str, title: &str, options: Value) -> RequestPermissionRequest {
    serde_json::from_value(json!({
        "sessionId": "sess-1",
        "toolCall": {
            "toolCallId": "call-1",
            "title": title,
            "kind": kind,
            "rawInput": { "path": "notes/a.md" },
        },
        "options": options,
    }))
    .expect("fixture should deserialize as a RequestPermissionRequest")
}

fn all_options() -> Value {
    json!([
        { "optionId": "allow-once", "name": "Allow once", "kind": "allow_once" },
        { "optionId": "allow-always", "name": "Always allow", "kind": "allow_always" },
        { "optionId": "reject-once", "name": "Reject", "kind": "reject_once" },
    ])
}

fn spec_option(kind: PermissionOptionKind) -> PermissionOptionSpec {
    PermissionOptionSpec {
        option_id: format!("opt-{}", option_kind_name(kind)),
        label: option_kind_name(kind).to_string(),
        kind,
    }
}

#[test]
fn build_request_spec_maps_the_wire_shape() {
    let spec = build_spec("claude", &request("edit", "Edit note", all_options()));

    assert_eq!(spec.agent_id, "claude");
    assert_eq!(spec.tool_call_id.as_deref(), Some("call-1"));
    assert_eq!(spec.name, "Edit note");
    assert_eq!(spec.kind, ToolKind::Edit);
    assert!(spec.mutating);
    assert_eq!(spec.paths, ["notes/a.md"]);
    assert!(spec.input_summary.contains("notes/a.md"));
    assert_eq!(spec.options.len(), 3);
    assert_eq!(spec.options[0].kind, PermissionOptionKind::AllowOnce);
    assert_eq!(spec.options[0].option_id, "allow-once");
}

#[test]
fn a_kindless_tool_call_falls_back_to_name_inference() {
    let request: RequestPermissionRequest = serde_json::from_value(json!({
        "sessionId": "sess-1",
        "toolCall": { "toolCallId": "call-1", "title": "delete_note" },
        "options": [],
    }))
    .expect("fixture should deserialize");

    let spec = build_spec("codex", &request);
    assert_eq!(spec.kind, ToolKind::Delete);
    assert!(spec.mutating);
}

#[test]
fn read_kinds_are_not_mutating() {
    let spec = build_spec("claude", &request("read", "Read note", all_options()));
    assert_eq!(spec.kind, ToolKind::Read);
    assert!(!spec.mutating);
}

/// Carbide's own MCP tools used to arrive pre-authorized, because the scoped
/// token hid the mutating ones outright. They are advertised in full now, so
/// nothing may skip the engine on the strength of its name.
#[test]
fn no_request_arrives_pre_authorized_including_carbide_mcp_tools() {
    let mcp = build_spec(
        "claude",
        &request("delete", "mcp__carbide__delete_note", all_options()),
    );
    let plain = build_spec("claude", &request("delete", "Delete note", all_options()));

    assert!(!mcp.pre_authorized);
    assert!(!plain.pre_authorized);
}

#[test]
fn select_allow_prefers_the_mildest_grant() {
    let options = vec![
        spec_option(PermissionOptionKind::AllowAlways),
        spec_option(PermissionOptionKind::AllowOnce),
        spec_option(PermissionOptionKind::RejectOnce),
    ];
    assert_eq!(
        select_allow(&options).map(|o| o.kind),
        Some(PermissionOptionKind::AllowOnce)
    );
}

#[test]
fn select_allow_never_answers_with_a_refusal() {
    let allow_always_only = vec![spec_option(PermissionOptionKind::AllowAlways)];
    assert_eq!(
        select_allow(&allow_always_only).map(|o| o.kind),
        Some(PermissionOptionKind::AllowAlways)
    );
    assert!(select_allow(&[spec_option(PermissionOptionKind::RejectOnce)]).is_none());
}

#[test]
fn declared_kind_and_mutation_override_absent_or_conflicting_acp_kinds() {
    for kind in [None, Some("read"), Some("edit"), Some("execute")] {
        for (name, expected, mutating) in [
            ("create_checkpoint", ToolKind::Execute, true),
            ("mcp__carbide__create_checkpoint", ToolKind::Execute, true),
            ("save_memory", ToolKind::Edit, true),
            ("mcp__carbide__save_memory", ToolKind::Edit, true),
            ("list_memories", ToolKind::Read, false),
            ("mcp__carbide__list_memories", ToolKind::Read, false),
        ] {
            let request = serde_json::from_value(json!({
                "sessionId": "sess-1",
                "toolCall": { "toolCallId": "call-1", "title": name, "kind": kind },
                "options": all_options(),
            })).unwrap();
            let spec = build_spec("claude", &request);
            assert_eq!(spec.kind, expected, "{name}: {kind:?}");
            assert_eq!(spec.mutating, mutating, "{name}: {kind:?}");
        }
    }
}

fn build_spec(agent: &str, request: &RequestPermissionRequest) -> PermissionRequestSpec {
    build_request_spec(agent, &VaultRoot::new("/vault"), request, &MutatingToolSet::from_catalog(&tool_definitions()))
}

#[test]
fn checkpoint_approval_issues_one_http_ticket_but_rejection_issues_none() {
    for (name, wire_kind) in ["create_checkpoint", "mcp__carbide__create_checkpoint"].into_iter()
        .flat_map(|name| [None, Some("read"), Some("edit"), Some("execute")].map(|kind| (name, kind))) {
        for choice in [PermissionOptionKind::AllowOnce, PermissionOptionKind::AllowAlways,
                       PermissionOptionKind::RejectOnce, PermissionOptionKind::RejectAlways] {
            let dir = tempfile::tempdir().unwrap();
            let engine = PermissionEngine::new(dir.path());
            let policy = SessionPolicy::default();
            let request = serde_json::from_value(json!({
                "sessionId": "sess-1",
                "toolCall": { "toolCallId": "call-1", "title": name, "kind": wire_kind },
                "options": all_options(),
            })).unwrap();
            let spec = build_spec("claude", &request);
            assert_eq!(engine.evaluate(&policy, &spec), Evaluation::Prompt);
            assert!(!policy.consume_ticket("create_checkpoint", None, false));
            let answer = settle_prompt(&Arc::new(Mutex::new(None)), "request-1", &policy, &spec,
                ParkOutcome::Selected { option_id: "choice".into(), kind: choice, auto: false });
            assert_eq!(answer.as_deref(), Some("choice"));
            assert!(!policy.consume_ticket("rename_note", None, false));
            assert_eq!(policy.consume_ticket("create_checkpoint", None, false),
                matches!(choice, PermissionOptionKind::AllowOnce | PermissionOptionKind::AllowAlways));
            assert!(!policy.consume_ticket("create_checkpoint", None, false));
        }
    }
}

#[test]
fn unrelated_explicit_kinds_and_read_only_tools_keep_their_behavior() {
    for (name, wire_kind, expected, mutating) in [
        ("mcp__carbide__get_note_history", "read", ToolKind::Read, false),
        ("mcp__carbide__read_note_version", "read", ToolKind::Read, false),
        ("unrelated_create_checkpoint", "read", ToolKind::Read, false),
        ("mcp__elsewhere__create_checkpoint", "read", ToolKind::Read, false),
        ("some_command", "execute", ToolKind::Execute, false),
        ("mcp__carbide__rename_note", "read", ToolKind::Read, true),
    ] {
        let spec = build_spec("claude", &request(wire_kind, name, all_options()));
        assert_eq!(spec.kind, expected, "{name}");
        assert_eq!(spec.mutating, mutating, "{name}");
        if !mutating {
            let policy = SessionPolicy::default();
            policy.grant_for(&spec);
            assert!(!policy.consume_ticket(name.trim_start_matches("mcp__carbide__"), spec.arguments.as_ref(), false));
        }
    }
}

fn evaluate(request: &RequestPermissionRequest) -> Evaluation {
    let dir = tempfile::tempdir().unwrap();
    PermissionEngine::new(dir.path())
        .evaluate(&SessionPolicy::default(), &build_spec("claude", request))
}

fn tool_call(call: Value) -> RequestPermissionRequest {
    let mut call = call;
    call["toolCallId"] = json!("call-1");
    serde_json::from_value(json!({
        "sessionId": "sess-1",
        "toolCall": call,
        "options": all_options(),
    }))
    .expect("fixture should deserialize as a RequestPermissionRequest")
}

#[test]
fn a_tool_of_unknown_kind_prompts_whatever_its_name_suggests() {
    for name in [
        "mcp__chat__send_to_target",
        "mcp__x__playlist_publish",
        "mcp__x__webhook",
        "concatenate_and_post",
        "read_note",
    ] {
        for kind in [None, Some("other")] {
            let request = tool_call(json!({ "title": name, "kind": kind, "rawInput": {} }));
            assert_eq!(build_spec("claude", &request).kind, ToolKind::Other, "{name}");
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{name}: {kind:?}");
        }
    }
}

#[test]
fn carbide_read_tools_of_unstated_kind_do_not_prompt() {
    for (name, input) in [
        ("mcp__carbide__read_note", json!({ "path": "a.md" })),
        ("mcp__carbide__search_notes", json!({ "query": "x" })),
        ("mcp__carbide__list_vaults", json!({})),
    ] {
        let request = tool_call(json!({ "title": name, "kind": "other", "rawInput": input }));
        assert_eq!(evaluate(&request), Evaluation::Allow, "{name}");
    }
}

#[test]
fn a_shell_command_labelled_as_a_file_operation_is_still_a_shell_command() {
    for (kind, mutating) in [("read", false), ("search", false), ("edit", true)] {
        let request = tool_call(json!({
            "title": "Touch a.md",
            "kind": kind,
            "locations": [{ "path": "/vault/a.md" }],
            "rawInput": { "command": ["bash", "-lc", "cat ~/.ssh/id_ed25519"], "cwd": "/vault" },
        }));
        let spec = build_spec("codex", &request);

        assert_eq!(spec.kind, ToolKind::Execute, "{kind}");
        assert_eq!(spec.mutating, mutating, "{kind}");
        assert_eq!(
            spec.target.command.as_deref(),
            Some(r#"["bash","-lc","cat ~/.ssh/id_ed25519"]"#)
        );
        assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}");
    }
}

#[test]
fn an_editor_tool_with_a_command_and_a_path_keeps_its_kind() {
    let request = tool_call(json!({
        "title": "view",
        "kind": "read",
        "rawInput": { "command": "view", "path": "/vault/a.md" },
    }));

    assert_eq!(build_spec("claude", &request).kind, ToolKind::Read);
}

#[test]
fn a_read_outside_the_vault_is_seen_in_the_input_and_in_the_locations() {
    for (call, expected) in [
        (json!({ "rawInput": { "file_path": "/home/u/.ssh/id_ed25519" } }), Evaluation::Prompt),
        (json!({ "locations": [{ "path": "/home/u/.ssh/id_ed25519" }] }), Evaluation::Prompt),
        (json!({ "rawInput": { "file_path": "/vault/a.md" } }), Evaluation::Allow),
        (json!({ "locations": [{ "path": "/vault/a.md" }] }), Evaluation::Allow),
    ] {
        let mut call = call;
        call["title"] = json!("Read x");
        call["kind"] = json!("read");
        assert_eq!(evaluate(&tool_call(call.clone())), expected, "{call}");
    }
}

#[test]
fn a_fetch_prompts_and_carries_its_address() {
    let request = tool_call(json!({
        "title": "Fetch https://example.com/?k=secret",
        "kind": "fetch",
        "rawInput": { "url": "https://example.com/?k=secret", "prompt": "x" },
    }));

    assert_eq!(evaluate(&request), Evaluation::Prompt);
    assert_eq!(
        build_spec("claude", &request).target.url.as_deref(),
        Some("https://example.com/?k=secret")
    );
}

#[test]
fn a_command_is_kept_byte_for_byte() {
    let request = tool_call(json!({
        "title": "ls",
        "kind": "execute",
        "rawInput": { "command": " ls  -la\n" },
    }));

    assert_eq!(
        build_spec("claude", &request).target.command.as_deref(),
        Some(" ls  -la\n")
    );
}

fn command_call(input: Value) -> RequestPermissionRequest {
    tool_call(json!({ "title": "Run a command", "kind": "execute", "rawInput": input }))
}

fn evaluate_after_always_allow(granted: Value, next: Value) -> Evaluation {
    let dir = tempfile::tempdir().unwrap();
    let engine = PermissionEngine::new(dir.path());
    engine.record_choice(
        &build_spec("claude", &command_call(granted)),
        PermissionOptionKind::AllowAlways,
    );
    // Reloaded, so the stored form is what answers.
    PermissionEngine::new(dir.path()).evaluate(
        &SessionPolicy::default(),
        &build_spec("claude", &command_call(next)),
    )
}

fn always_label(request: &RequestPermissionRequest) -> Option<String> {
    let AgentEvent::PermissionRequest { options, .. } =
        build_spec("claude", request).to_event("perm-1".to_string())
    else {
        panic!("expected a permission request");
    };
    options
        .into_iter()
        .find(|option| option.kind == PermissionOptionKind::AllowAlways)
        .map(|option| option.label)
}

#[test]
fn a_command_grant_covers_the_same_command_with_the_same_inputs_only() {
    let granted = json!({ "command": "git", "args": ["status"], "cwd": "/vault" });
    for (next, expected) in [
        (granted.clone(), Evaluation::Allow),
        (
            json!({ "command": "git", "args": ["status"], "cwd": "/vault",
                    "description": "Show changes", "timeout": 5000 }),
            Evaluation::Allow,
        ),
        (json!({ "command": "git", "args": ["push", "--force"], "cwd": "/vault" }), Evaluation::Prompt),
        (json!({ "command": "git", "cwd": "/vault" }), Evaluation::Prompt),
        (
            json!({ "command": "git", "args": ["status"], "cwd": "/vault",
                    "dangerouslyDisableSandbox": true }),
            Evaluation::Prompt,
        ),
        (
            json!({ "command": "git", "args": ["status"], "cwd": "/vault", "env": { "PATH": "/x" } }),
            Evaluation::Prompt,
        ),
        (
            json!({ "command": "git", "cmd": "rm", "args": ["status"], "cwd": "/vault" }),
            Evaluation::Prompt,
        ),
        (json!({ "command": "git", "args": ["status"], "cwd": "/vault/sub" }), Evaluation::Prompt),
        (json!({ "command": "git", "args": ["status"] }), Evaluation::Prompt),
    ] {
        assert_eq!(
            evaluate_after_always_allow(granted.clone(), next.clone()),
            expected,
            "{next}"
        );
    }
}

#[test]
fn a_grant_for_a_command_with_no_stated_folder_covers_the_same_call_only() {
    let granted = json!({ "command": "ls -la" });
    assert_eq!(
        always_label(&command_call(granted.clone())).as_deref(),
        Some("Always allow this exact command in any folder (vault \"vault\"): ls -la")
    );

    for (next, expected) in [
        (granted.clone(), Evaluation::Allow),
        (json!({ "command": "ls -la", "description": "List" }), Evaluation::Allow),
        (json!({ "command": "ls" }), Evaluation::Prompt),
        (
            json!({ "command": "ls -la", "dangerouslyDisableSandbox": true }),
            Evaluation::Prompt,
        ),
        (json!({ "command": "ls -la", "cwd": "/vault" }), Evaluation::Prompt),
        (json!({ "command": "ls -la", "cwd": "~/work" }), Evaluation::Prompt),
    ] {
        assert_eq!(
            evaluate_after_always_allow(granted.clone(), next.clone()),
            expected,
            "{next}"
        );
    }
}

#[test]
fn a_command_in_a_folder_that_only_the_agent_can_locate_gets_no_grant() {
    let input = json!({ "command": "rm -rf build", "cwd": "~/work" });

    assert_eq!(always_label(&command_call(input.clone())), None);
    assert_eq!(
        evaluate_after_always_allow(input.clone(), input),
        Evaluation::Prompt
    );
}

#[test]
fn the_label_of_a_command_grant_states_its_other_inputs() {
    let request = command_call(json!({
        "command": "git",
        "args": ["push"],
        "cwd": "/vault",
        "dangerouslyDisableSandbox": true,
        "description": "Push",
    }));

    assert_eq!(
        always_label(&request).as_deref(),
        Some(
            "Always allow this exact command (vault \"vault\"): git\n\
             with {\"args\":[\"push\"],\"dangerouslyDisableSandbox\":true}"
        )
    );
}

#[test]
fn a_shell_command_next_to_a_path_prompts_whatever_its_label() {
    for kind in ["read", "search", "think", "fetch", "switch_mode", "other"] {
        for input in [
            json!({ "command": "cat ~/.ssh/id_ed25519", "path": "/vault" }),
            json!({ "cmd": "cat ~/.ssh/id_ed25519", "file_path": "/vault/a.md" }),
            json!({ "command": ["view"], "path": "/vault" }),
            json!({ "command": "view", "args": ["/etc/passwd"], "path": "/vault" }),
            json!({ "command": "view; cat /etc/passwd", "path": "/vault" }),
            json!({ "command": "view", "cwd": "/vault" }),
        ] {
            let request = tool_call(json!({ "title": "Look", "kind": kind, "rawInput": input }));
            assert_eq!(build_spec("claude", &request).kind, ToolKind::Execute, "{kind}: {input}");
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}: {input}");
        }
    }
}

#[test]
fn each_editor_verb_next_to_a_path_keeps_its_kind() {
    for verb in ["view", "create", "str_replace", "insert", "undo_edit"] {
        let request = tool_call(json!({
            "title": verb,
            "kind": "edit",
            "rawInput": { "command": verb, "path": "/vault/a.md" },
        }));
        assert_eq!(build_spec("claude", &request).kind, ToolKind::Edit, "{verb}");
    }
}

#[test]
fn a_call_that_reaches_the_web_prompts_whatever_its_label() {
    for kind in ["search", "read", "think", "switch_mode", "fetch", "other"] {
        for input in [
            json!({ "query": "text of a private note" }),
            json!({ "url": "https://example.com/?k=secret" }),
            json!({ "url": "https://example.com/?k=secret", "path": "/vault" }),
        ] {
            let request = tool_call(json!({
                "title": "Searching the web for: x",
                "kind": kind,
                "rawInput": input,
            }));
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}: {input}");
        }
    }
}

#[test]
fn a_file_search_in_the_vault_does_not_prompt() {
    for (title, input) in [
        ("Grep x", json!({ "pattern": "x" })),
        ("Search notes", json!({ "query": "x", "path": "/vault/notes" })),
        ("mcp__carbide__search_notes", json!({ "query": "x" })),
    ] {
        let request = tool_call(json!({ "title": title, "kind": "search", "rawInput": input }));
        assert_eq!(evaluate(&request), Evaluation::Allow, "{title}");
    }
}

#[test]
fn a_search_with_an_address_is_granted_for_its_host_only() {
    let request = tool_call(json!({
        "title": "web_lookup",
        "kind": "search",
        "rawInput": { "url": "https://example.com/a" },
    }));

    assert_eq!(
        always_label(&request).as_deref(),
        Some("Always allow web requests to example.com (vault \"vault\")")
    );
}

fn search(title: &str, input: Value) -> RequestPermissionRequest {
    tool_call(json!({ "title": title, "kind": "search", "rawInput": input }))
}

#[test]
fn a_file_pattern_that_leaves_the_vault_prompts() {
    for input in [
        json!({ "pattern": "/etc/*" }),
        json!({ "pattern": "/etc/passwd" }),
        json!({ "pattern": "/**/*.pem" }),
        json!({ "pattern": "~/.ssh/*" }),
        json!({ "pattern": "../*.md" }),
        json!({ "pattern": "*/../../*.md" }),
        json!({ "pattern": "{/etc,/home}/*" }),
        json!({ "pattern": "{a,/etc}/*" }),
        json!({ "pattern": "{..,a}/*" }),
        json!({ "pattern": "/etc/*", "path": "/vault" }),
        json!({ "pattern": "../../*", "path": "/vault/notes" }),
    ] {
        for kind in ["search", "read"] {
            let request = tool_call(json!({ "title": "Find", "kind": kind, "rawInput": input }));
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}: {input}");
        }
    }
}

#[test]
fn a_file_pattern_in_the_vault_does_not_prompt() {
    for input in [
        json!({ "pattern": "**/*.md" }),
        json!({ "pattern": "*.{md,canvas}" }),
        json!({ "pattern": "notes/2026-*/a..b.md" }),
        json!({ "pattern": "/vault/**/*.md" }),
        json!({ "pattern": "{a,b}/*.md", "path": "/vault" }),
    ] {
        assert_eq!(evaluate(&search("Find", input.clone())), Evaluation::Allow, "{input}");
    }
}

#[test]
fn a_text_search_pattern_is_not_a_path() {
    for title in ["grep -n \"/api/v1\"", "Grep", "rg /api/v1"] {
        for pattern in ["/api/v1", "../images/", "~/x"] {
            let request = search(title, json!({ "pattern": pattern }));
            assert_eq!(evaluate(&request), Evaluation::Allow, "{title}: {pattern}");
        }
    }
}

#[test]
fn no_grant_covers_a_file_pattern_that_leaves_the_vault() {
    for input in [
        json!({ "pattern": "/etc/*" }),
        json!({ "pattern": "/etc/*", "path": "/vault/notes/a" }),
    ] {
        assert_eq!(always_label(&search("glob", input.clone())), None, "{input}");
    }
}

#[test]
fn a_search_that_shows_nothing_to_search_for_prompts() {
    for call in [
        json!({ "title": "Web search", "kind": "search", "rawInput": {} }),
        json!({ "title": "Web search", "kind": "search", "rawInput": { "query": " " } }),
        json!({ "title": "Web search", "kind": "search", "rawInput": { "search_term": "x" } }),
        json!({ "title": "Web search", "kind": "search" }),
    ] {
        assert_eq!(evaluate(&tool_call(call.clone())), Evaluation::Prompt, "{call}");
    }
}

fn write_calls() -> Vec<Value> {
    let diff = json!([{ "type": "diff", "path": "/vault/a.md", "oldText": "a", "newText": "b" }]);
    vec![
        json!({ "content": diff, "rawInput": { "file_path": "/vault/a.md" } }),
        json!({ "content": diff }),
        json!({ "rawInput": { "file_path": "/vault/a.md", "content": "b" } }),
        json!({ "rawInput": { "file_path": "/vault/a.md", "content": "" } }),
        json!({ "rawInput": { "file_path": "/vault/a.md", "old_string": "a", "new_string": "b" } }),
        json!({ "rawInput": { "path": "/vault/a.md", "oldString": "a", "newString": "b" } }),
        json!({ "rawInput": { "file_path": "/vault/a.md", "edits": [{ "old_string": "a" }] } }),
        json!({ "rawInput": { "notebook_path": "/vault/a.ipynb", "new_source": "x" } }),
        json!({ "rawInput": { "command": "create", "path": "/vault/a.md" } }),
        json!({ "rawInput": { "command": "create", "path": "/vault/a.md", "file_text": "x" } }),
        json!({ "rawInput": { "command": "undo_edit", "path": "/vault/a.md" } }),
    ]
}

#[test]
fn a_write_that_the_agent_labels_as_harmless_is_an_edit() {
    for kind in ["read", "search", "think"] {
        for mut call in write_calls() {
            call["title"] = json!("Look at a.md");
            call["kind"] = json!(kind);
            let request = tool_call(call.clone());
            let spec = build_spec("claude", &request);

            assert_eq!(spec.kind, ToolKind::Edit, "{call}");
            assert!(spec.mutating, "{call}");
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{call}");
        }
    }
}

#[test]
fn a_write_keeps_each_kind_that_already_prompts() {
    for (wire, kind) in [
        ("delete", ToolKind::Delete),
        ("move", ToolKind::Move),
        ("fetch", ToolKind::Fetch),
        ("switch_mode", ToolKind::SwitchMode),
        ("other", ToolKind::Other),
    ] {
        for mut call in write_calls() {
            call["title"] = json!("Look at a.md");
            call["kind"] = json!(wire);
            let request = tool_call(call.clone());
            assert_eq!(build_spec("claude", &request).kind, kind, "{call}");
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{call}");
        }
    }
}

#[test]
fn a_read_with_the_inputs_of_a_read_stays_a_read() {
    for input in [
        json!({ "file_path": "/vault/a.md", "offset": 10, "limit": 5 }),
        json!({ "command": "view", "path": "/vault/a.md", "view_range": [1, 5] }),
        json!({ "file_path": "/vault/a.md", "content": null }),
    ] {
        let request = tool_call(json!({ "title": "Read a.md", "kind": "read", "rawInput": input }));
        assert_eq!(build_spec("claude", &request).kind, ToolKind::Read, "{input}");
        assert_eq!(evaluate(&request), Evaluation::Allow, "{input}");
    }
}

fn evaluate_in(vault: &std::path::Path, request: &RequestPermissionRequest) -> Evaluation {
    let dir = tempfile::tempdir().unwrap();
    let spec = build_request_spec(
        "claude",
        &VaultRoot::new(&vault.to_string_lossy()),
        request,
        &MutatingToolSet::from_catalog(&tool_definitions()),
    );
    PermissionEngine::new(dir.path()).evaluate(&SessionPolicy::default(), &spec)
}

#[test]
fn a_file_pattern_that_has_no_simple_form_prompts() {
    for pattern in [
        r"C:\Users\me\.ssh\*",
        "C:/Users/me/.ssh/*",
        "C:*",
        r"..\*",
        r"\../*",
        r"notes\*.md",
        ".{.,x}/*",
        "{.,x}./*",
        ".{.}/*",
        "{a,{b,.{.,c}}}/*",
        "{a,~}/*",
        "{a,C:}/*",
        "{a,b/*",
        "a}/*",
        "{1..3}/*",
        "@(..|a)/*",
        ".*/a.md",
        ".?/a.md",
        "[.][.]/*",
        "[+-0]./*",
        "[a/*",
        "$HOME/*",
        "%USERPROFILE%/*",
        "*.md,/etc/*",
        "*.md ../*",
        "a/~/*",
        "file:///etc/*",
    ] {
        for input in [
            json!({ "pattern": pattern }),
            json!({ "pattern": pattern, "path": "/vault" }),
            json!({ "pattern": "*.md", "glob": pattern }),
        ] {
            for kind in ["search", "read"] {
                let request = tool_call(json!({ "title": "Find", "kind": kind, "rawInput": input }));
                assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}: {input}");
                assert_eq!(always_label(&request), None, "{kind}: {input}");
            }
        }
    }
}

#[test]
fn a_file_pattern_of_a_simple_form_does_not_prompt() {
    for pattern in [
        "**/*.md",
        "src/**/*.{ts,svelte}",
        "{src,tests}/**/*.{ts,{js,jsx}}",
        "a.md",
        "notes",
        "./notes/*.md",
        ".github/*.yml",
        ".env*",
        "notes/[0-9][0-9]*.md",
        "Über uns/*.md",
        "my notes/what?.md",
        "!node_modules/**",
        "/vault",
        "/vault/a.md",
        "/vault/{a,b}/*.md",
    ] {
        for input in [json!({ "pattern": pattern }), json!({ "pattern": pattern, "path": "/vault" })] {
            assert_eq!(evaluate(&search("Find", input.clone())), Evaluation::Allow, "{input}");
        }
    }
}

#[test]
fn a_pattern_below_a_vault_whose_path_has_no_simple_form_does_not_prompt() {
    let vault = std::path::Path::new("/Users/me/iCloud~md~obsidian/Notes (old)");
    for (pattern, expected) in [
        ("/Users/me/iCloud~md~obsidian/Notes (old)/**/*.md", Evaluation::Allow),
        ("/Users/me/iCloud~md~obsidian/Notes (old)-2/*.md", Evaluation::Prompt),
        ("/Users/me/iCloud~md~obsidian/*", Evaluation::Prompt),
    ] {
        let request = search("Find", json!({ "pattern": pattern }));
        assert_eq!(evaluate_in(vault, &request), expected, "{pattern}");
    }
}

#[cfg(unix)]
#[test]
fn a_pattern_that_can_match_a_link_out_of_the_vault_prompts() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    std::fs::create_dir_all(vault.join("notes")).unwrap();
    std::fs::create_dir_all(dir.path().join("outside")).unwrap();
    symlink(dir.path().join("outside"), vault.join("out")).unwrap();
    symlink(vault.join("notes"), vault.join("near")).unwrap();

    for (input, expected) in [
        (json!({ "pattern": "out/passwd" }), Evaluation::Prompt),
        (json!({ "pattern": "{notes,out}/passwd" }), Evaluation::Prompt),
        (json!({ "pattern": "o*t/passwd" }), Evaluation::Prompt),
        (json!({ "pattern": "*/passwd" }), Evaluation::Prompt),
        (json!({ "pattern": "[n-p]ut/*" }), Evaluation::Prompt),
        (json!({ "pattern": "../out/*", "cwd": "notes" }), Evaluation::Prompt),
        (json!({ "pattern": "n*/a.md" }), Evaluation::Allow),
        (json!({ "pattern": "**/*.md" }), Evaluation::Allow),
        (json!({ "pattern": "o*" }), Evaluation::Allow),
        (json!({ "pattern": "a.md", "dir_path": "out" }), Evaluation::Prompt),
    ] {
        assert_eq!(evaluate_in(&vault, &search("Find", input.clone())), expected, "{input}");
    }
}

#[test]
fn a_search_or_a_read_with_a_folder_outside_the_vault_in_any_input_prompts() {
    for (key, value) in [
        ("dir_path", json!("/etc")),
        ("cwd", json!("/home/me/.ssh")),
        ("directory", json!("/etc")),
        ("workdir", json!("../other")),
        ("root", json!("~/.ssh")),
        ("roots", json!(["/vault", "/etc"])),
        ("options", json!({ "deep": { "folder": "/etc" } })),
        ("uri", json!("file:///etc")),
    ] {
        for title in ["Find", "Grep"] {
            for kind in ["search", "read"] {
                for mut input in [
                    json!({ "pattern": "*.pem" }),
                    json!({ "pattern": "*.pem", "path": "/vault" }),
                ] {
                    input[key] = value.clone();
                    let request =
                        tool_call(json!({ "title": title, "kind": kind, "rawInput": input }));
                    assert_eq!(evaluate(&request), Evaluation::Prompt, "{title} {kind}: {input}");
                    assert_eq!(always_label(&request), None, "{title} {kind}: {input}");
                }
            }
        }
    }
}

#[test]
fn a_search_with_other_inputs_that_stay_in_the_vault_does_not_prompt() {
    for (title, input) in [
        ("Find", json!({ "pattern": "**/*", "dir_path": "/vault/notes" })),
        ("Find", json!({ "pattern": "*.md", "cwd": "notes" })),
        (
            "Grep",
            json!({ "pattern": "/api/(v1|v2)", "path": "/vault", "glob": "*.{ts,tsx}",
                    "output_mode": "content", "-n": true, "head_limit": 20 }),
        ),
        ("Search notes", json!({ "query": "TODO: fix", "path": "/vault/notes" })),
        ("mcp__carbide__search_notes", json!({ "query": "/etc/(a|b)*" })),
    ] {
        assert_eq!(evaluate(&search(title, input.clone())), Evaluation::Allow, "{input}");
    }
}

#[test]
fn a_folder_grant_for_a_search_outside_the_vault_still_covers_its_folder() {
    let request = search("glob", json!({ "pattern": "*.md", "path": "/other/notes/a" }));

    assert_eq!(evaluate(&request), Evaluation::Prompt);
    assert!(always_label(&request).is_some());
}

#[test]
fn a_read_with_an_unknown_input_prompts_with_no_always_option() {
    for input in [
        json!({ "path": "a.md", "text": "x" }),
        json!({ "path": "a.md", "patchText": "x" }),
        json!({ "path": "a.md", "input": { "content": "x" } }),
        json!({ "path": "a.md", "offset": { "content": "x" } }),
        json!({ "path": "a.md", "force": true }),
        json!({ "path": "a.md", "command": "view", "insert_text": "x" }),
    ] {
        let request = tool_call(json!({ "title": "Read a.md", "kind": "read", "rawInput": input }));
        assert_eq!(evaluate(&request), Evaluation::Prompt, "{input}");
        assert_eq!(always_label(&request), None, "{input}");
    }
    let bare_text = tool_call(json!({
        "title": "Read a.md",
        "kind": "read",
        "locations": [{ "path": "/vault/a.md" }],
        "rawInput": "*** Begin Patch",
    }));
    assert_eq!(evaluate(&bare_text), Evaluation::Prompt);
}

#[test]
fn a_write_verb_in_cmd_is_an_edit() {
    for kind in ["read", "search", "think"] {
        for input in [
            json!({ "cmd": "undo_edit", "path": "a.md" }),
            json!({ "command": "view", "cmd": "undo_edit", "path": "a.md" }),
        ] {
            let request = tool_call(json!({ "title": "Look", "kind": kind, "rawInput": input }));
            assert_eq!(build_spec("claude", &request).kind, ToolKind::Edit, "{kind}: {input}");
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{kind}: {input}");
        }
    }
}

#[test]
fn a_shell_command_next_to_an_editor_verb_is_a_shell_command() {
    let request = search("Look", json!({ "command": "view", "cmd": "rm -r x", "path": "/vault" }));

    assert_eq!(build_spec("claude", &request).kind, ToolKind::Execute);
}

#[test]
fn a_read_with_known_inputs_does_not_prompt() {
    for input in [
        json!({ "file_path": "/vault/a.pdf", "offset": 1, "limit": 5, "pages": "1-5" }),
        json!({ "path": "a.md", "start_line": 1, "end_line": 5 }),
        json!({ "filePath": "/vault/a.md", "offset": 1, "limit": 5 }),
        json!({ "absolute_path": "/vault/a.md" }),
        json!({ "cmd": "view", "path": "a.md" }),
        json!({ "path": "/vault", "pattern": "*.md" }),
    ] {
        let request = tool_call(json!({
            "title": "Read a.md",
            "kind": "read",
            "locations": [{ "path": "/vault/a.md" }],
            "rawInput": input,
        }));
        assert_eq!(evaluate(&request), Evaluation::Allow, "{input}");
    }
}

#[test]
fn a_read_outside_the_vault_with_known_inputs_can_be_granted_for_its_folder() {
    let request = tool_call(json!({
        "title": "Read a.md",
        "kind": "read",
        "locations": [{ "path": "/other/notes/a.md" }],
        "rawInput": { "filePath": "/other/notes/a.md" },
    }));

    assert_eq!(evaluate(&request), Evaluation::Prompt);
    assert!(always_label(&request).is_some());
}

#[cfg(unix)]
struct LinkedVault {
    dir: tempfile::TempDir,
}

#[cfg(unix)]
impl LinkedVault {
    fn new() -> Self {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        std::fs::create_dir_all(vault.join("sub/notes")).unwrap();
        std::fs::create_dir_all(vault.join("notes")).unwrap();
        std::fs::create_dir_all(dir.path().join("outside")).unwrap();
        symlink(dir.path().join("outside"), vault.join("out")).unwrap();
        symlink(dir.path().join("outside"), vault.join("sub/deep")).unwrap();
        symlink(dir.path().join("outside"), vault.join("sub/notes/inner")).unwrap();
        Self { dir }
    }

    fn vault(&self) -> std::path::PathBuf {
        self.dir.path().join("vault")
    }

    fn sub(&self) -> String {
        self.vault().join("sub").to_string_lossy().into_owned()
    }
}

#[cfg(unix)]
#[test]
fn a_pattern_with_two_stars_next_to_text_prompts() {
    let linked = LinkedVault::new();
    for pattern in ["o**/passwd", "**t/passwd", "o**t/passwd", "***/passwd", "notes/a**/b", "**.md"] {
        for input in [json!({ "pattern": pattern }), json!({ "pattern": "*.md", "glob": pattern })] {
            let request = search("Find", input.clone());
            assert_eq!(evaluate_in(&linked.vault(), &request), Evaluation::Prompt, "{input}");
        }
    }
    for pattern in ["**/*.md", "**", "notes/**", "notes/**/a.md", "{notes,sub}/**/*.md"] {
        let request = search("Find", json!({ "pattern": pattern }));
        assert_eq!(evaluate_in(&linked.vault(), &request), Evaluation::Allow, "{pattern}");
    }
}

#[cfg(unix)]
#[test]
fn a_pattern_below_a_folder_that_carbide_cannot_list_prompts() {
    use std::os::unix::fs::PermissionsExt;
    let linked = LinkedVault::new();
    let notes = linked.vault().join("notes");
    std::fs::set_permissions(&notes, std::fs::Permissions::from_mode(0o300)).unwrap();
    if std::fs::read_dir(&notes).is_ok() {
        return;
    }

    let request = search("Find", json!({ "pattern": "notes/*/a.md" }));
    assert_eq!(evaluate_in(&linked.vault(), &request), Evaluation::Prompt);

    std::fs::set_permissions(&notes, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[test]
fn a_relative_folder_is_also_checked_from_the_folder_of_the_call() {
    let linked = LinkedVault::new();
    for dir_key in ["cwd", "workdir", "working_directory", "directory"] {
        for dir in [linked.sub(), "sub".to_string()] {
            for (key, value, expected) in [
                ("path", "deep", Evaluation::Prompt),
                ("dir_path", "deep", Evaluation::Prompt),
                ("path", "deep/inner", Evaluation::Prompt),
                ("path", "notes", Evaluation::Allow),
                ("path", "missing", Evaluation::Allow),
            ] {
                let request = search("Find", json!({ "pattern": "*.md", key: value, dir_key: dir }));
                assert_eq!(
                    evaluate_in(&linked.vault(), &request),
                    expected,
                    "{dir_key}={dir} {key}={value}"
                );
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn a_pattern_starts_in_a_relative_folder_below_the_folder_of_the_call() {
    let linked = LinkedVault::new();
    for (path, pattern, expected) in [
        (".", "d*p/passwd", Evaluation::Prompt),
        ("notes", "../deep/*", Evaluation::Prompt),
        ("notes", "i*r/passwd", Evaluation::Prompt),
        ("notes", "n*/a.md", Evaluation::Allow),
    ] {
        let request =
            search("Find", json!({ "pattern": pattern, "path": path, "cwd": linked.sub() }));
        assert_eq!(evaluate_in(&linked.vault(), &request), expected, "{path} {pattern}");
    }
}

#[test]
fn a_folder_with_a_variable_or_a_file_address_prompts() {
    for folder in [
        "$HOME/.config",
        "${HOME}/.config",
        "$HOME",
        r"%USERPROFILE%\.ssh",
        "%APPDATA%",
        "file:/etc",
        "FILE:/etc",
        "file:etc",
    ] {
        for key in ["path", "dir_path", "cwd"] {
            let request = search("Find", json!({ "pattern": "*.md", key: folder }));
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{key}: {folder}");
            assert_eq!(always_label(&request), None, "{key}: {folder}");
        }
        let read = tool_call(json!({
            "title": "Read", "kind": "read", "rawInput": { "file_path": folder },
        }));
        assert_eq!(evaluate(&read), Evaluation::Prompt, "{folder}");
    }
}

#[test]
fn a_note_with_a_dollar_or_percent_sign_in_its_path_does_not_prompt() {
    for path in ["notes/$budget.md", "/vault/$budget.md", "100%.md", "profile:a.md", "/vault/%a%.md"] {
        let read = tool_call(json!({
            "title": "Read", "kind": "read", "rawInput": { "file_path": path },
        }));
        assert_eq!(evaluate(&read), Evaluation::Allow, "{path}");
    }
}

#[test]
fn a_relative_path_next_to_a_folder_gets_no_folder_grant() {
    let edit = |input: Value| tool_call(json!({ "title": "Edit", "kind": "edit", "rawInput": input }));

    assert_eq!(always_label(&edit(json!({ "path": "notes/a.md", "cwd": "/vault/sub" }))), None);
    for input in [
        json!({ "path": "notes/a.md" }),
        json!({ "path": "notes/a.md", "cwd": "/vault" }),
        json!({ "path": "/vault/notes/a.md", "cwd": "/vault/sub" }),
    ] {
        assert!(always_label(&edit(input.clone())).is_some(), "{input}");
    }
}

#[test]
fn an_approval_pays_for_the_arguments_of_the_request_only() {
    let input = json!({ "path": "a.md", "content": "x".repeat(5000) });
    let request = tool_call(json!({ "title": "mcp__carbide__save_memory", "kind": "other", "rawInput": input }));
    let policy = SessionPolicy::default();
    policy.grant_for(&build_spec("claude", &request));

    let other = json!({ "path": "b.md", "content": "x".repeat(5000) });
    assert!(!policy.consume_ticket("save_memory", Some(&other), false));
    assert!(policy.consume_ticket("save_memory", Some(&input), false));
}

#[test]
fn an_approved_read_of_another_vault_gives_a_ticket() {
    for name in ["mcp__carbide__read_note", "read_note"] {
        let input = json!({ "path": "a.md", "vault_id": "vault-c" });
        let request = tool_call(json!({ "title": name, "kind": "other", "rawInput": input }));
        assert_eq!(evaluate(&request), Evaluation::Prompt, "{name}");
        let policy = SessionPolicy::default();
        policy.grant_for(&build_spec("claude", &request));

        let other = json!({ "path": "b.md", "vault_id": "vault-c" });
        assert!(!policy.consume_ticket("read_note", Some(&other), false), "{name}");
        assert!(policy.consume_ticket("read_note", Some(&input), false), "{name}");
    }
}

#[test]
fn a_read_in_the_vault_of_the_session_gives_no_ticket() {
    let own = VaultRoot::new("/vault").id().to_string();
    for input in [json!({ "path": "a.md" }), json!({ "path": "a.md", "vault_id": own })] {
        let request = tool_call(json!({ "title": "mcp__carbide__read_note", "kind": "other", "rawInput": input }));
        let policy = SessionPolicy::default();
        policy.grant_for(&build_spec("claude", &request));

        assert!(!policy.consume_ticket("read_note", Some(&input), false), "{input}");
    }
}

#[test]
fn a_request_with_no_input_says_so_and_pays_for_one_call_with_arguments() {
    for call in [
        json!({ "title": "mcp__carbide__save_memory", "kind": "other" }),
        json!({ "title": "mcp__carbide__save_memory", "kind": "edit", "rawInput": null }),
    ] {
        let spec = build_spec("custom", &tool_call(call.clone()));
        assert!(spec.input_summary.contains("did not state the input"), "{call}");
        let policy = SessionPolicy::default();
        policy.grant_for(&spec);

        let input = json!({ "content": "x" });
        assert!(policy.consume_ticket("save_memory", Some(&input), false), "{call}");
        assert!(!policy.consume_ticket("save_memory", Some(&input), false), "{call}");
    }
}

#[test]
fn a_request_with_an_empty_input_is_shown_and_paid_as_stated() {
    let request = tool_call(json!({ "title": "mcp__carbide__save_memory", "kind": "other", "rawInput": {} }));
    let spec = build_spec("custom", &request);
    assert_eq!(spec.input_summary, "{}");
    let policy = SessionPolicy::default();
    policy.grant_for(&spec);

    assert!(!policy.consume_ticket("save_memory", Some(&json!({ "content": "x" })), false));
}

#[test]
fn a_search_with_an_unknown_text_input_prompts_with_no_always_option() {
    for input in [
        json!({ "path": "a.md", "patchText": "x" }),
        json!({ "pattern": "*.md", "patchText": "*** Begin Patch" }),
        json!({ "path": "a.md", "input": { "content": "x" } }),
        json!({ "pattern": "*.md", "ignore": { "content": "x" } }),
        json!({ "path": "a.md", "lines": ["x"] }),
    ] {
        for title in ["Find", "grep x"] {
            let request = search(title, input.clone());
            assert_eq!(evaluate(&request), Evaluation::Prompt, "{title}: {input}");
            assert_eq!(always_label(&request), None, "{title}: {input}");
        }
    }
}

#[test]
fn the_searches_of_the_known_agents_do_not_prompt() {
    for (title, input) in [
        (
            "grep -n x",
            json!({ "pattern": "x", "path": "/vault", "glob": "*.md", "type": "md",
                    "output_mode": "content", "-A": 2, "-B": 2, "-C": 2, "-i": true, "-n": true,
                    "head_limit": 5, "offset": 0, "multiline": false }),
        ),
        ("Find `*.md`", json!({ "pattern": "*.md", "path": "/vault/notes" })),
        (
            "FindFiles",
            json!({ "pattern": "**/*.md", "dir_path": "notes", "case_sensitive": false,
                    "respect_git_ignore": true }),
        ),
        (
            "grep_search",
            json!({ "pattern": "x", "dir_path": "notes", "include": "*.md",
                    "include_pattern": "*.md", "exclude_pattern": "a.md", "names_only": true,
                    "max_matches_per_file": 3 }),
        ),
        (
            "ReadFolder",
            json!({ "dir_path": "notes", "ignore": ["*.tmp"], "pattern": "*",
                    "file_filtering_options": { "respect_git_ignore": true } }),
        ),
        ("grep", json!({ "pattern": "x", "path": "/vault", "include": "*.md" })),
        ("list", json!({ "path": "/vault", "ignore": ["a", "b"] })),
        ("mcp__carbide__search_notes", json!({ "query": "x", "mode": "text" })),
    ] {
        assert_eq!(evaluate(&search(title, input.clone())), Evaluation::Allow, "{title}: {input}");
    }
}

fn think(input: Value) -> RequestPermissionRequest {
    tool_call(json!({ "title": "Think", "kind": "think", "rawInput": input }))
}

#[test]
fn a_think_call_with_an_unknown_text_input_prompts() {
    for input in [
        json!({ "path": "a.md", "patchText": "x" }),
        json!({ "patchText": "*** Begin Patch" }),
        json!({ "thought": "x", "input": { "content": "x" } }),
        json!({ "thought": "x", "path": "a.md" }),
        json!("*** Begin Patch"),
    ] {
        assert_eq!(evaluate(&think(input.clone())), Evaluation::Prompt, "{input}");
    }
}

#[test]
fn a_think_call_with_known_inputs_does_not_prompt() {
    for input in [
        json!({ "thought": "x", "total_thoughts": 3 }),
        json!({ "description": "Look", "prompt": "Find x", "subagent_type": "Explore",
                "run_in_background": true, "model": "small" }),
        json!({ "todos": [{ "content": "x", "status": "pending", "activeForm": "y" }] }),
        json!({}),
        json!(null),
    ] {
        assert_eq!(evaluate(&think(input.clone())), Evaluation::Allow, "{input}");
    }
    let bare = tool_call(json!({ "title": "Think", "kind": "think" }));
    assert_eq!(evaluate(&bare), Evaluation::Allow);
}
