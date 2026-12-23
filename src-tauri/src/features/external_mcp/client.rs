use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot, watch, Mutex};
use tokio::task::JoinSet;

use super::types::{ExternalMcpConfig, ExternalMcpError};
use crate::features::pipeline::service::get_expanded_path;

const INIT_TIMEOUT_MS: u64 = 30_000;
const REQUEST_TIMEOUT_MS: u64 = 120_000;
const KILL_LIMIT: Duration = Duration::from_secs(1);
const STOP_LIMIT: Duration = Duration::from_secs(3);
const INITIALIZE_ID: i64 = 1;
const TOOLS_LIST_ID: i64 = 2;
const FIRST_CALL_ID: i64 = 3;
const METHOD_NOT_FOUND: i64 = -32601;

type ToolsResult = Result<Vec<serde_json::Value>, ExternalMcpError>;
type CallResult = Result<serde_json::Value, ExternalMcpError>;
type PendingCalls = Arc<Mutex<HashMap<i64, oneshot::Sender<CallResult>>>>;

enum McpOutgoing {
    Request {
        id: i64,
        method: String,
        params: serde_json::Value,
        response_tx: oneshot::Sender<CallResult>,
    },
    Notification {
        method: String,
        params: serde_json::Value,
    },
}

pub struct ExternalMcpClient {
    request_tx: mpsc::Sender<McpOutgoing>,
    next_id: AtomicI64,
    pending: PendingCalls,
    stop_tx: watch::Sender<bool>,
    join_handle: Mutex<Option<tokio::task::JoinHandle<()>>>,
    tools: OnceLock<Vec<serde_json::Value>>,
    request_timeout_ms: u64,
}

/// Resolves when the server answered its first requests or failed to do so.
pub struct Startup(oneshot::Receiver<ToolsResult>);

impl ExternalMcpClient {
    pub fn spawn(config: ExternalMcpConfig) -> (Self, Startup) {
        let (request_tx, request_rx) = mpsc::channel::<McpOutgoing>(64);
        let (stop_tx, stop_rx) = watch::channel(false);
        let (ready_tx, ready_rx) = oneshot::channel();

        let request_timeout_ms = config.request_timeout_ms;
        let pending = PendingCalls::default();
        let join_handle = tokio::spawn(run_server(
            config,
            request_rx,
            stop_rx,
            pending.clone(),
            ready_tx,
        ));

        let client = Self {
            request_tx,
            next_id: AtomicI64::new(FIRST_CALL_ID),
            pending,
            stop_tx,
            join_handle: Mutex::new(Some(join_handle)),
            tools: OnceLock::new(),
            request_timeout_ms,
        };
        (client, Startup(ready_rx))
    }

    pub async fn finish_startup(&self, startup: Startup) -> Result<(), ExternalMcpError> {
        let tools = startup
            .0
            .await
            .map_err(|_| ExternalMcpError::ProcessExited)??;
        self.tools.get_or_init(|| tools);
        Ok(())
    }

    /// `None` until the server is ready.
    pub fn tool_count(&self) -> Option<usize> {
        self.tools.get().map(Vec::len)
    }

    pub async fn call_tool(
        &self,
        tool_name: &str,
        arguments: serde_json::Value,
    ) -> Result<serde_json::Value, ExternalMcpError> {
        self.send_request(
            "tools/call",
            serde_json::json!({ "name": tool_name, "arguments": arguments }),
        )
        .await
    }

    pub async fn list_tools(&self) -> Result<Vec<serde_json::Value>, ExternalMcpError> {
        let result = self
            .send_request("tools/list", serde_json::json!({}))
            .await?;
        let tools = result
            .get("tools")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(tools)
    }

    pub fn is_alive(&self) -> bool {
        !self.request_tx.is_closed()
    }

    pub async fn stop(&self) {
        let _ = self.stop_tx.send(true);
        let Some(mut handle) = self.join_handle.lock().await.take() else {
            return;
        };
        if tokio::time::timeout(STOP_LIMIT, &mut handle).await.is_err() {
            log::warn!("External MCP server did not stop in time");
            handle.abort();
        }
    }

