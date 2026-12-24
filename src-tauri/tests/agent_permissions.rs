use serde_json::json;
use std::path::Path;

use crate::features::ai::permission_store::{GrantScope, GrantStore, GrantTool};
use crate::features::ai::permissions::{
    Evaluation, ParkOutcome, ParkedDecision, PermissionEngine, PermissionRequestSpec,
    SessionPolicy,
};
use crate::features::ai::agent_stream::{
    infer_tool_kind, AgentEvent, PermissionOptionKind, PermissionOptionSpec, ToolKind,
};

use crate::features::ai::tool_paths::{extract_tool_target, ToolTarget, VaultRoot};
use crate::shared::storage::vault_id_for_path;

const AGENT: &str = "claude-code";
const VAULT: &str = "/vault";

#[test]
fn note_history_and_version_are_evaluated_as_read() {
    assert_eq!(infer_tool_kind("get_note_history"), ToolKind::Read);
    assert_eq!(infer_tool_kind("read_note_version"), ToolKind::Read);
}

fn off() -> SessionPolicy {
    SessionPolicy::default()
}

fn on() -> SessionPolicy {
    let policy = SessionPolicy::default();
    policy.set_auto_approve(true);
    policy
}

fn allow_options() -> Vec<PermissionOptionSpec> {
    vec![
        PermissionOptionSpec {
            option_id: "reject".to_string(),
            label: "Deny".to_string(),
            kind: PermissionOptionKind::RejectOnce,
        },
        PermissionOptionSpec {
            option_id: "allow-once".to_string(),
            label: "Allow".to_string(),
            kind: PermissionOptionKind::AllowOnce,
        },
    ]
}

fn spec(name: &str, kind: ToolKind, paths: &[&str]) -> PermissionRequestSpec {
    PermissionRequestSpec {
        agent_id: AGENT.to_string(),
        tool_call_id: Some("call-1".to_string()),
        name: name.to_string(),
        kind,
        input_summary: "summary".to_string(),
        arguments: None,
        paths: paths.iter().map(|p| p.to_string()).collect(),
        target: ToolTarget::default(),
        vault: VaultRoot::new(VAULT),
        mutating: matches!(
            kind,
            ToolKind::Edit | ToolKind::Delete | ToolKind::Move | ToolKind::Execute
        ),
        pre_authorized: false,
        options: Vec::new(),
    }
}

fn shell(command: &str) -> PermissionRequestSpec {
    let mut request = spec(command, ToolKind::Execute, &[]);
    request.target.command = Some(command.to_string());
    request.target.command_dir = Some(VAULT.to_string());
    request
}

fn fetch(url: &str) -> PermissionRequestSpec {
    let mut request = spec(&format!("Fetch {url}"), ToolKind::Fetch, &[]);
    request.target.url = Some(url.to_string());
    request
}

fn in_vault(vault: &str, mut request: PermissionRequestSpec) -> PermissionRequestSpec {
    request.vault = VaultRoot::new(vault);
    request
}

fn always_allow(engine: &PermissionEngine, request: &PermissionRequestSpec) {
    engine.record_choice(request, PermissionOptionKind::AllowAlways);
}

fn descriptions(engine: &PermissionEngine) -> Vec<String> {
    engine.grants().into_iter().map(|grant| grant.description).collect()
}

fn engine(dir: &Path) -> PermissionEngine {
    PermissionEngine::new(dir)
}

fn temp_engine() -> (tempfile::TempDir, PermissionEngine) {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path());
    (dir, engine)
}

// --- preset matrix -------------------------------------------------------

// S8 / S9 / S18: the whole decision surface, both ways round.
#[test]
fn preset_matrix_covers_every_kind_with_auto_approve_off_and_on() {
    let (_dir, engine) = temp_engine();

    // (kind, auto_approve off, auto_approve on)
    let matrix = [
        (ToolKind::Read, Evaluation::Allow, Evaluation::Allow),
        (ToolKind::Search, Evaluation::Allow, Evaluation::Allow),
        (ToolKind::Think, Evaluation::Allow, Evaluation::Allow),
        (ToolKind::Fetch, Evaluation::Prompt, Evaluation::Allow),
        (ToolKind::Edit, Evaluation::Prompt, Evaluation::Allow),
        (ToolKind::Move, Evaluation::Prompt, Evaluation::Allow),
        // O2: auto-approve covers the destructive kinds too. Carving Delete
        // out would not be a floor while Execute is allowed.
        (ToolKind::Delete, Evaluation::Prompt, Evaluation::Allow),
        (ToolKind::Execute, Evaluation::Prompt, Evaluation::Allow),
        (ToolKind::Other, Evaluation::Prompt, Evaluation::Allow),
        // A plan is the user's own decision, whatever the switch says.
        (ToolKind::SwitchMode, Evaluation::Prompt, Evaluation::Prompt),
    ];

    for (kind, closed, open) in matrix {
        let request = spec("SomeTool", kind, &["/vault/note.md"]);
        assert_eq!(
            engine.evaluate(&off(), &request),
            closed,
            "auto_approve off decision for {kind:?}"
        );
        assert_eq!(
            engine.evaluate(&on(), &request),
            open,
            "auto_approve on decision for {kind:?}"
        );
    }
}

// S12: the cell is read per call, not snapshotted, so one engine and one
// policy answer differently either side of a flip.
#[test]
fn a_flip_changes_the_answer_for_the_very_next_call() {
    let (_dir, engine) = temp_engine();
    let policy = off();
    let edit = spec("Edit", ToolKind::Edit, &["/vault/note.md"]);

    assert_eq!(engine.evaluate(&policy, &edit), Evaluation::Prompt);
    policy.set_auto_approve(true);
    assert_eq!(engine.evaluate(&policy, &edit), Evaluation::Allow);
    policy.set_auto_approve(false);
    assert_eq!(engine.evaluate(&policy, &edit), Evaluation::Prompt);
}

