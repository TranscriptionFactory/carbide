use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::ai::cli_model::with_model_flag;
use crate::features::ai::text_run_lockdown::restrict_text_run_args;
use crate::features::notes::service::is_same_entry;
use crate::shared::lsp_client::provider::LspProvider;
use crate::shared::lsp_client::{
    forwarding, uri_utils, LspClientError, LspSessionStatus, RestartableConfig,
    RestartableLspClient, ServerNotification, ServerRequest,
};
use crate::shared::lsp_client::restartable::StartCheck;
use crate::shared::storage;
use crate::shared::vault_path;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

use super::iwe_config_approval::{
    self, iwe_config_path, locate_iwe_config, IweConfigApprovals, IWE_CONFIG_NOT_APPROVED,
};
use super::provider::{provider_for, resolve_markdown_lsp_startup, IweProvider, IweStartup};
use super::types::*;
use super::vault_write::{real_entry_in_vault, real_file_in_vault};

pub struct MarkdownLspState {
    clients: Mutex<HashMap<String, RestartableLspClient>>,
    start_generations: Arc<Mutex<HashMap<String, u64>>>,
    pending_starts: Mutex<HashMap<String, (u64, tokio::sync::oneshot::Sender<()>)>>,
    vault_paths: Mutex<HashMap<String, std::path::PathBuf>>,
    pending_workspace_edit: Arc<Mutex<Option<MarkdownLspWorkspaceEditResult>>>,
}

impl Default for MarkdownLspState {
    fn default() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            start_generations: Arc::new(Mutex::new(HashMap::new())),
            pending_starts: Mutex::new(HashMap::new()),
            vault_paths: Mutex::new(HashMap::new()),
            pending_workspace_edit: Arc::new(Mutex::new(None)),
        }
    }
}

impl MarkdownLspState {
    pub async fn shutdown(&self) {
        for (id, client) in self.clients.lock().await.drain() {
            log::info!("Stopping markdown LSP for vault {}", id);
            client.stop().await;
        }
    }

    async fn request(
        &self,
        vault_id: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let handle = {
            let clients = self.clients.lock().await;
            clients
                .get(vault_id)
                .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?
                .request_handle()
        };
        handle.send_request(method, params).await.map_err(err)
    }

    async fn notify(
        &self,
        vault_id: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<(), String> {
        let handle = {
            let clients = self.clients.lock().await;
            clients
                .get(vault_id)
                .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?
                .request_handle()
        };
        handle.send_notification(method, params).await.map_err(err)
    }
}

fn file_uri(vault_path: &std::path::Path, file_path: &str) -> String {
    uri_utils::file_uri(vault_path, file_path)
}

fn err(e: LspClientError) -> String {
    e.to_string()
}

fn text_document_identifier(uri: &str) -> serde_json::Value {
    serde_json::json!({ "uri": uri })
}

fn position(line: u32, character: u32) -> serde_json::Value {
    serde_json::json!({ "line": line, "character": character })
}

fn text_document_position(uri: &str, line: u32, character: u32) -> serde_json::Value {
    serde_json::json!({
        "textDocument": text_document_identifier(uri),
        "position": position(line, character)
    })
}

fn markdown_lsp_state(app: &AppHandle) -> tauri::State<'_, MarkdownLspState> {
    app.state::<MarkdownLspState>()
}

fn lsp_severity_to_string(severity: Option<u64>) -> String {
    forwarding::lsp_severity_to_string(severity).to_string()
}

fn parse_lsp_diagnostics(
    params: &serde_json::Value,
) -> Option<(String, Vec<MarkdownLspDiagnostic>)> {
    let uri = params.get("uri")?.as_str()?.to_string();
    let diags = params
        .get("diagnostics")?
        .as_array()?
        .iter()
        .filter_map(|d| {
            let range = d.get("range")?;
            let start = range.get("start")?;
            let end = range.get("end")?;
            Some(MarkdownLspDiagnostic {
                line: start.get("line")?.as_u64()? as u32,
                character: start.get("character")?.as_u64()? as u32,
                end_line: end.get("line")?.as_u64()? as u32,
                end_character: end.get("character")?.as_u64()? as u32,
                severity: lsp_severity_to_string(d.get("severity").and_then(|s| s.as_u64())),
                message: d.get("message")?.as_str()?.to_string(),
            })
        })
        .collect();
    Some((uri, diags))
}

fn spawn_notification_forwarder(
    app: AppHandle,
    vault_id: String,
    mut notification_rx: tokio::sync::mpsc::Receiver<ServerNotification>,
) {
    tokio::spawn(async move {
        while let Some(notification) = notification_rx.recv().await {
            if notification.method == "textDocument/publishDiagnostics" {
                if let Some((uri, diagnostics)) = parse_lsp_diagnostics(&notification.params) {
                    let _ = app.emit(
                        "markdown_lsp_event",
                        MarkdownLspEvent::DiagnosticsUpdated {
                            vault_id: vault_id.clone(),
                            uri,
                            diagnostics,
                        },
                    );
                }
            }
        }
    });
}

fn spawn_server_request_handler(
    vault_path: std::path::PathBuf,
    pending_workspace_edit: Arc<Mutex<Option<MarkdownLspWorkspaceEditResult>>>,
    mut server_request_rx: tokio::sync::mpsc::Receiver<ServerRequest>,
) {
    tokio::spawn(async move {
        while let Some(req) = server_request_rx.recv().await {
            if req.method == "workspace/applyEdit" {
                log::info!(
                    "workspace/applyEdit received, applying edits for vault {}",
                    vault_path.display()
                );
                let edit_param = &req.params;
                let edit = if let Some(e) = edit_param.get("edit") {
                    e
                } else {
                    edit_param
                };
                let result = apply_workspace_edit(&vault_path, edit).await;
                match &result {
                    Ok(r) => {
                        log::info!(
                            "workspace/applyEdit applied: created={} modified={} deleted={} errors={}",
                            r.files_created.len(),
                            r.files_modified.len(),
                            r.files_deleted.len(),
                            r.errors.len()
                        );
                        *pending_workspace_edit.lock().await = Some(r.clone());
                        let _ = req.response_tx.send(serde_json::json!({"applied": true}));
                    }
                    Err(e) => {
                        log::warn!("workspace/applyEdit failed: {}", e);
                        let _ = req
                            .response_tx
                            .send(serde_json::json!({"applied": false, "failureReason": e}));
                    }
                }
            } else {
                log::debug!("Unhandled server request: {}", req.method);
                let _ = req.response_tx.send(serde_json::Value::Null);
            }
        }
    });
}

fn map_lsp_session_status(status: &LspSessionStatus) -> MarkdownLspStatus {
    match status {
        LspSessionStatus::Starting => MarkdownLspStatus::Starting,
        LspSessionStatus::Running => MarkdownLspStatus::Running,
        LspSessionStatus::Restarting { attempt } => {
            MarkdownLspStatus::Restarting { attempt: *attempt }
        }
        LspSessionStatus::Stopped => MarkdownLspStatus::Stopped,
        LspSessionStatus::Failed { message } => MarkdownLspStatus::Failed {
            message: message.clone(),
        },
    }
}