    async fn send_request(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, ExternalMcpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (response_tx, response_rx) = oneshot::channel();
        self.request_tx
            .send(McpOutgoing::Request {
                id,
                method: method.to_string(),
                params,
                response_tx,
            })
            .await
            .map_err(|_| ExternalMcpError::ChannelClosed)?;

        let limit = Duration::from_millis(self.request_timeout_ms);
        match tokio::time::timeout(limit, response_rx).await {
            Ok(response) => response.map_err(|_| ExternalMcpError::ChannelClosed)?,
            Err(_) => {
                self.cancel(id).await;
                Err(ExternalMcpError::RequestTimeout)
            }
        }
    }

    /// Does not wait for room in the channel: a server that reads nothing can keep
    /// it full, and the caller must get its timeout.
    async fn cancel(&self, id: i64) {
        self.pending.lock().await.remove(&id);
        let _ = self.request_tx.try_send(McpOutgoing::Notification {
            method: "notifications/cancelled".to_string(),
            params: serde_json::json!({ "requestId": id, "reason": "timeout" }),
        });
    }
}

async fn run_server(
    config: ExternalMcpConfig,
    mut request_rx: mpsc::Receiver<McpOutgoing>,
    mut stop_rx: watch::Receiver<bool>,
    pending: PendingCalls,
    ready_tx: oneshot::Sender<ToolsResult>,
) {
    let mut child = match server_command(&config).spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = ready_tx.send(Err(ExternalMcpError::ProcessSpawnFailed(e.to_string())));
            return;
        }
    };

    let group = child.id();
    let mut init_error = None;
    tokio::select! {
        _ = stop_rx.wait_for(|stopped| *stopped) => {}
        result = serve(&mut child, config.init_timeout_ms, &mut request_rx, &pending, ready_tx) => {
            init_error = result.err();
        }
    }

    kill_process_tree(&mut child, group).await;

    if let Some((ready_tx, error)) = init_error {
        log::error!("External MCP initialization failed: {}", error);
        let _ = ready_tx.send(Err(error));
    }
    for (_, tx) in pending.lock().await.drain() {
        let _ = tx.send(Err(ExternalMcpError::ProcessExited));
    }
}

fn server_command(config: &ExternalMcpConfig) -> Command {
    let mut cmd = Command::new(&config.binary);
    cmd.args(&config.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    if !config.env_vars.iter().any(|(k, _)| k == "PATH") {
        cmd.env("PATH", get_expanded_path());
    }
    for (key, value) in &config.env_vars {
        cmd.env(key, value);
    }
    if let Some(dir) = &config.working_dir {
        cmd.current_dir(dir);
    }
    cmd
}

/// A wrapper such as `npx` starts the real server as its child, so the kill goes
/// to the process group and not to the wrapper alone.
async fn kill_process_tree(child: &mut Child, group: Option<u32>) {
    if let Some(group) = group {
        let killed = tokio::time::timeout(KILL_LIMIT, tree_kill_command(group).status()).await;
        if !matches!(killed, Ok(Ok(_))) {
            log::warn!("External MCP process tree {} could not be killed", group);
        }
    }
    let _ = child.start_kill();
    let _ = tokio::time::timeout(KILL_LIMIT, child.wait()).await;
}

#[cfg(unix)]
fn tree_kill_command(group: u32) -> Command {
    let mut cmd = Command::new("/bin/kill");
    cmd.arg("-KILL").arg(format!("-{group}"));
    cmd.stderr(Stdio::null()).kill_on_drop(true);
    cmd
}

#[cfg(windows)]
fn tree_kill_command(root: u32) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let mut cmd = Command::new("taskkill");
    cmd.args(["/T", "/F", "/PID", &root.to_string()]);
    cmd.stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true);
    cmd
}

async fn log_stderr(stderr: ChildStderr) {
    let mut reader = BufReader::new(stderr);
    let mut line = String::new();
    while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
        log::warn!("[external_mcp stderr] {}", line.trim());
        line.clear();
    }
}