#[test]
fn a_plan_prompts_whatever_the_switch_and_the_mutating_flag_say() {
    let (_dir, engine) = temp_engine();
    for mutating in [false, true] {
        let mut request = spec("Ready to code?", ToolKind::SwitchMode, &[]);
        request.mutating = mutating;

        assert_eq!(engine.evaluate(&off(), &request), Evaluation::Prompt, "{mutating}");
        assert_eq!(engine.evaluate(&on(), &request), Evaluation::Prompt, "{mutating}");
    }
}

#[test]
fn a_pre_authorized_call_is_allowed_even_for_destructive_kinds() {
    let (_dir, engine) = temp_engine();
    let mut request = spec(
        "mcp__carbide__delete_note",
        ToolKind::Delete,
        &["/vault/note.md"],
    );
    request.pre_authorized = true;

    assert_eq!(engine.evaluate(&off(), &request), Evaluation::Allow);
}

#[test]
fn an_mcp_shaped_name_alone_does_not_bypass_the_preset() {
    let (_dir, engine) = temp_engine();
    // Carbide's own MCP tools are no longer exempt: they are advertised in
    // full and gated here like anything else.
    let request = spec(
        "mcp__carbide__delete_note",
        ToolKind::Delete,
        &["/vault/note.md"],
    );

    assert_eq!(engine.evaluate(&off(), &request), Evaluation::Prompt);
}

// --- session policy ------------------------------------------------------

#[test]
fn a_ticket_is_single_use() {
    let policy = off();
    policy.grant_ticket("note_write", None);

    assert!(policy.consume_ticket("note_write", None, false));
    assert!(!policy.consume_ticket("note_write", None, false));
}

#[test]
fn a_ticket_does_not_answer_for_a_different_tool() {
    let policy = off();
    policy.grant_ticket("note_write", None);

    assert!(!policy.consume_ticket("delete_note", None, false));
    assert!(policy.consume_ticket("note_write", None, false));
}

#[test]
fn a_ticket_pays_only_for_the_arguments_that_the_user_approved() {
    let policy = off();
    let approved = json!({ "path": "a.md", "content": "x" });
    policy.grant_ticket("update_note", Some(&approved));

    for other in [
        Some(json!({ "path": "b.md", "content": "x" })),
        Some(json!({ "path": "a.md", "content": "y" })),
        Some(json!({ "path": "a.md", "content": "x", "vault_id": "other" })),
        Some(json!({ "path": "a.md" })),
        None,
    ] {
        assert!(!policy.consume_ticket("update_note", other.as_ref(), false), "{other:?}");
    }
    let reordered = json!({ "content": "x", "path": "a.md" });
    assert!(policy.consume_ticket("update_note", Some(&reordered), false));
    assert!(!policy.consume_ticket("update_note", Some(&approved), false));
}

#[test]
fn two_equal_calls_need_two_tickets() {
    let policy = off();
    let call = json!({ "path": "a.md" });
    policy.grant_ticket("append_note", Some(&call));
    policy.grant_ticket("append_note", Some(&call));

    assert!(policy.consume_ticket("append_note", Some(&call), false));
    assert!(policy.consume_ticket("append_note", Some(&call), false));
    assert!(!policy.consume_ticket("append_note", Some(&call), false));
}

#[test]
fn an_empty_object_is_a_stated_input() {
    let policy = off();
    policy.grant_ticket("create_checkpoint", Some(&json!({})));
    let call = json!({ "message": "x" });
    assert!(!policy.consume_ticket("create_checkpoint", Some(&call), false));

    for no_arguments in [None, Some(json!(null)), Some(json!({}))] {
        assert!(policy.consume_ticket("create_checkpoint", no_arguments.as_ref(), false));
        policy.grant_ticket("create_checkpoint", Some(&json!({})));
    }
}

#[test]
fn an_approval_with_no_stated_input_pays_for_one_call_in_the_vault() {
    let policy = off();
    let call = json!({ "path": "a.md" });
    policy.grant_ticket("append_note", None);

    assert!(!policy.consume_ticket("update_note", Some(&call), false));
    assert!(!policy.consume_ticket("append_note", Some(&call), true));
    assert!(policy.consume_ticket("append_note", Some(&call), false));
    assert!(!policy.consume_ticket("append_note", Some(&call), false));
}

#[test]
fn a_call_uses_the_approval_that_states_its_arguments_first() {
    let policy = off();
    let call = json!({ "path": "a.md" });
    policy.grant_ticket("append_note", None);
    policy.grant_ticket("append_note", Some(&call));

    assert!(policy.consume_ticket("append_note", Some(&call), false));
    assert!(policy.consume_ticket("append_note", Some(&json!({ "path": "b.md" })), false));
}

#[test]
fn unconsumed_tickets_do_not_grow_without_bound() {
    let policy = off();
    for index in 0..100 {
        policy.grant_ticket(&format!("tool_{index}"), None);
    }

    // The oldest are dropped, so an agent that asks and never calls cannot
    // accumulate approvals forever.
    assert!(!policy.consume_ticket("tool_0", None, false));
    assert!(policy.consume_ticket("tool_99", None, false));
}

#[test]
fn taking_the_parked_list_empties_it_so_a_second_flip_answers_nothing() {
    let policy = off();
    policy.park("perm-1".to_string());
    policy.park("perm-2".to_string());

    assert_eq!(policy.take_parked().len(), 2);
    assert!(policy.take_parked().is_empty());
}

#[test]
fn unparking_removes_only_the_named_request() {
    let policy = off();
    policy.park("perm-1".to_string());
    policy.park("perm-2".to_string());

    policy.unpark("perm-1");

    assert_eq!(policy.take_parked(), vec!["perm-2".to_string()]);
}

#[test]
fn the_always_on_policy_allows_what_a_default_one_prompts_for() {
    let (_dir, engine) = temp_engine();
    let request = spec("Bash", ToolKind::Execute, &[]);

    assert_eq!(
        engine.evaluate(&SessionPolicy::always_on(), &request),
        Evaluation::Allow
    );
}

// --- scope of a standing grant -------------------------------------------

