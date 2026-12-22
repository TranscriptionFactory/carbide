use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use agent_client_protocol::schema::v1::{
    CancelNotification, ClientCapabilities, ContentBlock, FileSystemCapabilities, HttpHeader,
    Implementation, InitializeRequest, McpServer, McpServerHttp, NewSessionRequest, PromptRequest,
    RequestPermissionOutcome, RequestPermissionRequest, RequestPermissionResponse,
    SelectedPermissionOutcome, SessionId, SessionNotification, StopReason, TextContent,
};
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::{
    is_incoming_transport_closed, AcpAgent, AcpAgentConfig, Agent, Client, ConnectionTo, ErrorCode,
    LineDirection, Responder,
};
use tokio::sync::mpsc;

use crate::features::ai::agent_stream::{AgentEvent, AgentRunStats, PermissionOptionKind};
use crate::features::ai::harness::MutatingToolSet;
use crate::features::ai::permissions::{
    mint_request_id, option_kind_name, select_allow, Evaluation, ParkOutcome, PermissionEngine,
    PermissionRequestSpec, SessionPolicy,
};
use crate::features::ai::stream::clamp_stderr;

use super::agent_def::AcpLaunch;
use super::policy::build_request_spec;
use super::translate::TurnTranslator;

const STDERR_RING_LINES: usize = 50;

/// The frontend treats this exact text as "the user stopped the run".
const ABORTED: &str = "aborted";
const SESSION_STOPPED: &str = "the ACP agent session has stopped";
const CANCEL_IGNORED: &str =
    "The agent did not stop, so Carbide closed its session. Send the message again.";

/// A dying agent closes its pipes just before its exit status is known, and
/// only the exit status names the cause.
const EXIT_STATUS_GRACE: Duration = Duration::from_millis(500);

/// Where a turn's events go. Supplied per prompt so one long-lived session can
/// serve successive agent runs, each with its own Tauri event channel.
pub type EventSink = Arc<dyn Fn(AgentEvent) + Send + Sync>;

/// How long the agent gets for each step that it alone can finish.
#[derive(Debug, Clone, Copy)]
pub struct SessionLimits {
    /// `initialize` plus `session/new`. On a cold cache this includes the
    /// download that `npx` makes before the adapter starts.
    pub handshake: Duration,
    /// From `session/cancel` to the answer of `session/prompt`. A healthy
    /// adapter answers in milliseconds; past this the process is killed,
    /// because it can still write to the vault.
    pub cancel_grace: Duration,
}

impl Default for SessionLimits {
    fn default() -> Self {
        Self {
            handshake: Duration::from_secs(90),
            cancel_grace: Duration::from_secs(10),
        }
    }
}

pub struct AcpSessionConfig {
    pub launch: AcpLaunch,
    pub cwd: String,
    pub path_env: String,
    /// Carbide's MCP endpoint, in scalars so callers never touch the ACP
    /// schema crate; the single `McpServerHttp` is assembled here.
    pub mcp_port: u16,
    pub mcp_token: String,
    /// Shared with the MCP token table and the flip command, never cloned:
    /// this is what makes consent live for the session's whole life. The
    /// surface's tool scope is not carried here — it is spent minting the
    /// token, which is the only thing that enforces it.
    pub policy: Arc<SessionPolicy>,
    pub mutating: MutatingToolSet,
    /// Stable identity grants are keyed by ("claude", "codex", or the custom
    /// command); the permission engine scopes stored grants to it.
    pub agent_id: String,
    pub permissions: std::sync::Arc<PermissionEngine>,
    pub limits: SessionLimits,
}

enum SessionCommand {
    Prompt(QueuedTurn),
    /// Names its turn, so a late cancel never stops the turn after it.
    Cancel { turn_id: String },
    Shutdown,
}

struct TurnClockState {
    open_turns: usize,
    idle_since: Instant,
}

/// A session is idle only while no turn is waiting or running.
#[derive(Clone)]
struct TurnClock(Arc<Mutex<TurnClockState>>);

impl TurnClock {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(TurnClockState {
            open_turns: 0,
            idle_since: Instant::now(),
        })))
    }

    fn start_turn(&self) {
        self.0.lock().unwrap().open_turns += 1;
    }

    fn end_turn(&self) {
        let mut state = self.0.lock().unwrap();
        state.open_turns -= 1;
        state.idle_since = Instant::now();
    }

    fn touch(&self) {
        self.0.lock().unwrap().idle_since = Instant::now();
    }

    fn is_idle_longer_than(&self, max_idle: Duration) -> bool {
        let state = self.0.lock().unwrap();
        state.open_turns == 0 && state.idle_since.elapsed() > max_idle
    }
}

