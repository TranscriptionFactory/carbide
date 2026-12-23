#![cfg(unix)]

use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::features::ai::acp::{
    agent_def::AcpLaunch, chat_key, AcpSessionConfig, AcpSessionManager, ChatSessionRef,
    EarlierContext, EventSink, SessionHandle, SessionLimits,
};
use crate::features::ai::agent_stream::AgentEvent;
use crate::features::ai::harness::MutatingToolSet;
use crate::features::ai::permissions::PermissionEngine;
use crate::features::ai::stream::{AiMessage, AiMessageContent};

const WAIT: Duration = Duration::from_secs(10);
const FAR: Duration = Duration::from_secs(60);
const LIMITS: SessionLimits = SessionLimits {
    handshake: FAR,
    resume: FAR,
    cancel_grace: FAR,
};
const RESUME_LIMIT: Duration = Duration::from_millis(500);
const NOTICE: &str = "could not continue its earlier session";
const EARLIER_QUESTION: &str = "list the open tasks";
const EARLIER_ANSWER: &str = "there are two lists";

struct Chat {
    dir: tempfile::TempDir,
    mode: &'static str,
    agent_id: &'static str,
    manager: AcpSessionManager,
    limits: SessionLimits,
}

struct TurnResult {
    events: Vec<AgentEvent>,
}

fn message(role: &str, text: &str) -> AiMessage {
    AiMessage {
        role: role.to_string(),
        content: AiMessageContent::Text(text.to_string()),
        tool_calls: None,
        tool_call_id: None,
    }
}

fn earlier_messages() -> Vec<AiMessage> {
    vec![
        message("user", EARLIER_QUESTION),
        message("assistant", EARLIER_ANSWER),
    ]
}