#[test]
fn a_shell_grant_covers_that_exact_command_only() {
    let dir = tempfile::tempdir().unwrap();
    always_allow(&engine(dir.path()), &shell("ls"));

    // Reloaded, so the stored form is what answers.
    let engine = engine(dir.path());
    assert_eq!(engine.evaluate(&off(), &shell("ls")), Evaluation::Allow);
    for other in ["rm -rf ~/x", "ls -la", "ls; rm x", " ls", "ls\n", "LS"] {
        assert_eq!(
            engine.evaluate(&off(), &shell(other)),
            Evaluation::Prompt,
            "{other:?}"
        );
    }
}

#[test]
fn a_shell_grant_is_limited_to_the_folder_the_command_ran_in() {
    let (_dir, engine) = temp_engine();
    let mut at_root = shell("make clean");
    at_root.target.command_dir = Some("/vault".to_string());
    let mut elsewhere = shell("make clean");
    elsewhere.target.command_dir = Some("/vault/build".to_string());
    always_allow(&engine, &at_root);

    assert_eq!(engine.evaluate(&off(), &shell("make clean")), Evaluation::Allow);
    assert_eq!(engine.evaluate(&off(), &elsewhere), Evaluation::Prompt);
}

#[test]
fn a_shell_call_that_shows_no_command_records_nothing() {
    let (_dir, engine) = temp_engine();
    let blind = spec("Terminal", ToolKind::Execute, &[]);

    always_allow(&engine, &blind);

    assert!(engine.grants().is_empty());
    assert_eq!(engine.evaluate(&off(), &blind), Evaluation::Prompt);
}

#[test]
fn a_folder_grant_limits_the_same_tool_to_that_folder() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &spec("edit_note", ToolKind::Edit, &["Daily/a.md"]));

    let cases = [
        (vec!["Daily/b.md"], Evaluation::Allow),
        (vec!["Daily/deep/b.md"], Evaluation::Allow),
        (vec!["/vault/Daily/b.md"], Evaluation::Allow),
        (vec!["Archive/a.md"], Evaluation::Prompt),
        (vec!["root.md"], Evaluation::Prompt),
        (vec!["Daily-backup/a.md"], Evaluation::Prompt),
        (vec!["Daily/a.md", "Archive/a.md"], Evaluation::Prompt),
        (vec!["Daily/../Archive/a.md"], Evaluation::Prompt),
        (vec!["Daily/../../etc/x"], Evaluation::Prompt),
        (vec!["~/Daily/a.md"], Evaluation::Prompt),
        (vec![], Evaluation::Prompt),
    ];
    for (paths, expected) in cases {
        let call = spec("edit_note", ToolKind::Edit, &paths);
        assert_eq!(engine.evaluate(&off(), &call), expected, "{paths:?}");
    }
}

#[test]
fn a_folder_grant_does_not_cover_another_tool() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &spec("edit_note", ToolKind::Edit, &["Daily/a.md"]));

    for (name, kind) in [
        ("update_note", ToolKind::Edit),
        ("delete_note", ToolKind::Delete),
    ] {
        let call = spec(name, kind, &["Daily/a.md"]);
        assert_eq!(engine.evaluate(&off(), &call), Evaluation::Prompt, "{name}");
    }
}

// An ACP title names the file, so the title cannot be the tool.
#[test]
fn a_titled_file_tool_is_granted_by_its_kind_in_the_folder() {
    let (_dir, engine) = temp_engine();
    always_allow(
        &engine,
        &spec("Edit notes/a.md", ToolKind::Edit, &["/vault/notes/a.md"]),
    );

    let sibling = spec("Edit notes/b.md", ToolKind::Edit, &["/vault/notes/b.md"]);
    let deletion = spec("Delete notes/b.md", ToolKind::Delete, &["/vault/notes/b.md"]);
    assert_eq!(engine.evaluate(&off(), &sibling), Evaluation::Allow);
    assert_eq!(engine.evaluate(&off(), &deletion), Evaluation::Prompt);
}

#[test]
fn a_grant_from_one_vault_does_not_apply_in_another() {
    let dir = tempfile::tempdir().unwrap();
    let calls = [
        shell("ls"),
        spec("edit_note", ToolKind::Edit, &["Daily/a.md"]),
        spec("Edit x", ToolKind::Edit, &["/shared/a.md"]),
        spec("mcp__todo__add", ToolKind::Other, &[]),
        fetch("https://example.com/a"),
    ];
    for call in &calls {
        always_allow(&engine(dir.path()), &in_vault("/vault-a", call.clone()));
    }

    let engine = engine(dir.path());
    for call in &calls {
        let in_a = in_vault("/vault-a", call.clone());
        let in_b = in_vault("/vault-b", call.clone());
        assert_eq!(engine.evaluate(&off(), &in_a), Evaluation::Allow, "{}", call.name);
        assert_eq!(engine.evaluate(&off(), &in_b), Evaluation::Prompt, "{}", call.name);
    }
}

#[test]
fn a_carbide_call_that_names_another_vault_is_outside_every_grant() {
    let (_dir, engine) = temp_engine();
    let mut call = spec("mcp__carbide__edit_note", ToolKind::Edit, &["Daily/a.md"]);
    always_allow(&engine, &call);

    call.target.vault_id = Some(vault_id_for_path(VAULT));
    assert_eq!(engine.evaluate(&off(), &call), Evaluation::Allow);
    call.target.vault_id = Some(vault_id_for_path("/vault-b"));
    assert_eq!(engine.evaluate(&off(), &call), Evaluation::Prompt);
    always_allow(&engine, &call);
    assert_eq!(engine.evaluate(&off(), &call), Evaluation::Prompt);
}

#[test]
fn paths_with_no_common_folder_below_the_vault_record_nothing() {
    let (_dir, engine) = temp_engine();
    always_allow(
        &engine,
        &spec("Edit", ToolKind::Edit, &["/vault/a.md", "/etc/hosts"]),
    );

    assert!(engine.grants().is_empty());
}