fn spawn_status_forwarder(
    app: AppHandle,
    vault_id: String,
    generation: u64,
    start_generations: Arc<Mutex<HashMap<String, u64>>>,
    mut status_rx: tokio::sync::mpsc::Receiver<LspSessionStatus>,
) {
    tokio::spawn(async move {
        while let Some(status) = status_rx.recv().await {
            if start_generations.lock().await.get(&vault_id).copied() != Some(generation) {
                return;
            }
            let _ = app.emit(
                "markdown_lsp_event",
                MarkdownLspEvent::StatusChanged {
                    vault_id: vault_id.clone(),
                    status: map_lsp_session_status(&status),
                },
            );
        }
    });
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_start(
    app: AppHandle,
    vault_id: String,
    provider: Option<String>,
    custom_binary_path: Option<String>,
    startup_reason: Option<String>,
    initial_iwe_provider_config: Option<AiProviderConfig>,
) -> Result<MarkdownLspStartResult, String> {
    let startup_started_at = Instant::now();
    let vault_mode = storage::vault_mode_for_id(&app, &vault_id)?;
    if vault_mode == storage::VaultMode::Browse {
        return Err("Markdown LSP is only available in vault mode".to_string());
    }

    let vault_path = storage::vault_path(&app, &vault_id)?;
    let root_uri = tauri::Url::from_file_path(&vault_path)
        .map_err(|_| "invalid vault path for URI".to_string())?
        .to_string();

    let custom_ref = custom_binary_path.as_deref();
    let preferred = provider.as_deref().unwrap_or("iwes");
    let startup_reason = startup_reason.unwrap_or_else(|| "initial_start".to_string());
    let resolution_started_at = Instant::now();
    let iwe = IweStartup {
        approvals: iwe_config_approvals(&app)?,
        vault_id: &vault_id,
        provider_config: initial_iwe_provider_config.as_ref(),
    };
    let startup =
        resolve_markdown_lsp_startup(&app, preferred, custom_ref, &vault_path, &iwe).await?;
    log::info!(
        "markdown_lsp_startup phase=resolve_startup startup_reason={} requested_provider={} effective_provider={} duration_ms={}",
        startup_reason,
        preferred,
        startup.effective_provider.as_str(),
        resolution_started_at.elapsed().as_millis()
    );
    let effective_provider = startup.effective_provider;
    let lsp_provider = startup.lsp_provider;

    let pre_start_started_at = Instant::now();
    lsp_provider.on_pre_start(&app, &vault_path).await?;
    log::info!(
        "markdown_lsp_startup phase=on_pre_start startup_reason={} effective_provider={} duration_ms={}",
        startup_reason,
        effective_provider.as_str(),
        pre_start_started_at.elapsed().as_millis()
    );

    let working_dir = vault_path
        .to_str()
        .ok_or("invalid vault path encoding")?;
    let config = lsp_provider.build_config(&startup.binary_path, &root_uri, working_dir);

    let mut restartable = RestartableConfig::new(config);
    if matches!(effective_provider, MarkdownLspProvider::Iwes) {
        let approvals = iwe.approvals.clone();
        let checked_vault_id = vault_id.clone();
        let checked_vault_path = vault_path.clone();
        restartable.start_check = Some(StartCheck::new(move || {
            let config_path = locate_iwe_config(&checked_vault_path)?;
            iwe_config_approval::check_iwe_config(&approvals, &checked_vault_id, &config_path)
        }));
    }

    let vault_risk = vault_path::analyze(&vault_path);
    if vault_risk.is_cloud_backed {
        log::warn!(
            "markdown_lsp_startup vault_path_risk=cloud_backed provider={}",
            vault_risk.cloud_provider.unwrap_or("unknown")
        );
    }

    let state = markdown_lsp_state(&app);
    state
        .vault_paths
        .lock()
        .await
        .insert(vault_id.clone(), vault_path.clone());
    let generation = {
        let mut generations = state.start_generations.lock().await;
        let generation = generations.entry(vault_id.clone()).or_default();
        *generation += 1;
        *generation
    };

    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    if let Some(previous) = state
        .pending_starts
        .lock()
        .await
        .insert(vault_id.clone(), (generation, cancel_tx))
    {
        let _ = previous.1.send(());
    }

    let spawn_started_at = Instant::now();
    let start_result = RestartableLspClient::start_cancellable(
        restartable,
        cancel_rx,
    )
    .await;
    {
        let mut pending_starts = state.pending_starts.lock().await;
        if pending_starts.get(&vault_id).map(|pending| pending.0) == Some(generation) {
            pending_starts.remove(&vault_id);
        }
    }
    let (mut client, server_caps_json) = start_result.map_err(err)?;
    let server_capabilities = MarkdownLspServerCapabilities::from_initialize_result(&server_caps_json);
    log::info!(
        "markdown_lsp_startup phase=lsp_initialize_completed startup_reason={} effective_provider={} duration_ms={}",
        startup_reason,
        effective_provider.as_str(),
        spawn_started_at.elapsed().as_millis()
    );

    let trigger_characters = effective_provider.completion_trigger_characters();

    if let Some(rx) = client.take_notification_rx() {
        spawn_notification_forwarder(app.clone(), vault_id.clone(), rx);
    }

    if lsp_provider.supports_workspace_edit() {
        if let Some(rx) = client.take_server_request_rx() {
            spawn_server_request_handler(
                vault_path.clone(),
                state.pending_workspace_edit.clone(),
                rx,
            );
        }
    }

    if let Some(rx) = client.take_status_rx() {
        spawn_status_forwarder(
            app.clone(),
            vault_id.clone(),
            generation,
            state.start_generations.clone(),
            rx,
        );
    }

    let old = {
        let generations = state.start_generations.lock().await;
        if generations.get(&vault_id).copied() != Some(generation) {
            drop(generations);
            client.stop().await;
            return Err("markdown_lsp:start_superseded".to_string());
        }
        state.clients.lock().await.insert(vault_id, client)
    };
    if let Some(old) = old {
        old.stop().await;
    }
    log::info!(
        "markdown_lsp_startup phase=complete startup_reason={} effective_provider={} total_duration_ms={}",
        startup_reason,
        effective_provider.as_str(),
        startup_started_at.elapsed().as_millis()
    );
    Ok(MarkdownLspStartResult {
        completion_trigger_characters: trigger_characters,
        effective_provider,
        server_capabilities,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_stop(app: AppHandle, vault_id: String) -> Result<(), String> {
    let state = markdown_lsp_state(&app);
    {
        let mut generations = state.start_generations.lock().await;
        let generation = generations.entry(vault_id.clone()).or_default();
        *generation += 1;
    }
    if let Some((_, pending)) = state.pending_starts.lock().await.remove(&vault_id) {
        let _ = pending.send(());
    }
    let client = state.clients.lock().await.remove(&vault_id);
    state.vault_paths.lock().await.remove(&vault_id);
    if let Some(client) = client {
        client.stop().await;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_did_open(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    content: String,
) -> Result<(), String> {
    let state = markdown_lsp_state(&app);
    let vault_path = state
        .vault_paths
        .lock()
        .await
        .get(&vault_id)
        .cloned()
        .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?;
    let uri = file_uri(&vault_path, &file_path);
    state
        .notify(
            &vault_id,
            "textDocument/didOpen",
            serde_json::json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": "markdown",
                    "version": 1,
                    "text": content
                }
            }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_did_change(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    version: i32,
    content: String,
) -> Result<(), String> {
    let state = markdown_lsp_state(&app);
    let vault_path = state
        .vault_paths
        .lock()
        .await
        .get(&vault_id)
        .cloned()
        .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?;
    let uri = file_uri(&vault_path, &file_path);
    state
        .notify(
            &vault_id,
            "textDocument/didChange",
            serde_json::json!({
                "textDocument": { "uri": uri, "version": version },
                "contentChanges": [{ "text": content }]
            }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_did_save(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    content: String,
) -> Result<(), String> {
    let state = markdown_lsp_state(&app);
    let vault_path = state
        .vault_paths
        .lock()
        .await
        .get(&vault_id)
        .cloned()
        .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?;
    let uri = file_uri(&vault_path, &file_path);
    state
        .notify(
            &vault_id,
            "textDocument/didSave",
            serde_json::json!({
                "textDocument": { "uri": uri },
                "text": content
            }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_did_close(
    app: AppHandle,
    vault_id: String,
    file_path: String,
) -> Result<(), String> {
    let state = markdown_lsp_state(&app);
    let vault_path = state
        .vault_paths
        .lock()
        .await
        .get(&vault_id)
        .cloned()
        .ok_or_else(|| format!("markdown_lsp:not_started:{}", vault_id))?;
    let uri = file_uri(&vault_path, &file_path);
    state
        .notify(
            &vault_id,
            "textDocument/didClose",
            serde_json::json!({
                "textDocument": { "uri": uri }
            }),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_hover(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<MarkdownLspHoverResult, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/hover",
            text_document_position(&uri, line, character),
        )
        .await?;

    let contents = result
        .get("contents")
        .and_then(|c| c.get("value"))
        .and_then(|v| v.as_str())
        .map(String::from);

    Ok(MarkdownLspHoverResult { contents })
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_references(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Vec<MarkdownLspLocation>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/references",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri),
                "position": position(line, character),
                "context": { "includeDeclaration": true }
            }),
        )
        .await?;

    parse_locations(&result)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_definition(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Vec<MarkdownLspLocation>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/definition",
            text_document_position(&uri, line, character),
        )
        .await?;

    parse_locations(&result)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_code_actions(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    start_line: u32,
    start_character: u32,
    end_line: u32,
    end_character: u32,
) -> Result<Vec<MarkdownLspCodeAction>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/codeAction",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri),
                "range": {
                    "start": position(start_line, start_character),
                    "end": position(end_line, end_character)
                },
                "context": { "diagnostics": [] }
            }),
        )
        .await?;

    let actions = result
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|a| {
            Some(MarkdownLspCodeAction {
                title: a.get("title")?.as_str()?.to_string(),
                kind: a.get("kind").and_then(|k| k.as_str()).map(String::from),
                data: a.get("data").map(|d| d.to_string()),
                raw_json: a.to_string(),
            })
        })
        .collect();

    Ok(actions)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_code_action_resolve(
    app: AppHandle,
    vault_id: String,
    code_action_json: String,
) -> Result<MarkdownLspWorkspaceEditResult, String> {
    let state = markdown_lsp_state(&app);
    *state.pending_workspace_edit.lock().await = None;

    let parsed: serde_json::Value =
        serde_json::from_str(&code_action_json).map_err(|e| e.to_string())?;

    // If the code action already contains an edit, apply it directly
    // (server returned a fully-resolved action or doesn't support codeAction/resolve)
    if let Some(edit) = parsed.get("edit") {
        log::info!("code_action_resolve: action already has edit, applying directly");
        let vault_path = storage::vault_path(&app, &vault_id)?;
        return apply_workspace_edit(&vault_path, edit).await;
    }

    let result = markdown_lsp_state(&app)
        .request(&vault_id, "codeAction/resolve", parsed)
        .await?;

    if let Some(pending) = state.pending_workspace_edit.lock().await.take() {
        log::info!("code_action_resolve: using workspace/applyEdit result (already applied)");
        return Ok(pending);
    }

    let vault_path = storage::vault_path(&app, &vault_id)?;
    apply_workspace_edit(&vault_path, &result).await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_workspace_symbols(
    app: AppHandle,
    vault_id: String,
    query: String,
) -> Result<Vec<MarkdownLspSymbol>, String> {
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "workspace/symbol",
            serde_json::json!({ "query": query }),
        )
        .await?;

    let symbols = result
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|s| {
            let loc = s.get("location")?;
            Some(MarkdownLspSymbol {
                name: s.get("name")?.as_str()?.to_string(),
                kind: s.get("kind")?.as_u64()? as u32,
                location: parse_location_obj(loc)?,
            })
        })
        .collect();

    Ok(symbols)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_rename(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
    new_name: String,
) -> Result<MarkdownLspWorkspaceEditResult, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/rename",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri),
                "position": position(line, character),
                "newName": new_name
            }),
        )
        .await?;

    apply_workspace_edit(&vault_path, &result).await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_prepare_rename(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Option<MarkdownLspPrepareRenameResult>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/prepareRename",
            text_document_position(&uri, line, character),
        )
        .await?;

    if result.is_null() {
        return Ok(None);
    }

    let range = result
        .get("range")
        .and_then(parse_range_obj)
        .ok_or("invalid prepareRename response")?;
    let placeholder = result
        .get("placeholder")
        .and_then(|p| p.as_str())
        .unwrap_or("")
        .to_string();

    Ok(Some(MarkdownLspPrepareRenameResult { range, placeholder }))
}

fn normalize_completion_item(item: &serde_json::Value) -> Option<MarkdownLspCompletionItem> {
    let raw_label = item.get("label")?.as_str()?.to_string();
    let title_part = raw_label.trim().trim_start_matches("🔗").trim();

    let (text_edit_text, text_edit_range) = extract_text_edit(item);
    let raw_insert = text_edit_text
        .or_else(|| item.get("insertText").and_then(|t| t.as_str()).map(String::from));

    let (label, insert_text) = if title_part.is_empty() {
        let fallback = label_from_text(&raw_insert)?;
        let fixed_insert = raw_insert.map(|t| {
            if t.starts_with("[](") {
                format!("[{}]({}", &fallback, &t[3..])
            } else {
                t
            }
        });
        (fallback, fixed_insert)
    } else {
        (raw_label, raw_insert)
    };
    Some(MarkdownLspCompletionItem {
        label,
        detail: item
            .get("detail")
            .and_then(|d| d.as_str())
            .map(String::from),
        insert_text,
        filter_text: item
            .get("filterText")
            .and_then(|f| f.as_str())
            .map(String::from),
        text_edit_range,
    })
}

fn extract_text_edit(item: &serde_json::Value) -> (Option<String>, Option<MarkdownLspRange>) {
    let te = match item.get("textEdit") {
        Some(v) if !v.is_null() => v,
        _ => return (None, None),
    };
    let new_text = te
        .get("newText")
        .and_then(|t| t.as_str())
        .map(String::from);
    let range = te.get("range").and_then(parse_range_obj).or_else(|| {
        te.get("insert").and_then(parse_range_obj)
    });
    (new_text, range)
}

fn label_from_text(raw_insert: &Option<String>) -> Option<String> {
    let text = raw_insert.as_deref()?;
    let dest = text
        .find("](")
        .and_then(|start| {
            let rest = &text[start + 2..];
            rest.find(')').map(|end| &rest[..end])
        })
        .unwrap_or(text);
    let segment = dest.rsplit('/').next().unwrap_or(dest);
    let segment = segment.strip_suffix(".md").unwrap_or(segment);
    let decoded = percent_decode(segment);
    let label = decoded.trim().to_string();
    if label.is_empty() {
        return None;
    }
    Some(label)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_completion(
    app: AppHandle,
    vault_id: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<Vec<MarkdownLspCompletionItem>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    log::trace!("Marksman completion request uri={}", uri);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/completion",
            text_document_position(&uri, line, character),
        )
        .await?;

    let items_val = if result.get("items").is_some() {
        result.get("items")
    } else if result.is_array() {
        Some(&result)
    } else {
        None
    };

    let empty_vec = vec![];
    let raw_items = items_val.and_then(|v| v.as_array()).unwrap_or(&empty_vec);
    for item in raw_items.iter() {
        log::trace!(
            "LSP completion item: label={:?} insertText={:?} textEdit={:?} detail={:?}",
            item.get("label").and_then(|v| v.as_str()),
            item.get("insertText").and_then(|v| v.as_str()),
            item.get("textEdit"),
            item.get("detail").and_then(|v| v.as_str()),
        );
    }
    let items = raw_items
        .iter()
        .filter_map(normalize_completion_item)
        .collect();

    Ok(items)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_formatting(
    app: AppHandle,
    vault_id: String,
    file_path: String,
) -> Result<Vec<MarkdownLspTextEdit>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/formatting",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri),
                "options": { "tabSize": 4, "insertSpaces": true }
            }),
        )
        .await?;

    let edits = result
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|edit| {
            let range = parse_range_obj(edit.get("range")?)?;
            Some(MarkdownLspTextEdit {
                range,
                new_text: edit.get("newText")?.as_str()?.replace('\t', "    "),
            })
        })
        .collect();

    Ok(edits)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_inlay_hints(
    app: AppHandle,
    vault_id: String,
    file_path: String,
) -> Result<Vec<MarkdownLspInlayHint>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/inlayHint",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri),
                "range": {
                    "start": position(0, 0),
                    "end": position(u32::MAX, 0)
                }
            }),
        )
        .await?;

    let hints = result
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|hint| {
            let pos = hint.get("position")?;
            let label = if let Some(s) = hint.get("label").and_then(|l| l.as_str()) {
                s.to_string()
            } else if let Some(parts) = hint.get("label").and_then(|l| l.as_array()) {
                parts
                    .iter()
                    .filter_map(|p| p.get("value").and_then(|v| v.as_str()))
                    .collect::<Vec<_>>()
                    .join("")
            } else {
                return None;
            };
            Some(MarkdownLspInlayHint {
                position_line: pos.get("line")?.as_u64()? as u32,
                position_character: pos.get("character")?.as_u64()? as u32,
                label,
            })
        })
        .collect();

    Ok(hints)
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_document_symbols(
    app: AppHandle,
    vault_id: String,
    file_path: String,
) -> Result<Vec<MarkdownLspDocumentSymbol>, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let uri = file_uri(&vault_path, &file_path);
    let result = markdown_lsp_state(&app)
        .request(
            &vault_id,
            "textDocument/documentSymbol",
            serde_json::json!({
                "textDocument": text_document_identifier(&uri)
            }),
        )
        .await?;

    let symbols = result
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|s| {
            let loc = s.get("location")?;
            Some(MarkdownLspDocumentSymbol {
                name: s.get("name")?.as_str()?.to_string(),
                kind: s.get("kind")?.as_u64()? as u32,
                container_name: s
                    .get("containerName")
                    .and_then(|c| c.as_str())
                    .map(String::from),
                location: parse_location_obj(loc)?,
            })
        })
        .collect();

    Ok(symbols)
}