/// The channel of the replies has no limit: a reader that waits for the writer
/// stops the server's output, and then the server cannot read what is written.
async fn read_responses(
    mut stdout: BufReader<ChildStdout>,
    pending: PendingCalls,
    reply_tx: mpsc::UnboundedSender<serde_json::Value>,
) {
    loop {
        match read_json_line(&mut stdout).await {
            Ok(Some(message)) => match ServerMessage::from(message) {
                ServerMessage::Request(reply) => {
                    let _ = reply_tx.send(reply);
                }
                ServerMessage::Notification => {}
                ServerMessage::Response(response) => dispatch_response(response, &pending).await,
            },
            Ok(None) => return,
            Err(e) => {
                log::error!("External MCP read error: {}", e);
                return;
            }
        }
    }
}

/// Runs until the process exits or each sender is gone. The caller can drop it at
/// any await: the reader tasks end with it.
async fn serve(
    child: &mut Child,
    init_timeout_ms: u64,
    request_rx: &mut mpsc::Receiver<McpOutgoing>,
    pending: &PendingCalls,
    ready_tx: oneshot::Sender<ToolsResult>,
) -> Result<(), (oneshot::Sender<ToolsResult>, ExternalMcpError)> {
    let mut stdin = child.stdin.take().expect("stdin piped");
    let mut stdout = BufReader::new(child.stdout.take().expect("stdout piped"));
    let mut readers = JoinSet::new();
    readers.spawn(log_stderr(child.stderr.take().expect("stderr piped")));

    match mcp_initialize(&mut stdin, &mut stdout, init_timeout_ms).await {
        Ok(tools) => {
            let _ = ready_tx.send(Ok(tools));
        }
        Err(error) => return Err((ready_tx, error)),
    }
    let (reply_tx, mut reply_rx) = mpsc::unbounded_channel();
    readers.spawn(read_responses(stdout, pending.clone(), reply_tx));

    loop {
        tokio::select! {
            msg = request_rx.recv() => match msg {
                Some(message) => send_message(&mut stdin, message, pending).await,
                None => return Ok(()),
            },
            Some(reply) = reply_rx.recv() => {
                if let Err(e) = write_json_line(&mut stdin, &reply).await {
                    log::error!("Failed to write MCP reply: {}", e);
                }
            },
            status = child.wait() => {
                match status {
                    Ok(s) => log::warn!("External MCP process exited: {}", s),
                    Err(e) => log::error!("External MCP process error: {}", e),
                }
                return Ok(());
            }
        }
    }
}

async fn send_message(
    stdin: &mut ChildStdin,
    message: McpOutgoing,
    pending: &PendingCalls,
) {
    match message {
        McpOutgoing::Request { response_tx, .. } if response_tx.is_closed() => {}
        McpOutgoing::Request { id, method, params, response_tx } => {
            pending.lock().await.insert(id, response_tx);
            let request = serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params
            });
            if let Err(e) = write_json_line(stdin, &request).await {
                log::error!("Failed to write MCP request: {}", e);
                if let Some(tx) = pending.lock().await.remove(&id) {
                    let _ = tx.send(Err(ExternalMcpError::InvalidResponse(e.to_string())));
                }
            }
        }
        McpOutgoing::Notification { method, params } => {
            let _ = write_json_line(stdin, &serde_json::json!({
                "jsonrpc": "2.0",
                "method": method,
                "params": params
            })).await;
        }
    }
}