#[test]
fn a_fetch_grant_covers_one_host() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &fetch("https://example.com/a"));

    for (url, expected) in [
        ("https://example.com/b?q=1", Evaluation::Allow),
        ("https://evil.example/", Evaluation::Prompt),
        ("https://example.com.evil.example/", Evaluation::Prompt),
        ("https://example.com@evil.example/", Evaluation::Prompt),
        ("https://example.com:8443/", Evaluation::Prompt),
        ("file://example.com/etc/passwd", Evaluation::Prompt),
        ("not a url", Evaluation::Prompt),
    ] {
        assert_eq!(engine.evaluate(&off(), &fetch(url)), expected, "{url}");
    }
}

#[test]
fn a_web_search_grant_does_not_cover_a_fetch() {
    let (_dir, engine) = temp_engine();
    let mut search = spec("\"carbide\"", ToolKind::Fetch, &[]);
    search.target.searches_web = true;
    let mut next = search.clone();
    next.name = "\"another query\"".to_string();
    always_allow(&engine, &search);

    assert_eq!(engine.evaluate(&off(), &next), Evaluation::Allow);
    assert_eq!(
        engine.evaluate(&off(), &fetch("https://example.com/")),
        Evaluation::Prompt
    );
}

#[test]
fn a_free_text_title_with_no_target_records_nothing() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &spec("Which note do you mean?", ToolKind::Other, &[]));

    assert!(engine.grants().is_empty());
}

#[test]
fn grants_are_scoped_to_the_agent_that_earned_them() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &shell("ls"));

    let mut request = shell("ls");
    request.agent_id = "gemini".to_string();

    assert_eq!(engine.evaluate(&off(), &request), Evaluation::Prompt);
}

// --- reads and the vault boundary ----------------------------------------

#[test]
fn reads_and_searches_prompt_only_outside_the_vault() {
    let (_dir, engine) = temp_engine();
    for kind in [ToolKind::Read, ToolKind::Search] {
        for (path, expected) in [
            ("/vault/a.md", Evaluation::Allow),
            ("notes/a.md", Evaluation::Allow),
            ("/vault", Evaluation::Allow),
            ("/vault/notes/../a.md", Evaluation::Prompt),
            ("/home/u/.ssh/id_ed25519", Evaluation::Prompt),
            ("/vault-backup/a.md", Evaluation::Prompt),
            ("../secret.md", Evaluation::Prompt),
            ("~/.ssh/id_ed25519", Evaluation::Prompt),
            ("file:///etc/passwd", Evaluation::Prompt),
        ] {
            let call = spec("Read x", kind, &[path]);
            assert_eq!(engine.evaluate(&off(), &call), expected, "{kind:?} {path}");
        }
    }
    let mixed = spec("Read x", ToolKind::Read, &["/vault/a.md", "/etc/passwd"]);
    assert_eq!(engine.evaluate(&off(), &mixed), Evaluation::Prompt);
}

#[test]
fn a_read_with_no_visible_path_is_allowed_for_carbide_tools_only() {
    let (_dir, engine) = temp_engine();
    let carbide = spec("mcp__carbide__list_memories", ToolKind::Read, &[]);
    let mut native = spec("list_memories", ToolKind::Read, &[]);
    native.agent_id = "native".to_string();
    let unknown = spec("Read File", ToolKind::Read, &[]);
    let mut pathless_search = spec("grep \"todo\"", ToolKind::Search, &[]);
    pathless_search.target = extract_tool_target(&serde_json::json!({ "pattern": "todo" }));

    assert_eq!(engine.evaluate(&off(), &carbide), Evaluation::Allow);
    assert_eq!(engine.evaluate(&off(), &native), Evaluation::Allow);
    assert_eq!(engine.evaluate(&off(), &pathless_search), Evaluation::Allow);
    assert_eq!(engine.evaluate(&off(), &unknown), Evaluation::Prompt);
}

#[test]
fn a_carbide_read_of_another_vault_prompts() {
    let (_dir, engine) = temp_engine();
    let mut call = spec("mcp__carbide__read_note", ToolKind::Read, &["a.md"]);
    call.target.vault_id = Some(vault_id_for_path("/vault-b"));

    assert_eq!(engine.evaluate(&off(), &call), Evaluation::Prompt);
}

#[cfg(unix)]
#[test]
fn a_path_reported_through_the_real_location_of_the_vault_is_inside_it() {
    let dir = tempfile::tempdir().unwrap();
    let real = std::fs::canonicalize(dir.path()).unwrap().join("real");
    let link = dir.path().join("link");
    std::fs::create_dir(&real).unwrap();
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let vault = VaultRoot::new(&link.to_string_lossy());

    assert!(vault.contains(&real.join("a.md").to_string_lossy()));
    assert!(vault.contains(&link.join("a.md").to_string_lossy()));
    assert!(!vault.contains(&dir.path().join("a.md").to_string_lossy()));
}

/// `/vault` with a `notes` folder, next to an `outside` folder. `notes/ext`
/// links to `outside/deep`, and `notes/near` links to a folder of the vault.
#[cfg(unix)]
fn linked_vault() -> (tempfile::TempDir, std::path::PathBuf) {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let vault = root.join("vault");
    std::fs::create_dir_all(vault.join("notes")).unwrap();
    std::fs::create_dir_all(vault.join("archive")).unwrap();
    std::fs::create_dir_all(root.join("outside/deep")).unwrap();
    std::fs::write(root.join("outside/secret.md"), "x").unwrap();
    symlink(root.join("outside/deep"), vault.join("notes/ext")).unwrap();
    symlink(vault.join("archive"), vault.join("notes/near")).unwrap();
    symlink(root.join("outside/absent.md"), vault.join("notes/dangling.md")).unwrap();
    symlink(root.join("outside/secret.md"), vault.join("notes/file.md")).unwrap();
    (dir, vault)
}

