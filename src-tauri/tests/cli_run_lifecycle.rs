#![cfg(unix)]

use crate::features::ai::service::{execute_cli, AiExecState, AiProviderConfig, AiTransport};
use crate::features::ai::stream::{start_stream, AiStreamEvent, AiStreamState, StreamRequest};
use crate::features::pipeline::service as pipeline;
use crate::tests::executable_script::write_executable_script;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const RUN_ID: &str = "run-1";
const RUN_TIMEOUT_SECONDS: u64 = 20;
const HANG_LIMIT: Duration = Duration::from_secs(12);

// The wrapper waits for its child, as a launcher of the real program does.
const WRAPPER: &str = "sleep 60 & echo $! > child.pid; wait";

struct Cli {
    dir: tempfile::TempDir,
    provider: AiProviderConfig,
}

impl Cli {
    fn new(body: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fake-cli");
        write_executable_script(&path, &format!("#!/bin/sh\n{body}\n"));
        let provider = provider(&path.to_string_lossy());
        Self { dir, provider }
    }

    fn cwd(&self) -> String {
        self.dir.path().to_string_lossy().to_string()
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn stream(&self, state: &AiStreamState, timeout: Duration) -> Events {
        let (tx, rx) = mpsc::unbounded_channel();
        let request = StreamRequest {
            provider_config: self.provider.clone(),
            system_prompt: String::new(),
            messages: vec![user_message("prompt")],
            model: None,
            vault_path: Some(self.cwd()),
            timeout: Some(timeout),
        };
        start_stream(state, RUN_ID, request, move |event| {
            let _ = tx.send(event);
        });
        Events(rx)
    }

    async fn one_shot(
        &self,
        state: &AiExecState,
        timeout_seconds: u64,
        request_id: Option<&str>,
    ) -> (bool, String, Option<String>) {
        let result = execute_cli(
            state,
            self.provider.clone(),
            self.cwd(),
            "note.md".to_string(),
            "prompt".to_string(),
            Some(timeout_seconds),
            request_id.map(str::to_string),
        )
        .await
        .unwrap();
        (result.success, result.output, result.error)
    }

    async fn child(&self) -> Process {
        let file = self.file("child.pid");
        let written = || std::fs::read_to_string(&file).is_ok_and(|pid| pid.ends_with('\n'));
        assert!(poll_until(written).await, "the CLI never started its child");
        let pid = std::fs::read_to_string(&file).unwrap();
        Process(pid.trim().to_string())
    }
}

fn provider(command: &str) -> AiProviderConfig {
    AiProviderConfig {
        id: "test".to_string(),
        name: "Test".to_string(),
        transport: AiTransport::Cli {
            command: command.to_string(),
            args: vec![],
            stream_args: None,
            acp: None,
        },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

fn user_message(text: &str) -> crate::features::ai::stream::AiMessage {
    serde_json::from_value(serde_json::json!({ "role": "user", "content": text })).unwrap()
}

// Killed on drop, so a failed assertion leaves no `sleep` behind.
struct Process(String);

impl Process {
    fn signal(&self, signal: &str) -> bool {
        Command::new("kill")
            .args([signal, &self.0])
            .output()
            .unwrap()
            .status
            .success()
    }

    fn is_alive(&self) -> bool {
        self.signal("-0")
    }

    async fn assert_ends(&self) {
        assert!(
            poll_until(|| !self.is_alive()).await,
            "the child of the CLI still runs"
        );
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.signal("-KILL");
    }
}

struct Events(mpsc::UnboundedReceiver<AiStreamEvent>);

impl Events {
    async fn finish(mut self) -> (String, Result<(), String>) {
        let mut text = String::new();
        let mut result = None;
        let all = async {
            while let Some(event) = self.0.recv().await {
                match event {
                    AiStreamEvent::Text { text: more } => text.push_str(&more),
                    AiStreamEvent::Done => result = Some(Ok(())),
                    AiStreamEvent::Error { error } => result = Some(Err(error)),
                    other => panic!("unexpected event {other:?}"),
                }
            }
        };
        tokio::time::timeout(HANG_LIMIT, all)
            .await
            .expect("the stream hung");
        (text, result.expect("the stream gave no result"))
    }
}

async fn poll_until(mut ready: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        if ready() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    ready()
}

fn aborted<T>() -> Result<T, String> {
    Err(pipeline::ABORTED_ERROR.to_string())
}

fn timed_out<T>() -> Result<T, String> {
    Err(pipeline::TIMED_OUT_ERROR.to_string())
}

const LONG: Duration = Duration::from_secs(RUN_TIMEOUT_SECONDS);

#[tokio::test]
async fn stop_kills_the_program_that_a_streamed_wrapper_started() {
    let cli = Cli::new(WRAPPER);
    let state = AiStreamState::default();
    let events = cli.stream(&state, LONG);
    let child = cli.child().await;

    state.abort(RUN_ID).await;

    assert_eq!(events.finish().await.1, aborted());
    child.assert_ends().await;
}

#[tokio::test]
async fn the_timeout_kills_the_program_that_a_streamed_wrapper_started() {
    let cli = Cli::new(WRAPPER);
    let state = AiStreamState::default();
    let events = cli.stream(&state, Duration::from_secs(2));
    let child = cli.child().await;

    assert_eq!(events.finish().await.1, timed_out());
    child.assert_ends().await;
}

#[tokio::test]
async fn stop_kills_the_program_that_a_one_shot_wrapper_started() {
    let cli = Cli::new(WRAPPER);
    let state = AiExecState::default();
    let run = cli.one_shot(&state, RUN_TIMEOUT_SECONDS, Some(RUN_ID));
    let stop = async {
        let child = cli.child().await;
        state.abort(RUN_ID).await;
        child
    };

    let ((_, _, error), child) = tokio::join!(run, stop);

    assert_eq!(error.as_deref(), Some(pipeline::ABORTED_ERROR));
    child.assert_ends().await;
}

#[tokio::test]
async fn the_timeout_kills_the_program_that_a_one_shot_wrapper_started() {
    let cli = Cli::new(WRAPPER);
    let state = AiExecState::default();

    let ((_, _, error), child) = tokio::join!(cli.one_shot(&state, 2, None), cli.child());

    assert_eq!(error.as_deref(), Some(pipeline::TIMED_OUT_ERROR));
    child.assert_ends().await;
}

#[tokio::test]
async fn a_shutdown_ends_a_streamed_run_and_waits_for_it() {
    let cli = Cli::new(WRAPPER);
    let state = AiStreamState::default();
    let events = cli.stream(&state, LONG);
    let child = cli.child().await;

    state.shutdown().await;

    assert!(!child.is_alive(), "the app would exit before the kill");
    assert_eq!(state.active_count().await, 0);
    assert_eq!(events.finish().await.1, aborted());
}

#[tokio::test]
async fn a_shutdown_ends_one_shot_runs_with_and_without_a_request_id() {
    for request_id in [Some(RUN_ID), None] {
        let cli = Cli::new(WRAPPER);
        let state = AiExecState::default();
        let run = cli.one_shot(&state, RUN_TIMEOUT_SECONDS, request_id);
        let shutdown = async {
            let child = cli.child().await;
            state.shutdown().await;
            assert!(!child.is_alive(), "the app would exit before the kill");
        };

        let ((_, _, error), ()) = tokio::join!(run, shutdown);

        assert_eq!(error.as_deref(), Some(pipeline::ABORTED_ERROR));
    }
}

#[tokio::test]
async fn a_shutdown_with_no_runs_returns_at_once() {
    let started = Instant::now();
    AiStreamState::default().shutdown().await;
    AiExecState::default().shutdown().await;
    assert!(started.elapsed() < Duration::from_secs(1));
}

// The answer has no last newline, so a reader that waits for one holds it back.
const LEAVES_A_CHILD_ON: &str = "printf 'one\\ntwo'; sleep 60 REDIRECT & echo $! > child.pid";

#[tokio::test]
async fn a_streamed_run_ends_when_a_child_of_the_finished_cli_holds_the_output() {
    for redirect in ["", ">/dev/null", "2>/dev/null"] {
        let cli = Cli::new(&LEAVES_A_CHILD_ON.replace("REDIRECT", redirect));
        let state = AiStreamState::default();
        let events = cli.stream(&state, LONG);
        let child = cli.child().await;

        let (text, result) = events.finish().await;

        assert_eq!(result, Ok(()));
        assert_eq!(text, "one\ntwo\n");
        child.assert_ends().await;
    }
}

#[tokio::test]
async fn a_one_shot_run_ends_when_a_child_of_the_finished_cli_holds_the_output() {
    for redirect in ["", ">/dev/null", "2>/dev/null"] {
        let cli = Cli::new(&LEAVES_A_CHILD_ON.replace("REDIRECT", redirect));
        let state = AiExecState::default();

        let ((success, output, error), child) =
            tokio::join!(cli.one_shot(&state, 8, None), cli.child());

        assert!(success, "{error:?}");
        assert_eq!(output, "one\ntwo");
        child.assert_ends().await;
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_run_ends_when_the_holder_of_the_output_left_the_process_group() {
    let body = "echo answer; setsid sh -c 'echo $$ > child.pid; exec sleep 60' &\n\
                while [ ! -s child.pid ]; do sleep 0.05; done";

    let cli = Cli::new(body);
    let state = AiStreamState::default();
    let events = cli.stream(&state, LONG);
    let _child = cli.child().await;
    assert_eq!(events.finish().await, ("answer\n".to_string(), Ok(())));

    let cli = Cli::new(body);
    let state = AiExecState::default();
    let ((success, output, _), _child) =
        tokio::join!(cli.one_shot(&state, 8, None), cli.child());
    assert!(success);
    assert_eq!(output, "answer");
}

/// The system can give the id of a reaped process, and of its empty group, to
/// another process.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn the_id_of_the_cli_stays_reserved_until_its_group_is_killed() {
    let body = "echo $$ > cli.pid; setsid sh -c 'echo $$ > child.pid; exec sleep 60' &\n\
                while [ ! -s child.pid ]; do sleep 0.05; done";
    let state_of = |cli: &Cli| {
        let pid = std::fs::read_to_string(cli.file("cli.pid")).unwrap();
        let stat = std::fs::read_to_string(format!("/proc/{}/stat", pid.trim())).ok()?;
        Some(stat.rsplit_once(") ")?.1.chars().next()?)
    };

    for is_stopped in [false, true] {
        let cli = Cli::new(body);
        let state = AiStreamState::default();
        let events = cli.stream(&state, LONG);
        let _child = cli.child().await;
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(state_of(&cli), Some('Z'), "the CLI was reaped before the kill");
        if is_stopped {
            state.abort(RUN_ID).await;
        }
        events.finish().await.1.unwrap_or_else(|error| assert!(is_stopped, "{error}"));
        assert!(poll_until(|| state_of(&cli).is_none()).await, "the CLI was never reaped");
    }
}

#[tokio::test]
async fn a_finished_run_leaves_a_background_process_that_holds_no_output() {
    let body = "sleep 60 </dev/null >/dev/null 2>&1 & echo $! > child.pid; echo answer";

    let cli = Cli::new(body);
    let state = AiStreamState::default();
    let events = cli.stream(&state, LONG);
    let child = cli.child().await;
    assert_eq!(events.finish().await, ("answer\n".to_string(), Ok(())));
    assert!(child.is_alive());

    let cli = Cli::new(body);
    let state = AiExecState::default();
    let ((success, _, _), child) = tokio::join!(cli.one_shot(&state, 8, None), cli.child());
    assert!(success);
    assert!(child.is_alive());
}

#[tokio::test]
async fn stop_at_the_start_of_a_stream_keeps_the_cli_from_starting() {
    let cli = Cli::new("echo ran > ran; echo answer");
    let state = AiStreamState::default();

    let events = cli.stream(&state, LONG);
    state.abort(RUN_ID).await;

    assert_eq!(events.finish().await, (String::new(), aborted()));
    assert!(!cli.file("ran").exists());
}

#[tokio::test]
async fn stop_before_a_pipeline_spawns_keeps_the_cli_from_starting() {
    let cli = Cli::new("echo ran > ran; echo answer");
    let (abort_tx, abort_rx) = tokio::sync::oneshot::channel();
    abort_tx.send(()).unwrap();

    let result = pipeline::execute_pipeline(
        cli.file("fake-cli").to_string_lossy().to_string(),
        vec![],
        None,
        cli.cwd(),
        Some(RUN_TIMEOUT_SECONDS),
        None,
        Some(abort_rx),
        None,
    )
    .await
    .unwrap();

    assert_eq!(result.error.as_deref(), Some(pipeline::ABORTED_ERROR));
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!cli.file("ran").exists(), "the CLI started after Stop");
}

#[tokio::test]
async fn an_ended_stream_leaves_no_entry_behind() {
    let state = AiStreamState::default();
    let mut missing = Cli::new("");
    missing.provider = provider("/definitely/not/here/cli-xyz");

    for (cli, expected) in [
        (Cli::new("echo answer"), Ok(())),
        (missing, Err("Test CLI not found".to_string())),
    ] {
        let events = cli.stream(&state, LONG);
        assert_eq!(events.finish().await.1, expected);
        assert_eq!(state.active_count().await, 0);
    }
}