#[derive(Clone)]
pub struct SessionHandle {
    cmd_tx: mpsc::UnboundedSender<SessionCommand>,
    clock: TurnClock,
}

impl SessionHandle {
    pub fn prompt(&self, turn_id: String, text: String, sink: EventSink) -> Result<(), String> {
        self.clock.start_turn();
        let ended = Arc::new(AtomicBool::new(false));
        let turn = QueuedTurn {
            turn_id,
            text,
            sink: ending_once(sink, self.clock.clone(), ended.clone()),
        };
        self.cmd_tx
            .send(SessionCommand::Prompt(turn))
            .map_err(|_rejected| {
                // The caller reports this turn, so its sink must stay silent.
                ended.store(true, Ordering::Relaxed);
                SESSION_STOPPED.to_string()
            })
    }

    pub fn cancel(&self, turn_id: String) -> Result<(), String> {
        self.send(SessionCommand::Cancel { turn_id })
    }

    pub fn shutdown(&self) {
        let _ = self.send(SessionCommand::Shutdown);
    }

    pub fn is_alive(&self) -> bool {
        !self.cmd_tx.is_closed()
    }

    pub fn touch(&self) {
        self.clock.touch();
    }

    pub fn is_idle_longer_than(&self, max_idle: Duration) -> bool {
        self.clock.is_idle_longer_than(max_idle)
    }

    fn send(&self, command: SessionCommand) -> Result<(), String> {
        self.cmd_tx
            .send(command)
            .map_err(|_| SESSION_STOPPED.to_string())
    }
}

/// The turn loop and the teardown of the session can both report the end of a
/// turn. The first report wins, and nothing follows it. When the session thread
/// fails before either reports, the last clone of the sink reports the end as it
/// is dropped.
fn ending_once(sink: EventSink, clock: TurnClock, ended: Arc<AtomicBool>) -> EventSink {
    let turn = TurnEvents { sink, clock, ended };
    Arc::new(move |event| turn.report(event))
}

struct TurnEvents {
    sink: EventSink,
    clock: TurnClock,
    ended: Arc<AtomicBool>,
}

impl TurnEvents {
    fn report(&self, event: AgentEvent) {
        if event.is_end_of_turn() {
            if self.ended.swap(true, Ordering::Relaxed) {
                return;
            }
            self.clock.end_turn();
        } else if self.ended.load(Ordering::Relaxed) {
            return;
        }
        (self.sink)(event);
    }
}

impl Drop for TurnEvents {
    fn drop(&mut self) {
        self.report(AgentEvent::Error {
            message: SESSION_STOPPED.to_string(),
        });
    }
}

struct QueuedTurn {
    turn_id: String,
    text: String,
    sink: EventSink,
}

impl QueuedTurn {
    fn fail(&self, message: &str) {
        (self.sink)(AgentEvent::Error {
            message: message.to_string(),
        });
    }
}

enum Interrupt {
    Cancel(String),
    Shutdown,
}

/// The command channel, readable while the agent is busy: prompts wait their
/// turn, and everything else interrupts.
struct CommandQueue {
    rx: mpsc::UnboundedReceiver<SessionCommand>,
    waiting: VecDeque<QueuedTurn>,
}

impl CommandQueue {
    async fn interrupt(&mut self) -> Interrupt {
        loop {
            match self.rx.recv().await {
                Some(SessionCommand::Prompt(turn)) => self.waiting.push_back(turn),
                Some(SessionCommand::Cancel { turn_id }) => return Interrupt::Cancel(turn_id),
                Some(SessionCommand::Shutdown) | None => return Interrupt::Shutdown,
            }
        }
    }

    /// `None` when the session is told to shut down.
    async fn next_turn(&mut self) -> Option<QueuedTurn> {
        loop {
            if let Some(turn) = self.waiting.pop_front() {
                return Some(turn);
            }
            match self.rx.recv().await {
                Some(SessionCommand::Prompt(turn)) => self.waiting.push_back(turn),
                Some(SessionCommand::Cancel { .. }) => {}
                Some(SessionCommand::Shutdown) | None => return None,
            }
        }
    }