fn parse_range_obj(v: &serde_json::Value) -> Option<MarkdownLspRange> {
    let start = v.get("start")?;
    let end = v.get("end")?;
    Some(MarkdownLspRange {
        start_line: start.get("line")?.as_u64()? as u32,
        start_character: start.get("character")?.as_u64()? as u32,
        end_line: end.get("line")?.as_u64()? as u32,
        end_character: end.get("character")?.as_u64()? as u32,
    })
}

fn parse_location_obj(v: &serde_json::Value) -> Option<MarkdownLspLocation> {
    Some(MarkdownLspLocation {
        uri: v.get("uri")?.as_str()?.to_string(),
        range: parse_range_obj(v.get("range")?)?,
    })
}

fn parse_locations(v: &serde_json::Value) -> Result<Vec<MarkdownLspLocation>, String> {
    if v.is_null() {
        return Ok(vec![]);
    }
    if let Some(obj) = v.as_object() {
        if obj.contains_key("uri") {
            return Ok(parse_location_obj(v).into_iter().collect());
        }
    }
    Ok(v.as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(parse_location_obj)
        .collect())
}

fn uri_to_path(uri: &str) -> Result<std::path::PathBuf, String> {
    // IWE sometimes returns URIs with the workspace root prepended to an absolute file URI,
    // e.g. "file:///vault/path/file:///vault/path/note.md". Detect and fix this.
    let effective_uri = if let Some(idx) = uri.rfind("file:///") {
        if idx > 0 {
            log::warn!(
                "uri_to_path: detected double-prefixed URI, extracting inner URI from: {}",
                uri
            );
            &uri[idx..]
        } else {
            uri
        }
    } else {
        uri
    };
    let parsed = url::Url::parse(effective_uri)
        .map_err(|e| format!("invalid URI '{}': {}", effective_uri, e))?;
    parsed
        .to_file_path()
        .map_err(|_| format!("non-file URI: {}", effective_uri))
}

