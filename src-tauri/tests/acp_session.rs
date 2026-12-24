#![cfg(unix)]

use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::features::ai::acp::session::{spawn_acp_session, spawn_acp_session_on};
use crate::features::ai::acp::{
    agent_def::AcpLaunch, AcpSessionConfig, AcpSessionManager, EarlierContext, EventSink, SessionHandle,
    SessionLimits,
};
use crate::features::ai::agent_stream::{AgentEvent, PermissionOptionKind};
use crate::features::ai::harness::MutatingToolSet;
use crate::features::ai::permissions::{PermissionEngine, SessionPolicy};
use crate::features::mcp::router::McpRouter;

const WAIT: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_millis(300);
const FAR: Duration = Duration::from_secs(60);
const SOON: Duration = Duration::from_millis(300);

const PATIENT: SessionLimits = SessionLimits {
    handshake: FAR,
    resume: FAR,
    cancel_grace: FAR,
};

struct FakeAgent {
    dir: tempfile::TempDir,
    mode: &'static str,
}

impl FakeAgent {
    fn new(mode: &'static str) -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            mode,
        }
    }

    fn log_path(&self) -> PathBuf {
        self.dir.path().join("received.jsonl")
    }

    fn config(&self, limits: SessionLimits) -> AcpSessionConfig {
        let script =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_acp_agent.sh");
        AcpSessionConfig {
            chat_key: "chat".to_string(),
            earlier: EarlierContext::default(),
            launch: AcpLaunch {
                command: "/bin/sh".to_string(),
                args: vec![
                    script.display().to_string(),
                    self.mode.to_string(),
                    self.log_path().display().to_string(),
                ],
            },
            cwd: self.dir.path().display().to_string(),
            path_env: std::env::var("PATH").unwrap_or_default(),
            mcp_port: 1,
            mcp_token: "token".to_string(),
            policy: Arc::default(),
            mutating: MutatingToolSet::from_catalog(&[]),
            agent_id: "claude".to_string(),
            permissions: Arc::new(PermissionEngine::new(self.dir.path())),
            limits,
        }
    }

    fn spawn(&self, limits: SessionLimits) -> SessionHandle {
        spawn_acp_session(self.config(limits)).unwrap()
    }

    fn received(&self) -> String {
        std::fs::read_to_string(self.log_path()).unwrap_or_default()
    }

    fn received_count(&self, needle: &str) -> usize {
        self.received().matches(needle).count()
    }

    fn is_running(&self) -> bool {
        let pid = std::fs::read_to_string(self.log_path().with_extension("jsonl.pid")).unwrap();
        std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .output()
            .unwrap()
            .status
            .success()
    }
}

struct Turn {
    events: Receiver<AgentEvent>,
    seen: Vec<AgentEvent>,
}

fn start_turn(handle: &SessionHandle, turn_id: &str) -> Turn {
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let sink: EventSink = Arc::new(move |event| {
        let _ = tx.lock().unwrap().send(event);
    });
    handle
        .prompt(turn_id.to_string(), "hi".to_string(), Vec::new(), sink)
        .unwrap();
    Turn {
        events,
        seen: Vec::new(),
    }
}

fn is_end(event: &AgentEvent) -> bool {
    matches!(event, AgentEvent::Done { .. } | AgentEvent::Error { .. })
}

impl Turn {
    fn wait_for(&mut self, what: &str, matches: impl Fn(&AgentEvent) -> bool) -> AgentEvent {
        loop {
            match self.events.recv_timeout(WAIT) {
                Ok(event) => {
                    self.seen.push(event.clone());
                    if matches(&event) {
                        return event;
                    }
                }
                Err(e) => panic!("no {what} ({e}); events so far: {:?}", self.seen),
            }
        }
    }

    fn end(&mut self) -> AgentEvent {
        let end = self.wait_for("end of turn", is_end);
        while let Ok(event) = self.events.recv_timeout(QUIET) {
            assert!(!is_end(&event), "a turn ended twice: {end:?}, {event:?}");
        }
        end
    }

    fn end_error(&mut self) -> String {
        match self.end() {
            AgentEvent::Error { message } => message,
            other => panic!("expected an error, got {other:?}"),
        }
    }

    fn assert_still_running(&mut self) {
        match self.events.recv_timeout(QUIET) {
            Err(RecvTimeoutError::Timeout) => {}
            other => panic!("expected no event, got {other:?}"),
        }
    }