    fn cancel_waiting(&mut self, turn_id: &str) {
        self.waiting.retain(|turn| {
            let keep = turn.turn_id != turn_id;
            if !keep {
                turn.fail(ABORTED);
            }
            keep
        });
    }

    /// Closing first makes a later `prompt` fail at the caller, so no turn is
    /// left without an end.
    fn close(mut self, message: &str) {
        self.rx.close();
        while let Ok(command) = self.rx.try_recv() {
            if let SessionCommand::Prompt(turn) = command {
                self.waiting.push_back(turn);
            }
        }
        for turn in self.waiting {
            turn.fail(message);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TurnPhase {
    Idle,
    Running,
    Cancelling,
}

enum SessionEnd {
    Stopped,
    CancelIgnored,
}

/// What the message handlers and the turn loop share.
#[derive(Clone)]
struct SessionState {
    sink: Arc<Mutex<Option<EventSink>>>,
    phase: Arc<Mutex<TurnPhase>>,
    translator: Arc<Mutex<TurnTranslator>>,
    /// The policy owns this session's parked request ids, so both the things
    /// that answer them in bulk — aborting the turn, and switching auto-approve
    /// on — reach exactly its own prompts and no other session's.
    policy: Arc<SessionPolicy>,
    permissions: Arc<PermissionEngine>,
    agent_id: String,
}

impl SessionState {
    fn phase(&self) -> TurnPhase {
        *self.phase.lock().unwrap()
    }

    fn begin_turn(&self, sink: EventSink) {
        *self.sink.lock().unwrap() = Some(sink);
        *self.phase.lock().unwrap() = TurnPhase::Running;
    }

    fn begin_cancel(&self) {
        *self.phase.lock().unwrap() = TurnPhase::Cancelling;
        self.cancel_parked();
    }

    fn end_turn(&self, event: AgentEvent) {
        emit(&self.sink, event);
        *self.phase.lock().unwrap() = TurnPhase::Idle;
        self.cancel_parked();
        // A cancelled or crashed turn leaves open tool-call state the agent
        // will never settle; the turn boundary is where it dies.
        self.translator.lock().unwrap().clear_open_calls();
    }

    fn cancel_parked(&self) {
        for request_id in self.policy.take_parked() {
            self.permissions.cancel(&request_id);
        }
    }

    /// Waits for the user. The check, the park and the event happen before the
    /// first await, so a cancel sees either a parked request or none.
    async fn ask_user(&self, request_id: &str, spec: &PermissionRequestSpec) -> Option<String> {
        if self.phase() != TurnPhase::Running {
            return None;
        }
        let decision = self
            .permissions
            .ask(&self.policy, request_id.to_string(), spec.clone());
        emit(&self.sink, spec.to_event(request_id.to_string()));
        let outcome = decision.await;
        settle_prompt(&self.sink, request_id, &self.policy, spec, outcome)
    }
}

/// Starts an agent subprocess and the client connection that drives it.
///
/// The SDK's connection is a single future that owns the transport, the
/// dispatch loop and every background task it spawns; its handlers are `Send`
/// but the composed future is not required to be. Rather than constrain it, the
/// session runs on its own thread with a current-thread runtime and is reached
/// only through the `Send` command channel returned here.
pub fn spawn_acp_session(config: AcpSessionConfig) -> Result<SessionHandle, String> {
    spawn_acp_session_on(config, || {
        tokio::runtime::Builder::new_current_thread().enable_all().build()
    })
}

pub(crate) fn spawn_acp_session_on(
    config: AcpSessionConfig,
    build_runtime: impl FnOnce() -> std::io::Result<tokio::runtime::Runtime> + Send + 'static,
) -> Result<SessionHandle, String> {
    let (cmd_tx, rx) = mpsc::unbounded_channel();
    let queue = CommandQueue {
        rx,
        waiting: VecDeque::new(),
    };

    std::thread::Builder::new()
        .name("acp-session".to_string())
        .spawn(move || {
            match build_runtime() {
                Ok(runtime) => runtime.block_on(run_session(config, queue)),
                Err(e) => {
                    log::error!("ACP session runtime failed to start: {e}");
                    queue.close(&format!("Carbide could not start the ACP agent session: {e}"));
                }
            }
        })
        .map_err(|e| format!("Failed to start the ACP session thread: {e}"))?;

    Ok(SessionHandle {
        cmd_tx,
        clock: TurnClock::new(),
    })
}

async fn run_session(config: AcpSessionConfig, mut queue: CommandQueue) {
    let stderr = Arc::new(Mutex::new(VecDeque::<String>::with_capacity(
        STDERR_RING_LINES,
    )));

    let AcpSessionConfig {
        launch,
        cwd,
        path_env,
        mcp_port,
        mcp_token,
        policy,
        mutating,
        agent_id,
        permissions,
        limits,
    } = config;

    let agent = AcpAgent::new(
        AcpAgentConfig::new(&launch.command)
            .args(launch.args.clone())
            .env("PATH", path_env),
    )
    .with_debug({
        let stderr = stderr.clone();
        move |line, direction| {
            if direction != LineDirection::Stderr {
                return;
            }
            let mut ring = stderr.lock().unwrap();
            if ring.len() == STDERR_RING_LINES {
                ring.pop_front();
            }
            ring.push_back(line.to_string());
        }
    });

    let state = SessionState {
        sink: Arc::default(),
        phase: Arc::new(Mutex::new(TurnPhase::Idle)),
        translator: Arc::new(Mutex::new(TurnTranslator::new(mutating.clone()))),
        policy,
        permissions,
        agent_id,
    };
    let notification_state = state.clone();
    let permission_state = state.clone();
    let handler_vault = crate::features::ai::tool_paths::VaultRoot::new(&cwd);

    let result = Client
        .builder()
        .name("carbide")
        .on_receive_notification(
            async move |notification: SessionNotification, _cx| {
                let events = notification_state
                    .translator
                    .lock()
                    .unwrap()
                    .on_update(&notification.update);
                for event in events {
                    emit(&notification_state.sink, event);
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: RequestPermissionRequest, responder, cx| {
                let state = permission_state.clone();
                let spec = build_request_spec(&state.agent_id, &handler_vault, &request, &mutating);
                let request_id = mint_request_id();

                if state.phase() == TurnPhase::Cancelling {
                    return answer_permission(responder, None);
                }
                match state.permissions.evaluate(&state.policy, &spec) {
                    Evaluation::Allow => {
                        state.policy.grant_for(&spec);
                        answer_permission(responder, auto_answer(&state.sink, &request_id, &spec))
                    }
                    // The connection reads no message until this handler
                    // returns, so the wait for the user runs outside it.
                    Evaluation::Prompt => cx.spawn(async move {
                        let answer = state.ask_user(&request_id, &spec).await;
                        answer_permission(responder, answer)
                    }),
                }
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(agent, async |cx| {
            run_commands(
                cx, &cwd, mcp_port, &mcp_token, &mut queue, &state, limits,
            )
            .await
        })
        .await;

    // The connection is gone and the agent process with it, so a turn that ends
    // here cannot write any more.
    let message = match &result {
        Ok(SessionEnd::Stopped) => SESSION_STOPPED.to_string(),
        Ok(SessionEnd::CancelIgnored) => CANCEL_IGNORED.to_string(),
        Err(error) => with_stderr_tail(&describe(error, &state.agent_id), &stderr),
    };
    let current = match state.phase() {
        TurnPhase::Cancelling => ABORTED.to_string(),
        TurnPhase::Idle | TurnPhase::Running => message.clone(),
    };
    state.end_turn(AgentEvent::Error { message: current });
    queue.close(&message);
}

async fn run_commands(
    cx: ConnectionTo<Agent>,
    cwd: &str,
    mcp_port: u16,
    mcp_token: &str,
    queue: &mut CommandQueue,
    state: &SessionState,
    limits: SessionLimits,
) -> Result<SessionEnd, agent_client_protocol::Error> {
    let session_id = {
        let mut handshake = std::pin::pin!(tokio::time::timeout(
            limits.handshake,
            open_session(&cx, cwd, mcp_port, mcp_token),
        ));
        loop {
            tokio::select! {
                opened = &mut handshake => match opened {
                    Ok(Ok(session_id)) => break session_id,
                    Ok(Err(error)) => return Err(after_exit_status(error).await),
                    Err(_) => return Err(handshake_timeout(limits.handshake)),
                },
                interrupt = queue.interrupt() => match interrupt {
                    Interrupt::Shutdown => return Ok(SessionEnd::Stopped),
                    Interrupt::Cancel(turn_id) => {
                        queue.cancel_waiting(&turn_id);
                        // Nobody waits for this agent, and the chat has no
                        // session id yet to find it again.
                        if queue.waiting.is_empty() {
                            return Ok(SessionEnd::Stopped);
                        }
                    }
                },
            }
        }
    };

    let mut announced = false;
    loop {
        let turn = tokio::select! {
            turn = queue.next_turn() => turn,
            () = cx.incoming_closed() => None,
        };
        let Some(turn) = turn else {
            return Ok(SessionEnd::Stopped);
        };
        state.begin_turn(turn.sink.clone());
        if !announced {
            (turn.sink)(AgentEvent::Init {
                session_id: session_id.to_string(),
            });
            announced = true;
        }
        if let Some(end) = run_turn(&cx, &session_id, turn, queue, state, limits).await? {
            return Ok(end);
        }
    }
}

async fn open_session(
    cx: &ConnectionTo<Agent>,
    cwd: &str,
    mcp_port: u16,
    mcp_token: &str,
) -> Result<SessionId, agent_client_protocol::Error> {
    cx.send_request(
        InitializeRequest::new(ProtocolVersion::V1)
            .client_capabilities(
                ClientCapabilities::new()
                    .fs(FileSystemCapabilities::new()
                        .read_text_file(false)
                        .write_text_file(false))
                    .terminal(false),
            )
            .client_info(Implementation::new("carbide", env!("CARGO_PKG_VERSION"))),
    )
    .block_task()
    .await?;

    let carbide_mcp = McpServer::Http(
        McpServerHttp::new("carbide", format!("http://127.0.0.1:{mcp_port}/mcp")).headers(vec![
            HttpHeader::new("Authorization", format!("Bearer {mcp_token}")),
        ]),
    );
    let session = cx
        .send_request(NewSessionRequest::new(cwd).mcp_servers(vec![carbide_mcp]))
        .block_task()
        .await?;
    // The agent is deliberately left in whatever mode it started in. Its
    // "accept edits" modes suppress the very RequestPermission calls that
    // Carbide's own gate reads, so selecting one would hand consent to the
    // harness — permanently, since a mode chosen at session start cannot
    // follow a mid-conversation flip. Carbide asks, every time, and answers
    // itself when auto-approve is on.
    Ok(session.session_id)
}

/// `Some` when the session cannot serve another turn. The caller then ends the
/// current turn, after the agent process is gone.
async fn run_turn(
    cx: &ConnectionTo<Agent>,
    session_id: &SessionId,
    turn: QueuedTurn,
    queue: &mut CommandQueue,
    state: &SessionState,
    limits: SessionLimits,
) -> Result<Option<SessionEnd>, agent_client_protocol::Error> {
    let started = Instant::now();
    let mut response = std::pin::pin!(cx
        .send_request(PromptRequest::new(
            session_id.clone(),
            vec![ContentBlock::Text(TextContent::new(turn.text))],
        ))
        .block_task());
    let mut cancel_deadline: Option<tokio::time::Instant> = None;

    let response = loop {
        tokio::select! {
            response = &mut response => break response,
            interrupt = queue.interrupt() => match interrupt {
                Interrupt::Shutdown => return Ok(Some(SessionEnd::Stopped)),
                Interrupt::Cancel(turn_id) if turn_id != turn.turn_id => {
                    queue.cancel_waiting(&turn_id);
                }
                Interrupt::Cancel(_) if cancel_deadline.is_some() => {}
                Interrupt::Cancel(_) => {
                    state.begin_cancel();
                    cx.send_notification(CancelNotification::new(session_id.clone()))?;
                    cancel_deadline = Some(tokio::time::Instant::now() + limits.cancel_grace);
                }
            },
            () = wait_until(cancel_deadline) => return Ok(Some(SessionEnd::CancelIgnored)),
        }
    };

    let cancelled = cancel_deadline.is_some();
    let event = match response {
        Err(error) if is_incoming_transport_closed(&error) => {
            return Err(after_exit_status(error).await);
        }
        // Cancellation stays an `Error { "aborted" }` rather than a `Done`, so
        // the frontend's abort contract is unchanged from the CLI harness. An
        // adapter can also answer a cancel with an error or a normal stop.
        _ if cancelled => aborted(),
        Ok(response) if response.stop_reason == StopReason::Cancelled => aborted(),
        Ok(_) => AgentEvent::Done {
            stats: AgentRunStats {
                // ACP v1 reports neither turn counts nor cost on a prompt
                // response; only the wall clock is ours to measure.
                duration_ms: started.elapsed().as_millis().min(u128::from(u32::MAX)) as u32,
                num_turns: 1,
                total_cost_usd: 0.0,
                // ACP runs are not iteration-capped by us; the agent decides.
                stopped_at_cap: false,
            },
        },
        Err(error) => AgentEvent::Error {
            message: describe(&error, &state.agent_id),
        },
    };
    state.end_turn(event);
    Ok(None)
}

fn aborted() -> AgentEvent {
    AgentEvent::Error {
        message: ABORTED.to_string(),
    }
}

async fn wait_until(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

/// Holds a closed-pipe error back. If the process failed, the connection fails
/// with its exit status in the meantime and drops this future.
async fn after_exit_status(error: agent_client_protocol::Error) -> agent_client_protocol::Error {
    if is_incoming_transport_closed(&error) {
        tokio::time::sleep(EXIT_STATUS_GRACE).await;
    }
    error
}

fn handshake_timeout(limit: Duration) -> agent_client_protocol::Error {
    let mut error = agent_client_protocol::Error::internal_error();
    error.message = format!("The agent did not start within {limit:?}.");
    error
}

fn answer_permission(
    responder: Responder<RequestPermissionResponse>,
    option_id: Option<String>,
) -> Result<(), agent_client_protocol::Error> {
    let outcome = match option_id {
        Some(option_id) => {
            RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(option_id))
        }
        None => RequestPermissionOutcome::Cancelled,
    };
    responder.respond(RequestPermissionResponse::new(outcome))
}

fn emit(sink: &Arc<Mutex<Option<EventSink>>>, event: AgentEvent) {
    // Held across the call: the sink never re-enters emit, and dropping the
    // Arc clone saves two atomics per streaming token.
    if let Some(sink) = sink.lock().unwrap().as_ref() {
        sink(event);
    }
}

// Answers an auto allow: picks the mildest grant on offer, records the honest
// resolution in the transcript, returns the option to respond with
// (None ⇒ protocol-level Cancelled).
fn auto_answer(
    sink: &Arc<Mutex<Option<EventSink>>>,
    request_id: &str,
    spec: &PermissionRequestSpec,
) -> Option<String> {
    let selected = select_allow(&spec.options);
    let outcome = match selected {
        Some(option) => format!("selected:{}", option_kind_name(option.kind)),
        None => "cancelled".to_string(),
    };
    emit(
        sink,
        AgentEvent::PermissionResolved {
            request_id: request_id.to_string(),
            outcome,
            auto: true,
        },
    );
    selected.map(|option| option.option_id.clone())
}

pub(crate) fn settle_prompt(
    sink: &Arc<Mutex<Option<EventSink>>>,
    request_id: &str,
    policy: &SessionPolicy,
    spec: &PermissionRequestSpec,
    outcome: ParkOutcome,
) -> Option<String> {
    let (outcome_text, auto, option_id) = match outcome {
        ParkOutcome::Selected {
            option_id,
            kind,
            auto,
        } => {
            if matches!(kind, PermissionOptionKind::AllowOnce | PermissionOptionKind::AllowAlways) {
                policy.grant_for(spec);
            }
            (format!("selected:{}", option_kind_name(kind)), auto, Some(option_id))
        },
        ParkOutcome::Cancelled => ("cancelled".to_string(), true, None),
        ParkOutcome::Timeout => ("timeout".to_string(), true, None),
    };
    emit(
        sink,
        AgentEvent::PermissionResolved {
            request_id: request_id.to_string(),
            outcome: outcome_text,
            auto,
        },
    );
    option_id
}

fn describe(error: &agent_client_protocol::Error, agent_id: &str) -> String {
    let text = match error.data.as_ref().and_then(serde_json::Value::as_str) {
        Some(detail) => format!("{}: {detail}", error.message),
        None => error.message.to_string(),
    };
    if error.code == ErrorCode::AuthRequired {
        format!("{text}\nTo log in, run `{agent_id}` in a terminal. Then send the message again.")
    } else {
        text
    }
}

fn with_stderr_tail(message: &str, stderr: &Arc<Mutex<VecDeque<String>>>) -> String {
    let joined = stderr
        .lock()
        .unwrap()
        .iter()
        .filter(|line| !line.trim().is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    // The ring holds whole lines, which a crashing agent can make arbitrarily
    // long; the clamp keeps the last of it, where the actual failure is.
    let tail = clamp_stderr(&joined);
    if tail.is_empty() {
        message.to_string()
    } else {
        format!("{message}\n{tail}")
    }
}