fn percent_decode(s: &str) -> String {
    uri_utils::percent_decode(s)
}

pub(crate) async fn apply_workspace_edit(
    vault_path: &Path,
    edit_response: &serde_json::Value,
) -> Result<MarkdownLspWorkspaceEditResult, String> {
    let mut result = MarkdownLspWorkspaceEditResult {
        files_created: vec![],
        files_deleted: vec![],
        files_modified: vec![],
        errors: vec![],
    };

    let edit = if let Some(e) = edit_response.get("edit") {
        e
    } else {
        edit_response
    };

    log::debug!(
        "apply_workspace_edit: edit_keys={:?} edit_preview={}",
        edit.as_object().map(|o| o.keys().collect::<Vec<_>>()),
        &edit.to_string()[..edit.to_string().len().min(500)]
    );

    result.errors = refused_paths(vault_path, edit);
    if !result.errors.is_empty() {
        return Ok(result);
    }

    let changes = edit.get("documentChanges").and_then(|c| c.as_array());
    if let Some(ops) = changes {
        for op in ops {
            if let Some(kind) = op.get("kind").and_then(|k| k.as_str()) {
                match kind {
                    "create" => match apply_create_file(vault_path, op).await {
                        Err(e) => result.errors.push(e),
                        Ok(Applied::No) => {}
                        Ok(Applied::Yes) => {
                            if let Some(uri) = op.get("uri").and_then(|u| u.as_str()) {
                                result.files_created.push(uri.to_string());
                            }
                        }
                    },
                    "delete" => {
                        if let Err(e) = apply_delete_file(vault_path, op).await {
                            result.errors.push(e);
                        } else if let Some(uri) = op.get("uri").and_then(|u| u.as_str()) {
                            result.files_deleted.push(uri.to_string());
                        }
                    }
                    "rename" => match apply_rename_file(vault_path, op).await {
                        Err(e) => result.errors.push(e),
                        Ok(Applied::No) => {}
                        Ok(Applied::Yes) => {
                            if let Some(old) = op.get("oldUri").and_then(|u| u.as_str()) {
                                result.files_deleted.push(old.to_string());
                            }
                            if let Some(new) = op.get("newUri").and_then(|u| u.as_str()) {
                                result.files_created.push(new.to_string());
                            }
                        }
                    },
                    _ => {}
                }
            } else if op.get("textDocument").is_some() {
                if let Err(e) = apply_text_document_edit(vault_path, op).await {
                    result.errors.push(e);
                } else if let Some(uri) = op
                    .get("textDocument")
                    .and_then(|td| td.get("uri"))
                    .and_then(|u| u.as_str())
                {
                    if !result.files_modified.contains(&uri.to_string()) {
                        result.files_modified.push(uri.to_string());
                    }
                }
            }
        }
    }

    if let Some(simple_changes) = edit.get("changes").and_then(|c| c.as_object()) {
        for (uri, edits) in simple_changes {
            if let Err(e) = apply_simple_text_edits(vault_path, uri, edits).await {
                result.errors.push(e);
            } else if !result.files_modified.contains(uri) {
                result.files_modified.push(uri.clone());
            }
        }
    }

    Ok(result)
}