async fn mcp_initialize(
    stdin: &mut ChildStdin,
    stdout: &mut BufReader<ChildStdout>,
    init_timeout_ms: u64,
) -> Result<Vec<serde_json::Value>, ExternalMcpError> {
    write_json_line(
        stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": INITIALIZE_ID,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "clientInfo": { "name": "carbide", "version": "1.0" },
                "capabilities": {}
            }
        }),
    )
    .await
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?;

    let response = init_response(stdin, stdout, INITIALIZE_ID, init_timeout_ms)
        .await?
        .ok_or_else(|| ExternalMcpError::InitFailed("process exited during init".to_string()))?;

    if let Some(error) = response.get("error") {
        let msg = error
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("unknown");
        return Err(ExternalMcpError::InitFailed(msg.to_string()));
    }

    write_json_line(
        stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }),
    )
    .await
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?;

    write_json_line(
        stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": TOOLS_LIST_ID,
            "method": "tools/list",
            "params": {}
        }),
    )
    .await
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?;

    let tools_response = init_response(stdin, stdout, TOOLS_LIST_ID, init_timeout_ms)
        .await?
        .ok_or_else(|| ExternalMcpError::InitFailed("process exited during tools/list".to_string()))?;

    let tools = tools_response
        .get("result")
        .and_then(|r| r.get("tools"))
        .and_then(|t| t.as_array())
        .cloned()
        .unwrap_or_default();

    log::info!(
        "External MCP initialized with {} tools",
        tools.len()
    );

    Ok(tools)
}

enum ServerMessage {
    /// Holds the reply that the client owes.
    Request(serde_json::Value),
    Notification,
    Response(serde_json::Value),
}

impl From<serde_json::Value> for ServerMessage {
    fn from(message: serde_json::Value) -> Self {
        let Some(method) = message.get("method").and_then(|m| m.as_str()) else {
            return Self::Response(message);
        };
        let Some(id) = message.get("id") else {
            return Self::Notification;
        };
        Self::Request(if method == "ping" {
            serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} })
        } else {
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": METHOD_NOT_FOUND,
                    "message": format!("Method not found: {method}")
                }
            })
        })
    }
}

/// `None` when the server closed its output.
async fn init_response(
    stdin: &mut ChildStdin,
    stdout: &mut BufReader<ChildStdout>,
    id: i64,
    limit_ms: u64,
) -> Result<Option<serde_json::Value>, ExternalMcpError> {
    let limit = Duration::from_millis(limit_ms);
    tokio::time::timeout(limit, read_response(stdin, stdout, id))
        .await
        .map_err(|_| ExternalMcpError::InitTimeout)?
        .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))
}

async fn read_response(
    stdin: &mut ChildStdin,
    stdout: &mut BufReader<ChildStdout>,
    id: i64,
) -> Result<Option<serde_json::Value>, anyhow::Error> {
    while let Some(message) = read_json_line(stdout).await? {
        match ServerMessage::from(message) {
            ServerMessage::Request(reply) => write_json_line(stdin, &reply).await?,
            ServerMessage::Response(response) if response["id"] == id => {
                return Ok(Some(response));
            }
            ServerMessage::Response(_) | ServerMessage::Notification => {}
        }
    }
    Ok(None)
}

async fn dispatch_response(
    message: serde_json::Value,
    pending: &PendingCalls,
) {
    if let Some(id) = message.get("id").and_then(|v| v.as_i64()) {
        let mut pending = pending.lock().await;
        if let Some(tx) = pending.remove(&id) {
            if let Some(error) = message.get("error") {
                let msg = error
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("unknown error");
                let _ = tx.send(Err(ExternalMcpError::InvalidResponse(msg.to_string())));
            } else {
                let result = message
                    .get("result")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let _ = tx.send(Ok(result));
            }
        }
    }
}

async fn write_json_line(
    stdin: &mut ChildStdin,
    message: &serde_json::Value,
) -> Result<(), anyhow::Error> {
    let mut line = serde_json::to_string(message)?;
    line.push('\n');
    stdin.write_all(line.as_bytes()).await?;
    stdin.flush().await?;
    Ok(())
}

async fn read_json_line(
    reader: &mut BufReader<ChildStdout>,
) -> Result<Option<serde_json::Value>, anyhow::Error> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes_read = reader.read_line(&mut line).await?;
        if bytes_read == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(message) => return Ok(Some(message)),
            Err(_) => {
                log::debug!("[external_mcp stdout non-json] {}", trimmed);
                continue;
            }
        }
    }
}