#[cfg(unix)]
#[test]
fn a_path_is_inside_the_vault_only_if_its_real_location_is() {
    let (_dir, root) = linked_vault();
    let (_store, engine) = temp_engine();
    let vault = root.to_string_lossy();

    for (path, expected) in [
        ("notes/a.md", Evaluation::Allow),
        ("notes/new/deep/a.md", Evaluation::Allow),
        ("notes/../a.md", Evaluation::Allow),
        ("notes/near/a.md", Evaluation::Allow),
        ("notes/near/../a.md", Evaluation::Allow),
        ("notes/ext/a.md", Evaluation::Prompt),
        ("notes/ext/../secret.md", Evaluation::Prompt),
        ("notes/ext/../../vault/a.md", Evaluation::Allow),
        ("notes/file.md", Evaluation::Prompt),
        ("notes/dangling.md", Evaluation::Prompt),
        ("notes/missing/../a.md", Evaluation::Prompt),
        ("../outside/secret.md", Evaluation::Prompt),
    ] {
        for path in [path.to_string(), format!("{vault}/{path}")] {
            let call = in_vault(&vault, spec("Read x", ToolKind::Read, &[&path]));
            assert_eq!(engine.evaluate(&off(), &call), expected, "{path}");
        }
    }
}

#[cfg(unix)]
#[test]
fn a_folder_grant_does_not_follow_a_link_out_of_the_folder() {
    let (_dir, root) = linked_vault();
    let (_store, engine) = temp_engine();
    let vault = root.to_string_lossy();
    let edit = |path: &str| in_vault(&vault, spec("Edit x", ToolKind::Edit, &[path]));
    always_allow(&engine, &edit("notes/a.md"));

    for (path, expected) in [
        ("notes/b.md", Evaluation::Allow),
        ("notes/ext/config.yml", Evaluation::Prompt),
        ("notes/ext/../secret.md", Evaluation::Prompt),
        ("notes/dangling.md", Evaluation::Prompt),
        ("notes/near/a.md", Evaluation::Prompt),
    ] {
        assert_eq!(engine.evaluate(&off(), &edit(path)), expected, "{path}");
    }
}

// --- what the prompt says ------------------------------------------------

fn offered(request: &PermissionRequestSpec) -> Vec<PermissionOptionSpec> {
    match request.to_event("perm-1".to_string()) {
        AgentEvent::PermissionRequest { options, .. } => options,
        other => panic!("expected a permission request, got {other:?}"),
    }
}

fn with_always(mut request: PermissionRequestSpec) -> PermissionRequestSpec {
    request.options = allow_options();
    request.options.push(PermissionOptionSpec {
        option_id: "allow-always".to_string(),
        label: "Always Allow".to_string(),
        kind: PermissionOptionKind::AllowAlways,
    });
    request
}

#[test]
fn the_always_option_and_the_grants_list_state_the_same_scope() {
    let mut in_folder = shell("make");
    in_folder.target.command_dir = Some("sub".to_string());
    let mut search = spec("\"q\"", ToolKind::Fetch, &[]);
    search.target.searches_web = true;

    for (request, text) in [
        (shell("ls -la"), "this exact command (vault \"vault\"): ls -la"),
        (in_folder, "this exact command in \"sub\" (vault \"vault\"): make"),
        (
            spec("mcp__carbide__edit_note", ToolKind::Edit, &["Daily/a.md"]),
            "edit_note in \"Daily\" and its subfolders (vault \"vault\")",
        ),
        (
            spec("delete_note", ToolKind::Delete, &["root.md"]),
            "delete_note in all folders (vault \"vault\")",
        ),
        (
            spec("Edit notes/a.md", ToolKind::Edit, &["/vault/notes/a.md"]),
            "file edits in \"notes\" and its subfolders (vault \"vault\")",
        ),
        (
            spec("Read hosts", ToolKind::Read, &["/etc/hosts"]),
            "file reads in \"/etc\" and its subfolders (vault \"vault\")",
        ),
        (
            fetch("https://example.com/a"),
            "web requests to example.com (vault \"vault\")",
        ),
        (search, "web searches (vault \"vault\")"),
        (
            spec("mcp__carbide__create_checkpoint", ToolKind::Execute, &[]),
            "create_checkpoint with any input (vault \"vault\")",
        ),
    ] {
        let (_dir, engine) = temp_engine();
        let request = with_always(request);
        always_allow(&engine, &request);

        assert_eq!(descriptions(&engine), [text]);
        let always = offered(&request).pop().expect("the always option is last");
        assert_eq!(always.kind, PermissionOptionKind::AllowAlways);
        assert_eq!(always.label, format!("Always allow {text}"));
    }
}

#[test]
fn no_always_option_is_offered_without_a_scope_to_state() {
    let request = with_always(spec("Terminal", ToolKind::Execute, &[]));
    let kinds: Vec<_> = offered(&request).iter().map(|option| option.kind).collect();

    assert_eq!(
        kinds,
        [PermissionOptionKind::RejectOnce, PermissionOptionKind::AllowOnce]
    );
}

fn without_allow_once(request: PermissionRequestSpec) -> PermissionRequestSpec {
    let mut request = with_always(request);
    request
        .options
        .retain(|option| option.kind != PermissionOptionKind::AllowOnce);
    request
}

#[test]
fn an_agent_with_no_allow_once_option_gets_a_plain_allow() {
    for request in [spec("Terminal", ToolKind::Execute, &[]), shell("ls")] {
        let options = offered(&without_allow_once(request));

        assert_eq!(options.len(), 2);
        assert_eq!(options[0].kind, PermissionOptionKind::RejectOnce);
        assert_eq!(options[1].kind, PermissionOptionKind::AllowAlways);
        assert_eq!(options[1].option_id, "allow-always");
        assert_eq!(options[1].label, "Allow");
    }
}

#[tokio::test]
async fn a_plain_allow_answers_with_the_option_of_the_agent_and_records_no_grant() {
    let (_dir, engine) = temp_engine();
    let receiver = engine.park("perm-1".to_string(), without_allow_once(shell("ls")));

    assert!(engine.resolve("perm-1", "allow-always", PermissionOptionKind::AllowAlways));

    assert_eq!(
        receiver.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-always".to_string(),
            kind: PermissionOptionKind::AllowAlways,
            auto: false,
        }
    );
    assert!(engine.grants().is_empty());
    assert_eq!(engine.evaluate(&off(), &shell("ls")), Evaluation::Prompt);
}