enum Applied {
    Yes,
    No,
}

#[derive(Clone, Copy, PartialEq)]
enum OnExisting {
    Replace,
    Ignore,
    Refuse,
}

/// What a create or a rename does if its target exists. `overwrite` wins over
/// `ignoreIfExists`, as the language server protocol says.
fn on_existing(op: &serde_json::Value) -> OnExisting {
    let is_set = |option: &str| op.pointer(option).and_then(|v| v.as_bool()) == Some(true);
    if is_set("/options/overwrite") {
        OnExisting::Replace
    } else if is_set("/options/ignoreIfExists") {
        OnExisting::Ignore
    } else {
        OnExisting::Refuse
    }
}

fn already_exists(path: &Path) -> String {
    format!("{} already exists. Carbide does not replace it.", path.display())
}

/// One error for each step whose path is not in the vault or that would replace a file,
/// found before the first step runs, so that a refused step does not leave the edit
/// half applied.
fn refused_paths(vault_path: &Path, edit: &serde_json::Value) -> Vec<String> {
    let mut planned = PlannedPaths::default();
    let mut errors = Vec::new();
    let operations = edit.get("documentChanges").and_then(|c| c.as_array());
    for operation in operations.into_iter().flatten() {
        errors.extend(check_operation(vault_path, operation, &mut planned).err());
    }
    let changes = edit.get("changes").and_then(|c| c.as_object());
    for uri in changes.into_iter().flat_map(|changes| changes.keys()) {
        errors.extend(check_file(vault_path, uri, &planned).err());
    }
    errors
}

struct PlannedRename {
    old: PathBuf,
    new: PathBuf,
}

/// What the earlier steps of an edit do to the paths of the vault.
#[derive(Default)]
struct PlannedPaths {
    renames: Vec<PlannedRename>,
    /// True for a name that a step takes, false for a name that a step frees.
    names: HashMap<PathBuf, bool>,
}

impl PlannedPaths {
    fn is_taken(&self, path: &Path) -> bool {
        match path.ancestors().find_map(|part| self.names.get_key_value(part)) {
            Some((_, false)) => false,
            Some((name, true)) if name == path => true,
            _ => self.before(path).symlink_metadata().is_ok(),
        }
    }

    /// Where the file at `path` is now, before the renames of the edit move it there.
    fn before(&self, path: &Path) -> PathBuf {
        self.renames.iter().rev().fold(path.to_path_buf(), |path, rename| {
            match path.strip_prefix(&rename.new) {
                Ok(below) if below.as_os_str().is_empty() => rename.old.clone(),
                Ok(below) => rename.old.join(below),
                Err(_) => path,
            }
        })
    }
}

fn check_operation(
    vault_path: &Path,
    operation: &serde_json::Value,
    planned: &mut PlannedPaths,
) -> Result<(), String> {
    let uri = |key: &str| {
        operation
            .get(key)
            .and_then(|uri| uri.as_str())
            .ok_or_else(|| format!("missing {key} in a workspace edit"))
    };
    match operation.get("kind").and_then(|kind| kind.as_str()) {
        Some("create") => {
            let path = check_file(vault_path, uri("uri")?, planned)?;
            if on_existing(operation) == OnExisting::Refuse && planned.is_taken(&path) {
                return Err(already_exists(&path));
            }
            planned.names.insert(path, true);
            Ok(())
        }
        Some("delete") => {
            let path = check_entry(vault_path, uri("uri")?, planned)?;
            planned.names.insert(path, false);
            Ok(())
        }
        Some("rename") => {
            let old = check_entry(vault_path, uri("oldUri")?, planned)?;
            let new = check_entry(vault_path, uri("newUri")?, planned)?;
            if planned.is_taken(&new) && !is_same_entry(&planned.before(&old), &planned.before(&new)) {
                match on_existing(operation) {
                    OnExisting::Replace => {}
                    OnExisting::Ignore => return Ok(()),
                    OnExisting::Refuse => return Err(already_exists(&new)),
                }
            }
            planned.names.insert(old.clone(), false);
            planned.names.insert(new.clone(), true);
            planned.renames.push(PlannedRename { old, new });
            Ok(())
        }
        Some(_) => Ok(()),
        None => match operation.get("textDocument") {
            Some(document) => {
                let uri = document
                    .get("uri")
                    .and_then(|uri| uri.as_str())
                    .ok_or("missing textDocument.uri")?;
                check_file(vault_path, uri, planned).map(|_| ())
            }
            None => Ok(()),
        },
    }
}