impl Chat {
    fn new(mode: &'static str) -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            mode,
            agent_id: "claude",
            manager: AcpSessionManager::default(),
            limits: LIMITS,
        }
    }

    fn log_path(&self) -> PathBuf {
        self.dir.path().join("received.jsonl")
    }

    fn acquire(&self, stored_id: Option<&str>) -> SessionHandle {
        let key = chat_key(stored_id.unwrap_or("request-1"));
        let script =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_acp_agent.sh");
        let config = AcpSessionConfig {
            chat_key: key.clone(),
            earlier: EarlierContext::new(stored_id, self.agent_id),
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
            agent_id: self.agent_id.to_string(),
            permissions: Arc::new(PermissionEngine::new(self.dir.path())),
            limits: self.limits,
        };
        self.manager
            .get_or_spawn(&key, self.agent_id, config, Box::new(|| {}))
            .unwrap()
            .0
    }

    fn turn(&self, stored_id: Option<&str>, history: Vec<AiMessage>, text: &str) -> TurnResult {
        let (sink, events) = recording_sink();
        self.acquire(stored_id)
            .prompt("turn".to_string(), text.to_string(), history, sink)
            .unwrap();
        TurnResult::collect(&events)
    }

    fn first_turn(&self) -> String {
        let first = self.turn(None, Vec::new(), EARLIER_QUESTION);
        assert!(first.is_done(), "{:?}", first.events);
        first.announced_id().expect("the first turn announces an id")
    }

    fn reach_idle_limit(&self) {
        std::thread::sleep(Duration::from_millis(5));
        assert_eq!(self.manager.reap_idle(Duration::from_millis(1)), 1);
    }

    fn stop_in_resume(&self, stored_id: &str) {
        let (sink, events) = recording_sink();
        let handle = self.acquire(Some(stored_id));
        handle
            .prompt(
                "stopped".to_string(),
                "stopped".to_string(),
                earlier_messages(),
                sink,
            )
            .unwrap();
        wait_until("the resume request", || !self.requests("session/resume").is_empty());
        handle.cancel("stopped".to_string()).unwrap();
        assert_eq!(TurnResult::collect(&events).error(), "aborted");
    }

    fn reap_dead_session(&self) {
        wait_until("the reaper", || self.manager.reap_idle(FAR) == 1);
    }

    fn restart_app(&mut self) {
        self.manager.shutdown_all();
        self.manager = AcpSessionManager::default();
    }

    fn requests(&self, method: &str) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.log_path())
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .filter(|request| request["method"] == method)
            .collect()
    }

    fn prompt_text(&self, index: usize) -> String {
        self.requests("session/prompt")[index]["params"]["prompt"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| block["text"].as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < deadline, "waited too long for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn recording_sink() -> (EventSink, Receiver<AgentEvent>) {
    let (tx, events) = channel();
    let tx = Mutex::new(tx);
    let sink: EventSink = Arc::new(move |event| {
        let _ = tx.lock().unwrap().send(event);
    });
    (sink, events)
}

impl TurnResult {
    fn collect(receiver: &Receiver<AgentEvent>) -> Self {
        let mut events = Vec::new();
        loop {
            let event = receiver
                .recv_timeout(WAIT)
                .unwrap_or_else(|e| panic!("no end of turn ({e}); events so far: {events:?}"));
            let ended = event.is_end_of_turn();
            events.push(event);
            if ended {
                return Self { events };
            }
        }
    }

    fn is_done(&self) -> bool {
        matches!(self.events.last(), Some(AgentEvent::Done { .. }))
    }

    fn error(&self) -> &str {
        match self.events.last() {
            Some(AgentEvent::Error { message }) => message,
            _ => panic!("expected an error, got {:?}", self.events),
        }
    }

    fn text(&self) -> String {
        self.events
            .iter()
            .filter_map(|event| match event {
                AgentEvent::Text { delta } => Some(delta.as_str()),
                _ => None,
            })
            .collect()
    }

    fn announced_id(&self) -> Option<String> {
        self.events.iter().find_map(|event| match event {
            AgentEvent::Init { session_id } => Some(session_id.clone()),
            _ => None,
        })
    }
}

fn assert_continued(chat: &Chat, turn: &TurnResult, method: &str) {
    let continued = chat.requests(method);
    assert_eq!(continued.len(), 1, "one {method}");
    assert_eq!(continued[0]["params"]["sessionId"], "s1");
    assert_eq!(continued[0]["params"]["mcpServers"][0]["name"], "carbide");
    assert_eq!(chat.requests("session/new").len(), 1, "only the first turn");
    assert_eq!(chat.prompt_text(1), "next");
    assert_eq!(turn.text(), "hello");
    assert!(turn.is_done(), "{:?}", turn.events);
}

fn assert_started_again(chat: &Chat, turn: &TurnResult, prompt_index: usize) {
    let prompt = chat.prompt_text(prompt_index);
    assert!(prompt.contains(EARLIER_QUESTION), "{prompt}");
    assert!(prompt.contains(EARLIER_ANSWER), "{prompt}");
    assert!(prompt.ends_with("next"), "{prompt}");
    assert_eq!(turn.text().matches(NOTICE).count(), 1, "{}", turn.text());
    assert!(turn.is_done(), "{:?}", turn.events);
}

// --- the agent can continue its session ----------------------------------

#[test]
fn a_chat_resumes_the_provider_session_after_the_idle_limit() {
    let chat = Chat::new("resume");
    let stored = chat.first_turn();
    chat.reach_idle_limit();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_continued(&chat, &turn, "session/resume");
    assert_eq!(turn.announced_id(), Some(stored));
}

#[test]
fn a_chat_resumes_the_provider_session_after_a_restart() {
    let mut chat = Chat::new("resume");
    let stored = chat.first_turn();
    chat.restart_app();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_continued(&chat, &turn, "session/resume");
}

#[test]
fn an_agent_that_can_only_load_does_not_show_the_replayed_messages() {
    let chat = Chat::new("load");
    let stored = chat.first_turn();
    chat.reach_idle_limit();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_continued(&chat, &turn, "session/load");
    assert!(!turn
        .events
        .iter()
        .any(|event| matches!(event, AgentEvent::ToolStart { .. })));
}

#[test]
fn an_auth_error_in_the_resume_ends_the_turn_and_opens_no_new_session() {
    let chat = Chat::new("resume_auth_required");
    let stored = chat.first_turn();
    chat.reach_idle_limit();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert!(turn.error().contains("Authentication required"));
    assert_eq!(chat.requests("session/new").len(), 1);
}

#[test]
fn an_agent_that_exits_in_the_resume_starts_a_new_session_in_the_same_turn() {
    let chat = Chat::new("resume_exit");
    let stored = chat.first_turn();
    chat.reach_idle_limit();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn a_resume_without_an_answer_starts_a_new_session_in_the_same_turn() {
    let mut chat = Chat::new("resume_mute");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    chat.limits.resume = RESUME_LIMIT;

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn the_message_after_a_failed_resume_goes_to_the_new_session() {
    let chat = Chat::new("resume_exit");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    let restarted = chat.turn(Some(&stored), earlier_messages(), "next");

    let following = chat.turn(restarted.announced_id().as_deref(), earlier_messages(), "and then");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_eq!(chat.requests("session/new").len(), 2);
    assert_eq!(chat.prompt_text(2), "and then");
    assert_eq!(following.text(), "hello");
}

#[test]
fn a_failed_resume_is_not_sent_again_after_the_dead_session_is_reaped() {
    let chat = Chat::new("resume_exit_new_exit");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    let failed = chat.turn(Some(&stored), earlier_messages(), "next");
    assert!(failed.error().contains("adapter exploded"), "{}", failed.error());
    chat.reap_dead_session();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn a_chat_resumes_again_after_its_new_session_worked() {
    let chat = Chat::new("resume_exit_once");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    let restarted = chat.turn(Some(&stored), earlier_messages(), "next");
    chat.reach_idle_limit();

    let turn = chat.turn(restarted.announced_id().as_deref(), earlier_messages(), "and then");

    assert_eq!(chat.requests("session/resume").len(), 2);
    assert_eq!(chat.requests("session/new").len(), 2);
    assert_eq!(turn.text(), "hello");
}

#[test]
fn a_stop_in_a_resume_without_an_answer_does_not_block_the_next_message() {
    let mut chat = Chat::new("resume_mute");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    chat.limits.resume = RESUME_LIMIT;
    chat.stop_in_resume(&stored);

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn the_new_session_after_a_stopped_and_failed_resume_gets_the_stopped_message() {
    let mut chat = Chat::new("resume_mute");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    chat.limits.resume = RESUME_LIMIT;
    chat.stop_in_resume(&stored);
    let mut with_stopped = earlier_messages();
    with_stopped.push(message("user", "a message that was stopped"));

    let turn = chat.turn(Some(&stored), with_stopped, "next");

    assert!(chat.prompt_text(1).contains("a message that was stopped"));
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn a_stop_in_a_slow_resume_keeps_the_session_for_the_next_message() {
    let chat = Chat::new("resume_slow");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    chat.stop_in_resume(&stored);

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_continued(&chat, &turn, "session/resume");
}

#[test]
fn an_auth_error_in_the_resume_keeps_the_session_for_the_next_message() {
    let chat = Chat::new("resume_auth_required");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    chat.turn(Some(&stored), earlier_messages(), "next");

    chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 2);
}

// --- the agent cannot continue its session -------------------------------

#[test]
fn an_agent_that_cannot_resume_gets_the_history_and_the_transcript_says_so() {
    let mut chat = Chat::new("finish");
    let stored = chat.first_turn();
    chat.restart_app();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_started_again(&chat, &turn, 1);
    assert!(chat.requests("session/resume").is_empty());
    assert!(chat.requests("session/load").is_empty());
}

#[test]
fn a_refused_resume_starts_a_new_session_with_the_history() {
    let chat = Chat::new("resume_refused");
    let stored = chat.first_turn();
    chat.reach_idle_limit();

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert_eq!(chat.requests("session/resume").len(), 1);
    assert_eq!(chat.requests("session/new").len(), 2);
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn the_history_and_the_notice_go_with_the_first_turn_only() {
    let chat = Chat::new("finish");
    let stored = chat.first_turn();
    chat.reach_idle_limit();
    let restarted = chat.turn(Some(&stored), earlier_messages(), "next");
    let stored = restarted.announced_id().unwrap();

    let following = chat.turn(Some(&stored), earlier_messages(), "and then");

    assert_eq!(chat.prompt_text(2), "and then");
    assert_eq!(following.text(), "hello");
}

#[test]
fn another_agent_never_gets_the_session_of_the_first_one() {
    let mut chat = Chat::new("resume");
    let stored = chat.first_turn();
    chat.agent_id = "codex";

    let turn = chat.turn(Some(&stored), earlier_messages(), "next");

    assert!(chat.requests("session/resume").is_empty());
    assert_started_again(&chat, &turn, 1);
}

#[test]
fn an_id_that_names_no_provider_session_starts_a_new_one_with_the_history() {
    let chat = Chat::new("resume");

    let turn = chat.turn(Some("request-0"), earlier_messages(), "next");

    assert!(chat.requests("session/resume").is_empty());
    assert_started_again(&chat, &turn, 0);
}

#[test]
fn a_prompt_that_the_agent_refuses_does_not_use_up_the_history() {
    let chat = Chat::new("refuse_first_prompt");
    let refused = chat.turn(Some("request-0"), earlier_messages(), "next");
    assert!(refused.error().contains("Authentication required"));

    let turn = chat.turn(refused.announced_id().as_deref(), earlier_messages(), "next");

    assert!(turn.is_done());
    assert!(chat.prompt_text(1).contains(EARLIER_ANSWER));
}

#[test]
fn a_new_session_that_refused_its_first_message_gets_the_history_again() {
    let chat = Chat::new("stops_with_refusal");
    let refused = chat.turn(Some("request-0"), earlier_messages(), "next");
    assert!(refused.is_done());

    chat.turn(refused.announced_id().as_deref(), earlier_messages(), "and then");

    assert!(chat.prompt_text(1).contains(EARLIER_ANSWER));
}

#[test]
fn a_history_that_is_too_long_to_send_is_reported_as_missing() {
    let chat = Chat::new("finish");
    let long = vec![message("assistant", &"x".repeat(200_000))];

    let turn = chat.turn(Some("request-0"), long, "next");

    assert_eq!(chat.prompt_text(0), "next");
    assert!(turn.text().contains(NOTICE));
    assert!(turn.text().contains("does not have the earlier messages"));
}

// --- no context is lost --------------------------------------------------

#[test]
fn the_first_agent_turn_of_a_chat_shows_no_notice() {
    let chat = Chat::new("finish");

    let turn = chat.turn(None, Vec::new(), "next");

    assert_eq!(chat.prompt_text(0), "next");
    assert_eq!(turn.text(), "hello");
}

#[test]
fn the_first_agent_turn_after_other_messages_gets_them_without_a_notice() {
    let chat = Chat::new("finish");

    let turn = chat.turn(None, earlier_messages(), "next");

    assert!(chat.prompt_text(0).contains(EARLIER_ANSWER));
    assert_eq!(turn.text(), "hello");
}

// --- the stored id -------------------------------------------------------

#[test]
fn the_announced_id_reaches_the_policy_of_the_live_session() {
    let chat = Chat::new("finish");
    let stored = chat.first_turn();

    let policy = chat.manager.policy(&stored);

    assert!(policy.is_some());
    assert_eq!(chat_key(&stored), "request-1");
}

#[test]
fn an_id_keeps_each_part_of_a_custom_agent() {
    let reference = ChatSessionRef {
        chat_key: "request-1".to_string(),
        agent_id: r#"custom:/opt/my agent|"x""#.to_string(),
        provider_session_id: "a/b:c".to_string(),
    };

    let earlier = EarlierContext::new(Some(&reference.encode()), &reference.agent_id);

    assert_eq!(chat_key(&reference.encode()), "request-1");
    assert_eq!(earlier.provider_session_id.as_deref(), Some("a/b:c"));
}