// A mode switch is the agent's own choice list; its labels are the meaning.
#[tokio::test]
async fn a_mode_switch_keeps_the_options_of_the_agent() {
    let (_dir, engine) = temp_engine();
    let request = with_always(spec("Ready to code?", ToolKind::SwitchMode, &[]));
    assert_eq!(offered(&request), request.options);

    let receiver = engine.park("perm-1".to_string(), request);
    assert!(engine.resolve("perm-1", "allow-always", PermissionOptionKind::AllowAlways));
    assert_eq!(
        receiver.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-always".to_string(),
            kind: PermissionOptionKind::AllowAlways,
            auto: false,
        }
    );
}

#[tokio::test]
async fn always_allow_answers_the_agent_with_its_allow_once_option() {
    let (_dir, engine) = temp_engine();
    let receiver = engine.park("perm-1".to_string(), with_always(shell("ls")));

    assert!(engine.resolve("perm-1", "allow-always", PermissionOptionKind::AllowAlways));

    assert_eq!(
        receiver.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-once".to_string(),
            kind: PermissionOptionKind::AllowAlways,
            auto: false,
        }
    );
    assert_eq!(engine.grants().len(), 1);
}

// --- parking -------------------------------------------------------------

#[tokio::test]
async fn park_and_resolve_round_trip() {
    let (_dir, engine) = temp_engine();
    let request = spec("Bash", ToolKind::Execute, &["/vault/note.md"]);

    let receiver = engine.park("perm-1".to_string(), request);
    assert!(engine.resolve("perm-1", "allow-once", PermissionOptionKind::AllowOnce));

    assert_eq!(
        receiver.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-once".to_string(),
            kind: PermissionOptionKind::AllowOnce,
            auto: false,
        }
    );
}

#[tokio::test]
async fn resolve_is_false_for_an_unknown_request() {
    let (_dir, engine) = temp_engine();

    assert!(!engine.resolve("perm-missing", "allow-once", PermissionOptionKind::AllowOnce));
}

#[tokio::test]
async fn resolving_twice_only_answers_once() {
    let (_dir, engine) = temp_engine();
    let _receiver = engine.park(
        "perm-1".to_string(),
        spec("Bash", ToolKind::Execute, &["/vault/note.md"]),
    );

    assert!(engine.resolve("perm-1", "allow-once", PermissionOptionKind::AllowOnce));
    assert!(!engine.resolve("perm-1", "allow-once", PermissionOptionKind::AllowOnce));
}

#[tokio::test]
async fn cancel_unblocks_only_the_named_request() {
    let (_dir, engine) = temp_engine();
    let first = engine.park(
        "perm-1".to_string(),
        spec("Bash", ToolKind::Execute, &["/vault/a.md"]),
    );
    let second = engine.park(
        "perm-2".to_string(),
        spec("Edit", ToolKind::Edit, &["/vault/b.md"]),
    );

    assert!(engine.cancel("perm-1"));

    assert_eq!(first.await.unwrap(), ParkedDecision::Cancelled);
    assert!(!engine.resolve("perm-1", "allow-once", PermissionOptionKind::AllowOnce));
    // Cancelling one session's prompt leaves every other session's alone.
    assert!(engine.resolve("perm-2", "allow-once", PermissionOptionKind::AllowOnce));
    assert_eq!(
        second.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-once".to_string(),
            kind: PermissionOptionKind::AllowOnce,
            auto: false,
        }
    );
}

#[tokio::test]
async fn dropping_the_wait_releases_the_parked_entry() {
    let dir = tempfile::tempdir().unwrap();
    let engine = std::sync::Arc::new(engine(dir.path()));

    {
        let waiting =
            engine.await_decision("perm-1".to_string(), spec("Bash", ToolKind::Execute, &[]));
        futures_util::pin_mut!(waiting);
        // One poll parks the request; the drop below stands in for a session
        // teardown abandoning the prompt mid-flight.
        assert!(futures_util::poll!(waiting.as_mut()).is_pending());
    }

    assert!(
        !engine.resolve("perm-1", "allow-once", PermissionOptionKind::AllowOnce),
        "an abandoned wait must not strand its entry in the pending map"
    );
}

// --- flipping auto-approve onto a parked prompt (S4) ----------------------

#[tokio::test]
async fn resolve_auto_answers_a_parked_prompt_with_the_mildest_allow() {
    let (_dir, engine) = temp_engine();
    let mut request = spec("Edit", ToolKind::Edit, &["/vault/note.md"]);
    request.options = allow_options();

    let receiver = engine.park("perm-1".to_string(), request);
    let resolved = engine.resolve_auto("perm-1").expect("the request was parked");

    assert_eq!(resolved.name, "Edit");
    assert_eq!(
        receiver.await.unwrap(),
        ParkedDecision::Selected {
            option_id: "allow-once".to_string(),
            kind: PermissionOptionKind::AllowOnce,
            // The transcript must say the flip answered this, not the user.
            auto: true,
        }
    );
}

#[tokio::test]
async fn resolve_auto_persists_no_grant() {
    let (_dir, engine) = temp_engine();
    let mut request = spec("Edit", ToolKind::Edit, &["/vault/notes/a.md"]);
    request.options = vec![PermissionOptionSpec {
        option_id: "allow-always".to_string(),
        label: "Always allow".to_string(),
        kind: PermissionOptionKind::AllowAlways,
    }];

    let receiver = engine.park("perm-1".to_string(), request);
    assert!(engine.resolve_auto("perm-1").is_some());
    let _ = receiver.await;

    // A session-scoped flip must not leave a grant that outlives the session.
    assert!(engine.grants().is_empty());
}

#[tokio::test]
async fn resolve_auto_cancels_a_prompt_with_no_allow_on_offer() {
    let (_dir, engine) = temp_engine();
    let mut request = spec("Edit", ToolKind::Edit, &["/vault/note.md"]);
    request.options = vec![PermissionOptionSpec {
        option_id: "reject".to_string(),
        label: "Deny".to_string(),
        kind: PermissionOptionKind::RejectOnce,
    }];

    let receiver = engine.park("perm-1".to_string(), request);
    assert!(engine.resolve_auto("perm-1").is_some());

    assert_eq!(receiver.await.unwrap(), ParkedDecision::Cancelled);
}