/// The path of the URI, if a write to it stays in the vault.
fn check_file(vault_path: &Path, uri: &str, planned: &PlannedPaths) -> Result<PathBuf, String> {
    let path = uri_to_path(uri)?;
    real_file_in_vault(vault_path, &planned.before(&path))?;
    Ok(path)
}

fn check_entry(vault_path: &Path, uri: &str, planned: &PlannedPaths) -> Result<PathBuf, String> {
    let path = uri_to_path(uri)?;
    real_entry_in_vault(vault_path, &planned.before(&path))?;
    Ok(path)
}

async fn apply_create_file(vault_path: &Path, op: &serde_json::Value) -> Result<Applied, String> {
    let uri = op
        .get("uri")
        .and_then(|u| u.as_str())
        .ok_or("missing uri in create")?;
    let path = real_file_in_vault(vault_path, &uri_to_path(uri)?)?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create dir failed: {}", e))?;
    }
    let on_existing = on_existing(op);
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true);
    match on_existing {
        OnExisting::Replace => options.create(true).truncate(true),
        OnExisting::Ignore | OnExisting::Refuse => options.create_new(true),
    };
    match options.open(&path).await {
        Ok(_) => Ok(Applied::Yes),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => match on_existing {
            OnExisting::Ignore => Ok(Applied::No),
            _ => Err(already_exists(&path)),
        },
        Err(e) => Err(format!("create file failed: {}", e)),
    }
}

async fn apply_delete_file(vault_path: &Path, op: &serde_json::Value) -> Result<(), String> {
    let uri = op
        .get("uri")
        .and_then(|u| u.as_str())
        .ok_or("missing uri in delete")?;
    let path = real_entry_in_vault(vault_path, &uri_to_path(uri)?)?;
    if path.exists() {
        tokio::fs::remove_file(&path)
            .await
            .map_err(|e| format!("delete file failed: {}", e))?;
    }
    Ok(())
}

async fn apply_rename_file(vault_path: &Path, op: &serde_json::Value) -> Result<Applied, String> {
    let old_uri = op
        .get("oldUri")
        .and_then(|u| u.as_str())
        .ok_or("missing oldUri in rename")?;
    let new_uri = op
        .get("newUri")
        .and_then(|u| u.as_str())
        .ok_or("missing newUri in rename")?;
    let old_path = real_entry_in_vault(vault_path, &uri_to_path(old_uri)?)?;
    let new_path = real_entry_in_vault(vault_path, &uri_to_path(new_uri)?)?;
    if new_path.symlink_metadata().is_ok() && !is_same_entry(&old_path, &new_path) {
        match on_existing(op) {
            OnExisting::Replace => {}
            OnExisting::Ignore => return Ok(Applied::No),
            OnExisting::Refuse => return Err(already_exists(&new_path)),
        }
    }
    if let Some(parent) = new_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create dir for rename failed: {}", e))?;
    }
    tokio::fs::rename(&old_path, &new_path)
        .await
        .map(|()| Applied::Yes)
        .map_err(|e| format!("rename file failed: {}", e))
}

async fn apply_text_document_edit(vault_path: &Path, op: &serde_json::Value) -> Result<(), String> {
    let uri = op
        .get("textDocument")
        .and_then(|td| td.get("uri"))
        .and_then(|u| u.as_str())
        .ok_or("missing textDocument.uri")?;
    let edits = op
        .get("edits")
        .and_then(|e| e.as_array())
        .ok_or("missing edits")?;
    apply_edits_to_file(vault_path, uri, edits).await
}

async fn apply_simple_text_edits(
    vault_path: &Path,
    uri: &str,
    edits: &serde_json::Value,
) -> Result<(), String> {
    let edit_array = edits.as_array().ok_or("edits not an array")?;
    apply_edits_to_file(vault_path, uri, edit_array).await
}

async fn apply_edits_to_file(
    vault_path: &Path,
    uri: &str,
    edits: &[serde_json::Value],
) -> Result<(), String> {
    let path = real_file_in_vault(vault_path, &uri_to_path(uri)?)?;
    let content = tokio::fs::read_to_string(&path).await.map_err(|e| {
        log::warn!(
            "apply_edits_to_file: read failed uri={} resolved_path={} error={}",
            uri,
            path.display(),
            e
        );
        format!("read file failed: {}", e)
    })?;

    let lines: Vec<&str> = content.lines().collect();

    let mut sorted_edits: Vec<(&serde_json::Value, usize, usize)> = edits
        .iter()
        .filter_map(|edit| {
            let range = edit.get("range")?;
            let start = range.get("start")?;
            let end = range.get("end")?;
            let start_line = start.get("line").and_then(|l| l.as_u64()).unwrap_or(0) as usize;
            let start_char = start.get("character").and_then(|c| c.as_u64()).unwrap_or(0) as usize;
            let end_line = end.get("line").and_then(|l| l.as_u64()).unwrap_or(0) as usize;
            let end_char = end.get("character").and_then(|c| c.as_u64()).unwrap_or(0) as usize;
            let start_offset = line_col_to_offset(&lines, start_line, start_char);
            let end_offset = line_col_to_offset(&lines, end_line, end_char);
            Some((edit, start_offset, end_offset))
        })
        .collect();

    sorted_edits.sort_by(|a, b| a.1.cmp(&b.1));

    let mut result = String::with_capacity(content.len());
    let mut cursor = 0;
    for (edit, start_offset, end_offset) in &sorted_edits {
        let new_text = edit.get("newText").and_then(|t| t.as_str()).unwrap_or("");
        result.push_str(&content[cursor..*start_offset]);
        result.push_str(new_text);
        cursor = *end_offset;
    }
    result.push_str(&content[cursor..]);

    tokio::fs::write(&path, result)
        .await
        .map_err(|e| format!("write file failed: {}", e))
}

fn line_col_to_offset(lines: &[&str], line: usize, col: usize) -> usize {
    let mut offset = 0;
    for (i, l) in lines.iter().enumerate() {
        if i == line {
            return offset + col.min(l.len());
        }
        offset += l.len() + 1;
    }
    offset
}