    fn wait_for_permission_requests(&mut self, count: usize) {
        for _ in 0..count {
            self.wait_for("permission request", |event| {
                matches!(event, AgentEvent::PermissionRequest { .. })
            });
        }
    }

    fn cancelled_permissions(&self) -> usize {
        self.seen
            .iter()
            .filter(|event| {
                matches!(event, AgentEvent::PermissionResolved { outcome, .. } if outcome == "cancelled")
            })
            .count()
    }
}

fn eventually(what: &str, mut ready: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < WAIT, "never happened: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn wait_for_prompt(agent: &FakeAgent) {
    eventually("the agent receives the prompt", || {
        agent.received_count("session/prompt") > 0
    });
}

// --- cancel --------------------------------------------------------------

#[test]
fn cancel_before_the_first_chunk_reaches_the_agent_and_ends_the_turn() {
    let agent = FakeAgent::new("silent");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);

    handle.cancel("turn-1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
    assert_eq!(agent.received_count("session/cancel"), 1);
    assert!(handle.is_alive(), "the session serves the next turn");
}

#[test]
fn cancel_during_a_tool_call_reaches_the_agent_and_ends_the_turn() {
    let agent = FakeAgent::new("tool_call");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");
    turn.wait_for("tool start", |event| {
        matches!(event, AgentEvent::ToolStart { .. })
    });

    handle.cancel("turn-1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
    assert_eq!(agent.received_count("session/cancel"), 1);
}

#[test]
fn cancel_after_the_turn_ended_does_nothing() {
    let agent = FakeAgent::new("finish");
    let handle = agent.spawn(PATIENT);
    assert!(matches!(
        start_turn(&handle, "turn-1").end(),
        AgentEvent::Done { .. }
    ));

    handle.cancel("turn-1".to_string()).unwrap();

    assert!(matches!(
        start_turn(&handle, "turn-2").end(),
        AgentEvent::Done { .. }
    ));
    assert_eq!(agent.received_count("session/cancel"), 0);
}

#[test]
fn cancel_answers_each_open_permission_prompt_before_the_turn_ends() {
    let agent = FakeAgent::new("two_asks");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");
    turn.wait_for_permission_requests(2);

    handle.cancel("turn-1".to_string()).unwrap();
    turn.wait_for("end of turn", is_end);

    assert_eq!(turn.cancelled_permissions(), 2);
    assert_eq!(agent.received_count(r#""outcome":"cancelled""#), 2);
}

#[test]
fn a_permission_request_after_the_cancel_is_answered_without_a_prompt() {
    let agent = FakeAgent::new("ask_after_cancel");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);

    handle.cancel("turn-1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
    assert!(!turn
        .seen
        .iter()
        .any(|event| matches!(event, AgentEvent::PermissionRequest { .. })));
    assert_eq!(agent.received_count(r#""outcome":"cancelled""#), 1);
}

#[test]
fn each_answer_to_a_cancel_reads_as_aborted() {
    for mode in ["fail_on_cancel", "end_turn_on_cancel"] {
        let agent = FakeAgent::new(mode);
        let handle = agent.spawn(PATIENT);
        let mut turn = start_turn(&handle, "turn-1");
        wait_for_prompt(&agent);

        handle.cancel("turn-1".to_string()).unwrap();

        assert_eq!(turn.end_error(), "aborted", "{mode}");
    }
}

#[test]
fn an_agent_that_ignores_the_cancel_is_killed_before_the_turn_ends() {
    let agent = FakeAgent::new("ignore_cancel");
    let handle = agent.spawn(SessionLimits {
        cancel_grace: SOON,
        ..PATIENT
    });
    let mut turn = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);

    handle.cancel("turn-1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
    eventually("the agent process stops", || !agent.is_running());
    eventually("the session closes", || !handle.is_alive());
}

#[test]
fn cancel_of_a_waiting_turn_leaves_the_running_turn_alone() {
    let agent = FakeAgent::new("silent");
    let handle = agent.spawn(PATIENT);
    let mut running = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);
    running.wait_for("init", |event| matches!(event, AgentEvent::Init { .. }));
    let mut waiting = start_turn(&handle, "turn-2");

    handle.cancel("turn-2".to_string()).unwrap();

    assert_eq!(waiting.end_error(), "aborted");
    running.assert_still_running();
    assert_eq!(agent.received_count("session/cancel"), 0);
    assert_eq!(agent.received_count("session/prompt"), 1);
}

#[test]
fn cancel_during_the_handshake_ends_the_turn_without_a_prompt() {
    let agent = FakeAgent::new("mute_at_start");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");

    handle.cancel("turn-1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
    eventually("the session closes", || !handle.is_alive());
}

// --- shutdown and exit ---------------------------------------------------

#[test]
fn shutdown_during_a_turn_kills_the_agent_and_ends_the_turn() {
    let agent = FakeAgent::new("silent");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);

    handle.shutdown();

    assert_eq!(turn.end_error(), "the ACP agent session has stopped");
    eventually("the agent process stops", || !agent.is_running());
}

#[test]
fn an_agent_that_exits_in_a_turn_ends_it_once_and_closes_the_session() {
    for (mode, expected) in [
        ("exit_in_turn", "adapter exploded"),
        ("clean_exit_in_turn", ""),
    ] {
        let agent = FakeAgent::new(mode);
        let handle = agent.spawn(PATIENT);
        let mut turn = start_turn(&handle, "turn-1");

        let message = turn.end_error();

        assert!(message.contains(expected), "{mode}: {message}");
        eventually("the session closes", || !handle.is_alive());
    }
}

#[test]
fn a_turn_that_ends_with_an_open_prompt_does_not_leave_it_waiting() {
    let agent = FakeAgent::new("ask_then_finish");
    let handle = agent.spawn(PATIENT);
    let mut turn = start_turn(&handle, "turn-1");

    turn.wait_for("end of turn", is_end);

    eventually("the agent receives an answer", || {
        agent.received_count(r#""outcome":"cancelled""#) == 1
    });
}

#[test]
fn the_reaper_leaves_a_session_with_a_turn_in_progress() {
    let agent = FakeAgent::new("silent");
    let manager = AcpSessionManager::default();
    let (handle, _) = manager
        .get_or_spawn("chat", "agent", agent.config(PATIENT), Box::new(|| {}))
        .unwrap();
    let mut turn = start_turn(&handle, "turn-1");
    wait_for_prompt(&agent);

    assert_eq!(manager.reap_idle(Duration::ZERO), 0);

    handle.cancel("turn-1".to_string()).unwrap();
    turn.end();
    assert_eq!(manager.reap_idle(FAR), 0, "idle time starts at the end");
    assert_eq!(manager.reap_idle(Duration::ZERO), 1);
}

// --- start failure -------------------------------------------------------

#[test]
fn a_start_failure_ends_the_waiting_turn_with_its_cause() {
    for (mode, expected) in [
        ("exit_at_start", "adapter exploded"),
        ("auth_required", "log in"),
    ] {
        let agent = FakeAgent::new(mode);
        let handle = agent.spawn(PATIENT);
        let mut turn = start_turn(&handle, "turn-1");

        let message = turn.end_error();

        assert!(message.contains(expected), "{mode}: {message}");
        eventually("the session closes", || !handle.is_alive());
    }
}

#[test]
fn a_command_that_cannot_run_ends_the_waiting_turn_with_an_error() {
    let agent = FakeAgent::new("finish");
    let mut config = agent.config(PATIENT);
    config.launch.command = "/nonexistent/acp-agent".to_string();
    let handle = spawn_acp_session(config).unwrap();
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let sent = handle.prompt(
        "turn-1".to_string(),
        "hi".to_string(),
        Vec::new(),
        Arc::new(move |event| {
            let _ = tx.lock().unwrap().send(event);
        }),
    );

    if sent.is_ok() {
        let event = events.recv_timeout(WAIT);
        assert!(matches!(event, Ok(AgentEvent::Error { .. })), "{event:?}");
    }
}

#[test]
fn an_agent_that_never_answers_the_handshake_ends_the_turn_with_an_error() {
    let agent = FakeAgent::new("mute_at_start");
    let handle = agent.spawn(SessionLimits {
        handshake: SOON,
        ..PATIENT
    });
    let mut turn = start_turn(&handle, "turn-1");

    let message = turn.end_error();

    assert!(message.contains("did not start"), "{message}");
    eventually("the session closes", || !handle.is_alive());
}

// --- failure of the session thread ---------------------------------------

/// A session whose runtime build runs `outcome` once a turn is waiting.
fn session_with_failing_runtime(
    agent: &FakeAgent,
    outcome: impl FnOnce() -> std::io::Result<tokio::runtime::Runtime> + Send + 'static,
) -> (SessionHandle, std::sync::mpsc::Sender<()>) {
    let (release, released) = channel();
    let handle = spawn_acp_session_on(agent.config(PATIENT), move || {
        released.recv_timeout(WAIT).unwrap();
        outcome()
    })
    .unwrap();
    (handle, release)
}

#[test]
fn a_runtime_that_does_not_start_ends_each_waiting_turn_with_its_cause() {
    let agent = FakeAgent::new("silent");
    let (handle, release) = session_with_failing_runtime(&agent, || {
        Err(std::io::Error::other("too many open files"))
    });
    let mut first = start_turn(&handle, "turn-1");
    let mut second = start_turn(&handle, "turn-2");

    release.send(()).unwrap();

    for turn in [&mut first, &mut second] {
        assert_eq!(
            turn.end_error(),
            "Carbide could not start the ACP agent session: too many open files"
        );
    }
    eventually("the session closes", || !handle.is_alive());
}

#[test]
fn a_panic_before_the_first_turn_ends_the_waiting_turn_with_an_error() {
    let agent = FakeAgent::new("silent");
    let (handle, release) = session_with_failing_runtime(&agent, || {
        std::panic::resume_unwind(Box::new("session thread failure"))
    });
    let mut turn = start_turn(&handle, "turn-1");

    release.send(()).unwrap();

    assert_eq!(turn.end_error(), "the ACP agent session has stopped");
}

#[test]
fn a_prompt_that_the_session_refuses_sends_no_event() {
    let agent = FakeAgent::new("silent");
    let handle = agent.spawn(PATIENT);
    handle.shutdown();
    eventually("the session closes", || !handle.is_alive());
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let sink: EventSink = Arc::new(move |event| {
        let _ = tx.lock().unwrap().send(event);
    });

    assert!(handle
        .prompt("turn-1".to_string(), "hi".to_string(), Vec::new(), sink)
        .is_err());

    assert_eq!(events.recv_timeout(QUIET), Err(RecvTimeoutError::Disconnected));
}

#[test]
fn a_panic_of_the_session_thread_in_a_turn_ends_the_turn_with_an_error() {
    let agent = FakeAgent::new("silent");
    let handle = agent.spawn(PATIENT);
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let sink: EventSink = Arc::new(move |event| {
        let is_init = matches!(event, AgentEvent::Init { .. });
        let _ = tx.lock().unwrap().send(event);
        if is_init {
            std::panic::resume_unwind(Box::new("session thread failure"));
        }
    });
    handle
        .prompt("turn-1".to_string(), "hi".to_string(), Vec::new(), sink)
        .unwrap();
    let mut turn = Turn {
        events,
        seen: Vec::new(),
    };
    let mut waiting = start_turn(&handle, "turn-2");

    assert_eq!(turn.end_error(), "the ACP agent session has stopped");
    assert_eq!(waiting.end_error(), "the ACP agent session has stopped");
    eventually("the session closes", || !handle.is_alive());
}

// --- a plan ---------------------------------------------------------------

#[test]
fn a_plan_waits_for_the_user_while_auto_approve_is_on() {
    let agent = FakeAgent::new("plan");
    let config = agent.config(PATIENT);
    config.policy.set_auto_approve(true);
    let engine = config.permissions.clone();
    let handle = spawn_acp_session(config).unwrap();
    let mut turn = start_turn(&handle, "t1");

    let asked = turn.wait_for("the plan prompt", |event| {
        is_end(event) || matches!(event, AgentEvent::PermissionRequest { .. })
    });
    let AgentEvent::PermissionRequest { request_id, options, .. } = asked else {
        panic!("the plan was answered with no prompt: {:?}", turn.seen);
    };
    let offered: Vec<_> = options.iter().map(|option| option.option_id.as_str()).collect();
    assert_eq!(offered, ["auto", "acceptEdits", "default", "plan"]);
    turn.assert_still_running();

    assert!(engine.resolve(&request_id, "acceptEdits", PermissionOptionKind::AllowAlways));
    assert!(matches!(turn.end(), AgentEvent::Done { .. }));
    assert_eq!(agent.received_count(r#""optionId":"acceptEdits""#), 1);
}

#[test]
fn a_stop_ends_a_turn_that_waits_on_a_plan() {
    let agent = FakeAgent::new("plan");
    let config = agent.config(PATIENT);
    config.policy.set_auto_approve(true);
    let handle = spawn_acp_session(config).unwrap();
    let mut turn = start_turn(&handle, "t1");
    turn.wait_for_permission_requests(1);

    handle.cancel("t1".to_string()).unwrap();

    assert_eq!(turn.end_error(), "aborted");
}

// --- why a turn ended -----------------------------------------------------

#[test]
fn the_end_of_a_turn_says_why_the_agent_stopped() {
    for (mode, reason) in [
        ("stops_with_max_tokens", Some("max_tokens")),
        ("stops_with_max_turn_requests", Some("max_turn_requests")),
        ("stops_with_refusal", Some("refusal")),
        ("stops_with_end_turn", None),
    ] {
        let agent = FakeAgent::new(mode);
        let handle = agent.spawn(PATIENT);
        let end = serde_json::to_value(start_turn(&handle, "t1").end()).unwrap();

        assert_eq!(end["type"], "done", "{mode}");
        assert_eq!(end["stats"]["stop_reason"].as_str(), reason, "{mode}");
    }
}

#[test]
fn an_agent_that_speaks_another_protocol_version_is_closed_with_the_cause() {
    for (mode, version) in [("speaks_version_2", "2"), ("speaks_version_0", "0")] {
        let agent = FakeAgent::new(mode);
        let handle = agent.spawn(PATIENT);
        let message = start_turn(&handle, "t1").end_error();

        assert!(
            message.contains(&format!("version {version}")) && message.contains("version 1"),
            "{message}"
        );
        assert_eq!(agent.received_count(r#""method":"session/new""#), 0, "{mode}");
        eventually("the agent process ends", || !agent.is_running());
    }
}

// --- the input that an approval pays for ----------------------------------

struct ApprovedCall {
    shown_input: String,
    shown_paths: Vec<String>,
    policy: Arc<SessionPolicy>,
}

fn approve_note_call(mode: &'static str) -> ApprovedCall {
    let agent = FakeAgent::new(mode);
    let mut config = agent.config(PATIENT);
    config.mutating = MutatingToolSet::from_catalog(&McpRouter::new().tool_definitions_public());
    let policy = config.policy.clone();
    let permissions = config.permissions.clone();
    let handle = spawn_acp_session(config).unwrap();
    let mut turn = start_turn(&handle, "turn-1");
    let request = turn.wait_for("permission request", |event| {
        matches!(event, AgentEvent::PermissionRequest { .. })
    });
    let AgentEvent::PermissionRequest { request_id, input_summary, paths, .. } = request else {
        unreachable!()
    };
    assert!(permissions.resolve(&request_id, "yes", PermissionOptionKind::AllowOnce));
    turn.end();
    ApprovedCall { shown_input: input_summary, shown_paths: paths, policy }
}

fn pays_for(policy: &SessionPolicy, path: &str) -> bool {
    let arguments = serde_json::json!({ "path": path, "content": "x" });
    policy.consume_ticket("update_note", Some(&arguments), false)
}

#[test]
fn an_approval_pays_for_the_input_that_the_prompt_shows() {
    for mode in [
        "note_ask_states_nothing",
        "note_ask_states_null",
        "note_ask_states_empty",
        "note_update_states_input",
        "note_ask_states_other",
    ] {
        let call = approve_note_call(mode);

        assert!(call.shown_input.contains("a.md"), "{mode}: {}", call.shown_input);
        assert_eq!(call.shown_paths, ["a.md"], "{mode}");
        assert!(!pays_for(&call.policy, "b.md"), "{mode}");
        assert!(pays_for(&call.policy, "a.md"), "{mode}");
    }
}

#[test]
fn an_approval_of_a_call_whose_input_was_never_stated_pays_for_one_call() {
    let call = approve_note_call("note_input_is_never_stated");

    assert!(call.shown_input.contains("did not state the input"), "{}", call.shown_input);
    assert!(pays_for(&call.policy, "b.md"));
    assert!(!pays_for(&call.policy, "b.md"));
}