#[tokio::test]
async fn resolve_auto_is_none_for_an_unknown_request() {
    let (_dir, engine) = temp_engine();

    assert!(engine.resolve_auto("perm-missing").is_none());
}

/// The answers of a flip that runs right after `ask` returns, before the wait
/// is polled: this is what `agent_run_set_auto_approve` does.
fn flip_on(engine: &PermissionEngine, policy: &SessionPolicy) {
    policy.set_auto_approve(true);
    engine.resolve_parked(policy);
}

#[tokio::test]
async fn a_flip_just_before_or_just_after_the_park_answers_the_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let engine = std::sync::Arc::new(engine(dir.path()));

    for flips_first in [true, false] {
        let policy = std::sync::Arc::new(off());
        let request = with_always(spec("Edit", ToolKind::Edit, &["/vault/a.md"]));
        assert_eq!(engine.evaluate(&policy, &request), Evaluation::Prompt);

        if flips_first {
            flip_on(&engine, &policy);
        }
        let waiting = engine.ask(&policy, "perm-1".to_string(), request);
        if !flips_first {
            flip_on(&engine, &policy);
        }

        let outcome = tokio::time::timeout(std::time::Duration::from_secs(5), waiting)
            .await
            .expect("the flip answers the prompt");
        assert_eq!(
            outcome,
            ParkOutcome::Selected {
                option_id: "allow-once".to_string(),
                kind: PermissionOptionKind::AllowOnce,
                auto: true,
            },
            "flips_first: {flips_first}"
        );
        assert!(policy.take_parked().is_empty());
    }
}

#[tokio::test]
async fn a_flip_leaves_a_plan_for_the_user_to_answer() {
    let dir = tempfile::tempdir().unwrap();
    let engine = std::sync::Arc::new(engine(dir.path()));

    for flips_first in [true, false] {
        let policy = std::sync::Arc::new(off());
        let plan = with_always(spec("Ready to code?", ToolKind::SwitchMode, &[]));
        if flips_first {
            flip_on(&engine, &policy);
        }
        let waiting = engine.ask(&policy, "perm-1".to_string(), plan);
        if !flips_first {
            flip_on(&engine, &policy);
        }

        assert!(
            engine.resolve("perm-1", "allow-always", PermissionOptionKind::AllowAlways),
            "the plan still waits, flips_first: {flips_first}"
        );
        assert_eq!(
            waiting.await,
            ParkOutcome::Selected {
                option_id: "allow-always".to_string(),
                kind: PermissionOptionKind::AllowAlways,
                auto: false,
            }
        );
        assert!(engine.grants().is_empty());
    }
}

// A stopped turn cancels what the policy lists, so a plan must stay listed.
#[tokio::test]
async fn a_flip_answers_the_other_prompts_and_keeps_the_plan_listed() {
    let dir = tempfile::tempdir().unwrap();
    let engine = std::sync::Arc::new(engine(dir.path()));
    let policy = std::sync::Arc::new(off());
    let plan = with_always(spec("Ready to code?", ToolKind::SwitchMode, &[]));
    let edit = with_always(spec("Edit", ToolKind::Edit, &["/vault/a.md"]));
    let _plan = engine.ask(&policy, "plan".to_string(), plan);
    let edit = engine.ask(&policy, "edit".to_string(), edit);

    flip_on(&engine, &policy);

    assert!(matches!(edit.await, ParkOutcome::Selected { auto: true, .. }));
    assert_eq!(policy.take_parked(), vec!["plan".to_string()]);
    assert!(engine.cancel("plan"));
}

// --- recording choices ---------------------------------------------------

#[tokio::test]
async fn allow_always_persists_a_grant_scoped_to_the_common_directory() {
    let dir = tempfile::tempdir().unwrap();
    let engine = engine(dir.path());
    let receiver = engine.park(
        "perm-1".to_string(),
        spec(
            "Edit",
            ToolKind::Edit,
            &["/vault/notes/a.md", "/vault/notes/deep/b.md"],
        ),
    );

    assert!(engine.resolve("perm-1", "allow-always", PermissionOptionKind::AllowAlways));
    let _ = receiver.await;

    let grants = engine.grants();
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0].agent_id, AGENT);
    assert_eq!(grants[0].vault_path, VAULT);
    assert_eq!(
        grants[0].description,
        "Edit in \"notes\" and its subfolders (vault \"vault\")"
    );

    // S10: the grant is what makes the next identical call auto-allow even
    // with auto-approve off.
    let next = spec("Edit", ToolKind::Edit, &["/vault/notes/a.md"]);
    assert_eq!(
        engine.evaluate(&off(), &next),
        Evaluation::Allow
    );
}

#[tokio::test]
async fn allow_once_and_rejections_persist_nothing() {
    let (_dir, engine) = temp_engine();

    for kind in [
        PermissionOptionKind::AllowOnce,
        PermissionOptionKind::RejectOnce,
        PermissionOptionKind::RejectAlways,
    ] {
        let receiver = engine.park(
            "perm-1".to_string(),
            spec("Edit", ToolKind::Edit, &["/vault/notes/a.md"]),
        );
        assert!(engine.resolve("perm-1", "option", kind));
        let _ = receiver.await;
    }

    assert!(engine.grants().is_empty());
}

#[test]
fn a_named_tool_with_no_path_is_granted_for_its_pathless_calls_only() {
    let (_dir, engine) = temp_engine();
    always_allow(&engine, &spec("mcp__todo__add", ToolKind::Other, &[]));

    for (name, paths, expected) in [
        ("mcp__todo__add", vec![], Evaluation::Allow),
        ("mcp__todo__add", vec!["/vault/a.md"], Evaluation::Prompt),
        ("mcp__todo__drop", vec![], Evaluation::Prompt),
    ] {
        let call = spec(name, ToolKind::Other, &paths);
        assert_eq!(engine.evaluate(&off(), &call), expected, "{name} {paths:?}");
    }
}