#[tauri::command]
#[specta::specta]
pub async fn iwe_config_status(
    app: AppHandle,
    vault_id: String,
) -> Result<IweConfigStatus, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let config_path = iwe_config_path(&vault_path);
    let config_url = url::Url::from_file_path(&config_path)
        .map(|u| u.to_string())
        .unwrap_or_default();

    let config_path_str = config_path.to_string_lossy().to_string();

    if !config_path.exists() {
        return Ok(IweConfigStatus {
            exists: false,
            config_url,
            config_path: config_path_str,
            action_count: 0,
            action_names: vec![],
            actions: vec![],
        });
    }

    let content = tokio::fs::read_to_string(&config_path)
        .await
        .map_err(|e| format!("Failed to read IWE config: {}", e))?;

    let mut action_names = Vec::new();
    let mut actions = Vec::new();

    let mut current_action_name: Option<String> = None;
    let mut current_type: Option<String> = None;
    let mut current_title: Option<String> = None;

    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("[actions.") {
            if let Some(prev_name) = current_action_name.take() {
                action_names.push(prev_name.clone());
                actions.push(IweActionInfo {
                    name: prev_name.clone(),
                    action_type: current_type.take().unwrap_or_else(|| "unknown".into()),
                    title: current_title.take().unwrap_or(prev_name),
                });
            }
            current_action_name = rest.strip_suffix(']').map(|s| s.to_string());
            current_type = None;
            current_title = None;
        } else if current_action_name.is_some() {
            if trimmed.starts_with('[') {
                if let Some(prev_name) = current_action_name.take() {
                    action_names.push(prev_name.clone());
                    actions.push(IweActionInfo {
                        name: prev_name.clone(),
                        action_type: current_type.take().unwrap_or_else(|| "unknown".into()),
                        title: current_title.take().unwrap_or(prev_name),
                    });
                }
            } else if let Some(val) = trimmed.strip_prefix("type = ") {
                current_type = Some(val.trim_matches('"').to_string());
            } else if let Some(val) = trimmed.strip_prefix("title = ") {
                current_title = Some(val.trim_matches('"').to_string());
            }
        }
    }
    if let Some(prev_name) = current_action_name.take() {
        action_names.push(prev_name.clone());
        actions.push(IweActionInfo {
            name: prev_name.clone(),
            action_type: current_type.take().unwrap_or_else(|| "unknown".into()),
            title: current_title.take().unwrap_or(prev_name),
        });
    }

    Ok(IweConfigStatus {
        exists: true,
        config_url,
        config_path: config_path_str,
        action_count: action_names.len(),
        action_names,
        actions,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn iwe_config_reset(app: AppHandle, vault_id: String) -> Result<(), String> {
    let vault_mode = storage::vault_mode_for_id(&app, &vault_id)?;
    if vault_mode == storage::VaultMode::Browse {
        return Err("IWE config reset is only available in vault mode".to_string());
    }

    let vault_path = storage::vault_path(&app, &vault_id)?;
    IweProvider.reset_config(&app, &vault_path).await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_config_status(
    app: AppHandle,
    vault_id: String,
    provider: MarkdownLspProvider,
) -> Result<LspProviderConfigStatus, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let lsp_provider = provider_for(provider);

    match lsp_provider.config_path(&vault_path) {
        Some(path) => {
            let exists = path.exists();
            Ok(LspProviderConfigStatus {
                has_config: true,
                exists,
                config_path: path.to_string_lossy().to_string(),
            })
        }
        None => Ok(LspProviderConfigStatus {
            has_config: false,
            exists: false,
            config_path: String::new(),
        }),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_lsp_config_reset(
    app: AppHandle,
    vault_id: String,
    provider: MarkdownLspProvider,
) -> Result<(), String> {
    let vault_mode = storage::vault_mode_for_id(&app, &vault_id)?;
    if vault_mode == storage::VaultMode::Browse {
        return Err("Config reset is only available in vault mode".to_string());
    }

    let vault_path = storage::vault_path(&app, &vault_id)?;
    let lsp_provider = provider_for(provider);
    lsp_provider.reset_config(&app, &vault_path).await
}

pub(crate) struct ManagedTransform {
    command_name: &'static str,
    action_name: &'static str,
    title_suffix: &'static str,
    pub(crate) prompt: &'static str,
}

const MANAGED_TRANSFORMS: &[ManagedTransform] = &[
    ManagedTransform {
        command_name: "ai_rewrite",
        action_name: "rewrite",
        title_suffix: "Rewrite",
        prompt: "Rewrite the following text to improve clarity and readability. Keep the language personable, not overly formal. Simplify language, organize sentences logically, remove ambiguity. Preserve any markdown links. Do not include list item '-' or header '#' prefixes. Output only the rewritten text:",
    },
    ManagedTransform {
        command_name: "ai_summarize",
        action_name: "summarize",
        title_suffix: "Summarize",
        prompt: "Summarize the following text concisely. Output only the summary:",
    },
    ManagedTransform {
        command_name: "ai_expand",
        action_name: "expand",
        title_suffix: "Expand",
        prompt: "Expand the following text into a couple of detailed paragraphs. Preserve any markdown links. Do not include list item '-' or header '#' prefixes. Output only the expanded text:",
    },
    ManagedTransform {
        command_name: "ai_keywords",
        action_name: "keywords",
        title_suffix: "Keywords",
        prompt: "Mark the most important keywords with bold using ** markdown syntax. Keep the text otherwise completely unchanged. Output only the text with bold keywords:",
    },
    ManagedTransform {
        command_name: "ai_emojify",
        action_name: "emojify",
        title_suffix: "Emojify",
        prompt: "Add a relevant emoji before each list item, header, or paragraph. Keep the text otherwise completely unchanged. Output only the text with emojis:",
    },
];

/// The first version named the commands `claude_*`.
pub(crate) fn managed_transform(command: &str) -> Option<&'static ManagedTransform> {
    MANAGED_TRANSFORMS.iter().find(|t| {
        command == t.command_name || command.strip_prefix("claude_") == Some(t.action_name)
    })
}

fn is_managed_command(name: &str) -> bool {
    managed_transform(name).is_some()
}

fn is_managed_action(name: &str) -> bool {
    MANAGED_TRANSFORMS.iter().any(|t| t.action_name == name)
}

fn section_name<'a>(line: &'a str, table: &str) -> Option<&'a str> {
    line.trim()
        .strip_prefix('[')?
        .strip_prefix(table)?
        .strip_prefix('.')?
        .strip_suffix(']')
}

/// The managed action names that the user gave to an action with their own command.
fn user_owned_actions(content: &str) -> Vec<&str> {
    let mut owned = Vec::new();
    let mut action = None;
    for line in content.lines() {
        if line.trim().starts_with('[') {
            action = section_name(line, "actions").filter(|name| is_managed_action(name));
        } else if let (Some(name), Some((key, value))) = (action, line.split_once('=')) {
            if key.trim() == "command" && !is_managed_command(value.trim().trim_matches('"')) {
                owned.push(name);
            }
        }
    }
    owned
}

fn provider_uses_prompt_in_args(args: &[String]) -> bool {
    args.iter().any(|a| a.contains("{prompt}"))
}

fn provider_uses_output_file(args: &[String]) -> bool {
    args.iter().any(|a| a.contains("{output_file}"))
}

fn build_command_toml(
    transform: &ManagedTransform,
    command: &str,
    args: &[String],
    model: &str,
    prompt_in_args: bool,
) -> String {
    let full_prompt = format!("{}\\n\\n{{{{context}}}}", transform.prompt);

    let final_args: Vec<String> = if prompt_in_args {
        args.iter()
            .map(|a| {
                let mut s = a.replace("{prompt}", &full_prompt);
                s = s.replace("{model}", model);
                s
            })
            .collect()
    } else {
        args.iter().map(|a| a.replace("{model}", model)).collect()
    };

    let args_str = final_args
        .iter()
        .map(|a| format!("\"{}\"", a.replace('\\', "\\\\").replace('"', "\\\"")))
        .collect::<Vec<_>>()
        .join(", ");

    format!(
        "[commands.{}]\nrun = \"{}\"\nargs = [{}]\nshell = false\ntimeout_seconds = 120\n",
        transform.command_name, command, args_str
    )
}

fn build_action_toml(
    transform: &ManagedTransform,
    provider_name: &str,
    prompt_in_args: bool,
) -> String {
    let input_template = if prompt_in_args {
        "{{context}}".to_string()
    } else {
        format!("{}\\n\\n{{{{context}}}}", transform.prompt)
    };

    format!(
        "[actions.{}]\ntype = \"transform\"\ntitle = \"{} ({})\"\ncommand = \"{}\"\ninput_template = \"{}\"\n",
        transform.action_name,
        transform.title_suffix,
        provider_name,
        transform.command_name,
        input_template,
    )
}

fn is_managed_command_section(line: &str) -> bool {
    section_name(line, "commands").is_some_and(is_managed_command)
}

fn is_managed_action_section(line: &str, owned_actions: &[&str]) -> bool {
    section_name(line, "actions")
        .is_some_and(|name| is_managed_action(name) && !owned_actions.contains(&name))
}

/// Puts the new sections where the first managed section is, or at the end.
fn replace_managed_sections(content: &str, commands: &[String], actions: &[String]) -> String {
    let owned_actions = user_owned_actions(content);
    let mut result: Vec<String> = Vec::new();
    let mut skip_section = false;
    let mut commands = Some(commands);
    let mut actions = Some(actions);

    for line in content.lines() {
        if line.trim().starts_with('[') {
            let managed_command = is_managed_command_section(line);
            let managed_action = is_managed_action_section(line, &owned_actions);
            skip_section = managed_command || managed_action;
            if managed_command {
                result.extend_from_slice(commands.take().unwrap_or_default());
            }
            if managed_action {
                result.extend_from_slice(actions.take().unwrap_or_default());
            }
        }
        if !skip_section {
            result.push(line.to_string());
        }
    }

    for section in [commands, actions].into_iter().flatten().flatten() {
        if result.last().is_some_and(|line| !line.is_empty() && !line.ends_with('\n')) {
            result.push(String::new());
        }
        result.push(section.clone());
    }

    let mut output = result.join("\n");
    if !output.ends_with('\n') {
        output.push('\n');
    }
    output
}

fn has_managed_section(content: &str) -> bool {
    let owned_actions = user_owned_actions(content);
    content.lines().any(|line| {
        is_managed_command_section(line) || is_managed_action_section(line, &owned_actions)
    })
}

fn cli_invocation(provider_config: &AiProviderConfig) -> Option<(&str, Vec<String>)> {
    match &provider_config.transport {
        AiTransport::Cli { command, args, .. } => {
            let model = provider_config.model.as_deref().unwrap_or("");
            let args = with_model_flag(&provider_config.id, command, args, model);
            Some((command, restrict_text_run_args(command, &args)))
        }
        AiTransport::Api { .. } => None,
    }
}

pub(crate) fn carbide_command_sections(provider_config: &AiProviderConfig) -> Vec<String> {
    let Some((command, args)) = cli_invocation(provider_config) else {
        return Vec::new();
    };
    let model = provider_config.model.as_deref().unwrap_or("");
    let prompt_in_args = provider_uses_prompt_in_args(&args);
    MANAGED_TRANSFORMS
        .iter()
        .map(|t| build_command_toml(t, command, &args, model, prompt_in_args))
        .collect()
}

/// An API provider cannot run a transform, so its config has none.
pub(crate) fn iwe_config_for_provider(
    content: &str,
    provider_config: &AiProviderConfig,
) -> Result<String, String> {
    let Some((_, args)) = cli_invocation(provider_config) else {
        return Ok(if has_managed_section(content) {
            replace_managed_sections(content, &[], &[])
        } else {
            content.to_string()
        });
    };

    if provider_uses_output_file(&args) {
        return Err(format!(
            "{} uses output files which are incompatible with IWE transforms",
            provider_config.name
        ));
    }

    let owned_actions = user_owned_actions(content);
    let prompt_in_args = provider_uses_prompt_in_args(&args);
    let actions: Vec<String> = MANAGED_TRANSFORMS
        .iter()
        .filter(|t| !owned_actions.contains(&t.action_name))
        .map(|t| build_action_toml(t, &provider_config.name, prompt_in_args))
        .collect();
    Ok(replace_managed_sections(
        content,
        &carbide_command_sections(provider_config),
        &actions,
    ))
}

fn iwe_config_approvals(app: &AppHandle) -> Result<IweConfigApprovals, String> {
    let path = storage::store_path(app)?.with_file_name("iwe_config_approvals.json");
    Ok(IweConfigApprovals::new(path))
}

#[tauri::command]
#[specta::specta]
pub async fn iwe_config_review(
    app: AppHandle,
    vault_id: String,
) -> Result<IweConfigReview, String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    iwe_config_approval::review_iwe_config(&iwe_config_path(&vault_path))
}

