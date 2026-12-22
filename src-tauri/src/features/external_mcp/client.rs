use std::collections::HashMap;
use std::process::Stdio;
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

type ToolsResult = Result<Vec<serde_json::Value>, ExternalMcpError>;
type PendingCalls =
    Arc<Mutex<HashMap<i64, oneshot::Sender<Result<serde_json::Value, ExternalMcpError>>>>>;

enum McpOutgoing {
    Request {
        method: String,
        params: serde_json::Value,
        response_tx: oneshot::Sender<Result<serde_json::Value, ExternalMcpError>>,
    },
    Notification {
        method: String,
        params: serde_json::Value,
    },
}

pub struct ExternalMcpClient {
    request_tx: mpsc::Sender<McpOutgoing>,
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
        let join_handle = tokio::spawn(run_server(config, request_rx, stop_rx, ready_tx));

        let client = Self {
            request_tx,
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
        let (response_tx, response_rx) = oneshot::channel();
        self.request_tx
            .send(McpOutgoing::Request {
                method: method.to_string(),
                params,
                response_tx,
            })
            .await
            .map_err(|_| ExternalMcpError::ChannelClosed)?;

        tokio::time::timeout(
            std::time::Duration::from_millis(self.request_timeout_ms),
            response_rx,
        )
        .await
        .map_err(|_| ExternalMcpError::RequestTimeout)?
        .map_err(|_| ExternalMcpError::ChannelClosed)?
    }
}

async fn run_server(
    config: ExternalMcpConfig,
    mut request_rx: mpsc::Receiver<McpOutgoing>,
    mut stop_rx: watch::Receiver<bool>,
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
    let pending = PendingCalls::default();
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

async fn read_responses(mut stdout: BufReader<ChildStdout>, pending: PendingCalls) {
    loop {
        match read_json_line(&mut stdout).await {
            Ok(Some(message)) => dispatch_response(message, &pending).await,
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
    let stdin = Arc::new(Mutex::new(child.stdin.take().expect("stdin piped")));
    let mut stdout = BufReader::new(child.stdout.take().expect("stdout piped"));
    let mut readers = JoinSet::new();
    readers.spawn(log_stderr(child.stderr.take().expect("stderr piped")));

    let mut next_id: i64 = 1;
    match mcp_initialize(&stdin, &mut stdout, &mut next_id, init_timeout_ms).await {
        Ok(tools) => {
            let _ = ready_tx.send(Ok(tools));
        }
        Err(error) => return Err((ready_tx, error)),
    }
    readers.spawn(read_responses(stdout, pending.clone()));

    loop {
        tokio::select! {
            msg = request_rx.recv() => match msg {
                Some(message) => send_message(&stdin, message, &mut next_id, pending).await,
                None => return Ok(()),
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
    stdin: &Arc<Mutex<ChildStdin>>,
    message: McpOutgoing,
    next_id: &mut i64,
    pending: &PendingCalls,
) {
    match message {
        McpOutgoing::Request { method, params, response_tx } => {
            let id = *next_id;
            *next_id += 1;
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
    stdin: &Arc<Mutex<ChildStdin>>,
    stdout: &mut BufReader<ChildStdout>,
    next_id: &mut i64,
    init_timeout_ms: u64,
) -> Result<Vec<serde_json::Value>, ExternalMcpError> {
    let id = *next_id;
    *next_id += 1;

    write_json_line(
        stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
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

    let response = tokio::time::timeout(
        std::time::Duration::from_millis(init_timeout_ms),
        read_json_line(stdout),
    )
    .await
    .map_err(|_| ExternalMcpError::InitTimeout)?
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?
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

    let tools_id = *next_id;
    *next_id += 1;

    write_json_line(
        stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": tools_id,
            "method": "tools/list",
            "params": {}
        }),
    )
    .await
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?;

    let tools_response = tokio::time::timeout(
        std::time::Duration::from_millis(init_timeout_ms),
        read_json_line(stdout),
    )
    .await
    .map_err(|_| ExternalMcpError::InitTimeout)?
    .map_err(|e| ExternalMcpError::InitFailed(e.to_string()))?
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
    stdin: &Arc<Mutex<ChildStdin>>,
    message: &serde_json::Value,
) -> Result<(), anyhow::Error> {
    let mut line = serde_json::to_string(message)?;
    line.push('\n');
    let mut stdin = stdin.lock().await;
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