#[test]
fn engine_revoke_removes_a_grant_and_restores_prompting() {
    let (_dir, engine) = temp_engine();
    engine.record_choice(
        &shell("ls"),
        PermissionOptionKind::AllowAlways,
    );

    let id = engine.grants()[0].id.clone();
    engine.revoke(&id).unwrap();

    assert!(engine.grants().is_empty());
    assert_eq!(
        engine.evaluate(&off(), &shell("ls")),
        Evaluation::Prompt
    );
}

// --- store ---------------------------------------------------------------

fn store_path(dir: &Path) -> std::path::PathBuf {
    dir.join("acp-permissions.json")
}

fn command_scope(command: &str) -> GrantScope {
    GrantScope::Command {
        command: command.to_string(),
        dir: Some(VAULT.into()),
        inputs: None,
    }
}

fn folder_scope(tool: GrantTool, path: &str) -> GrantScope {
    GrantScope::Folder {
        tool,
        path: path.into(),
    }
}

fn write_grants(dir: &Path, scopes: &[GrantScope]) {
    let mut store = GrantStore::load(dir);
    for scope in scopes {
        store.insert_grant(AGENT, Path::new(VAULT), scope.clone());
    }
    store.pending_write().unwrap().commit().unwrap();
}

#[test]
fn store_round_trips_every_scope_through_disk() {
    let dir = tempfile::tempdir().unwrap();
    let scopes = [
        command_scope("ls"),
        GrantScope::Command {
            command: "ls".to_string(),
            dir: Some(VAULT.into()),
            inputs: Some("{\"args\":[\"-la\"]}".to_string()),
        },
        GrantScope::Command {
            command: "ls".to_string(),
            dir: None,
            inputs: None,
        },
        folder_scope(GrantTool::Named("edit_note".to_string()), "/vault/notes"),
        folder_scope(GrantTool::Kind(ToolKind::Edit), "/vault/notes"),
        GrantScope::Host {
            host: "example.com".to_string(),
        },
        GrantScope::WebSearch,
        GrantScope::Tool {
            name: "mcp__todo__add".to_string(),
        },
    ];
    write_grants(dir.path(), &scopes);

    let store = GrantStore::load(dir.path());
    assert_eq!(store.grants().len(), scopes.len());
    for scope in &scopes {
        assert!(store.has_grant(AGENT, Path::new(VAULT), scope), "{scope:?}");
        assert!(!store.has_grant(AGENT, Path::new("/other"), scope), "{scope:?}");
    }
}

#[test]
fn re_granting_the_same_scope_does_not_duplicate() {
    let dir = tempfile::tempdir().unwrap();
    write_grants(dir.path(), &[command_scope("ls"), command_scope("ls")]);

    assert_eq!(GrantStore::load(dir.path()).grants().len(), 1);
}

#[test]
fn a_corrupt_store_loads_empty() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(store_path(dir.path()), "{not json").unwrap();

    assert!(GrantStore::load(dir.path()).grants().is_empty());
}

#[test]
fn an_unsupported_version_loads_empty_and_leaves_the_file_alone() {
    let dir = tempfile::tempdir().unwrap();
    let raw = r#"{"version":3,"grants":[{"agent_id":"claude-code","reach":"future"}]}"#;
    std::fs::write(store_path(dir.path()), raw).unwrap();

    let store = GrantStore::load(dir.path());

    assert!(store.grants().is_empty());
    assert_eq!(
        std::fs::read_to_string(store_path(dir.path())).unwrap(),
        raw,
        "loading must never rewrite a store it does not understand"
    );
}

// Version 1 grants name no vault, so no scope is left to honour them in.
#[test]
fn version_1_grants_are_ignored_and_stay_on_disk_until_the_next_grant() {
    let dir = tempfile::tempdir().unwrap();
    let raw = r#"{"version":1,"grants":[
        {"id":"a","agent_id":"claude-code","tool_name":"ls","kind":"execute","path_prefix":null,"granted_at":1},
        {"id":"b","agent_id":"claude-code","tool_name":"Edit","kind":"edit","path_prefix":"/vault/notes","granted_at":1}]}"#;
    std::fs::write(store_path(dir.path()), raw).unwrap();

    let engine = engine(dir.path());
    assert!(engine.grants().is_empty());
    for call in [shell("ls"), spec("Edit", ToolKind::Edit, &["/vault/notes/a.md"])] {
        assert_eq!(engine.evaluate(&off(), &call), Evaluation::Prompt, "{}", call.name);
    }
    assert_eq!(std::fs::read_to_string(store_path(dir.path())).unwrap(), raw);

    always_allow(&engine, &shell("pwd"));
    assert_eq!(GrantStore::load(dir.path()).grants().len(), 1);
}

#[test]
fn writing_a_grant_leaves_valid_version_2_json_and_no_temp_file() {
    let dir = tempfile::tempdir().unwrap();
    write_grants(dir.path(), &[command_scope("ls")]);

    let raw = std::fs::read_to_string(store_path(dir.path())).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();

    assert_eq!(parsed["version"], 2);
    assert_eq!(parsed["grants"][0]["vault_path"], VAULT);
    assert_eq!(parsed["grants"][0]["scope"]["command"], "ls");
    assert!(!dir.path().join("acp-permissions.json.tmp").exists());
}

#[test]
fn store_revoke_removes_the_matching_grant_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    write_grants(dir.path(), &[command_scope("ls"), command_scope("pwd")]);
    let mut store = GrantStore::load(dir.path());
    let first = store.grants()[0].id.clone();
    store.revoke(&first).unwrap();

    let grants = GrantStore::load(dir.path()).grants();
    assert_eq!(grants.len(), 1);
    assert!(grants[0].description.ends_with(": pwd"));
}

#[test]
fn revoking_something_unknown_is_a_no_op() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = GrantStore::load(dir.path());

    store.revoke("no-such-grant").unwrap();

    assert!(!store_path(dir.path()).exists());
}