/// The hash is the one of the content that the user saw. A start compares it with the
/// content on the disk.
#[tauri::command]
#[specta::specta]
pub async fn iwe_config_approve(
    app: AppHandle,
    vault_id: String,
    content_hash: String,
) -> Result<(), String> {
    iwe_config_approvals(&app)?.approve(&vault_id, &content_hash)
}

#[tauri::command]
#[specta::specta]
pub async fn iwe_config_rewrite_provider(
    app: AppHandle,
    vault_id: String,
    provider_config: AiProviderConfig,
) -> Result<(), String> {
    let vault_path = storage::vault_path(&app, &vault_id)?;
    let prepared = iwe_config_approval::prepare_iwe_config(
        &iwe_config_approvals(&app)?,
        &vault_id,
        &locate_iwe_config(&vault_path)?,
        Some(&provider_config),
    );
    match prepared {
        // The next start asks the user.
        Err(error) if error == IWE_CONFIG_NOT_APPROVED => Ok(()),
        result => result,
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;

    #[tokio::test]
    async fn notify_fails_fast_while_start_is_pending() {
        let state = MarkdownLspState::default();
        let (cancel_tx, _cancel_rx) = tokio::sync::oneshot::channel();
        state
            .pending_starts
            .lock()
            .await
            .insert("vault".to_string(), (1, cancel_tx));

        let result = tokio::time::timeout(
            std::time::Duration::from_millis(100),
            state.notify("vault", "textDocument/didChange", serde_json::json!({})),
        )
        .await
        .expect("notify must not wait for an in-flight start");

        assert_eq!(result.unwrap_err(), "markdown_lsp:not_started:vault");
    }
}
