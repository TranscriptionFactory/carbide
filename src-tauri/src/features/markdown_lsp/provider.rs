use crate::features::ai::text_run_lockdown::text_run_env;
use crate::features::toolchain;
use crate::shared::lsp_client::provider::LspProvider;
use crate::shared::lsp_client::types::LspClientConfig;
use crate::shared::vault_path;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;
use tauri::{AppHandle, Manager};

use super::iwe_config_approval::{
    check_iwe_config, iwe_config_path, locate_iwe_config, prepare_iwe_config, IweConfigApprovals,
    IWE_CONFIG_NOT_APPROVED,
};
use super::types::MarkdownLspProvider;
use super::vault_write::write_vault_file;
use crate::features::ai::service::AiProviderConfig;

pub struct IweStartup<'a> {
    pub approvals: IweConfigApprovals,
    pub vault_id: &'a str,
    pub provider_config: Option<&'a AiProviderConfig>,
}

#[derive(Debug, PartialEq)]
pub enum PreflightError {
    /// The user must see the cause, so no other server starts in the place of `iwes`.
    Refused(String),
    Failed(String),
}

impl From<String> for PreflightError {
    fn from(error: String) -> Self {
        if error == IWE_CONFIG_NOT_APPROVED {
            Self::Refused(error)
        } else {
            Self::Failed(error)
        }
    }
}

impl IweStartup<'_> {
    /// `preflight_iwe_startup` starts `iwes`, so the config is checked before it.
    pub(crate) async fn preflight(
        &self,
        default_config: impl FnOnce() -> Result<String, String>,
        vault_path: &Path,
        binary_path: &Path,
    ) -> Result<(), PreflightError> {
        locate_iwe_config(vault_path).map_err(PreflightError::Refused)?;
        ensure_vault_config(vault_path, &iwe_config_path(vault_path), default_config)?;
        let config_path = locate_iwe_config(vault_path).map_err(PreflightError::Refused)?;
        prepare_iwe_config(
            &self.approvals,
            self.vault_id,
            &config_path,
            self.provider_config,
        )?;
        check_iwe_config(&self.approvals, self.vault_id, &config_path)?;
        Ok(preflight_iwe_startup(vault_path, binary_path).await?)
    }
}

pub struct MarkdownLspStartupResolution {
    pub effective_provider: MarkdownLspProvider,
    pub binary_path: PathBuf,
    pub lsp_provider: Box<dyn LspProvider>,
}

fn validate_iwe_working_dir(vault_path: &Path) -> Result<(), String> {
    let metadata =
        std::fs::metadata(vault_path).map_err(|e| format!("IWE vault cwd unusable: {}", e))?;
    if !metadata.is_dir() {
        return Err(format!(
            "IWE vault cwd unusable: {} is not a directory",
            vault_path.display()
        ));
    }
    if vault_path.to_str().is_none() {
        return Err("IWE vault cwd unusable: invalid vault path encoding".to_string());
    }
    Ok(())
}

async fn preflight_iwe_startup(vault_path: &Path, binary_path: &Path) -> Result<(), String> {
    let started_at = Instant::now();
    validate_iwe_working_dir(vault_path)?;
    let mut child = tokio::process::Command::new(binary_path)
        .current_dir(vault_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("IWE process startup failed: {}", e))?;
    let _ = child.start_kill();
    let _ = child.wait().await;
    log::info!(
        "markdown_lsp_startup phase=preflight_iwe_startup duration_ms={}",
        started_at.elapsed().as_millis()
    );
    Ok(())
}

/// A config that exists is not changed here.
pub(crate) fn ensure_vault_config(
    vault_path: &Path,
    config_path: &Path,
    default_config: impl FnOnce() -> Result<String, String>,
) -> Result<(), String> {
    if config_path.exists() {
        return Ok(());
    }
    write_vault_file(vault_path, config_path, &default_config()?)?;
    log::info!("Wrote the default config {}", config_path.display());
    Ok(())
}

fn reset_vault_config(
    app: &AppHandle,
    name: &str,
    vault_path: &Path,
    config_path: &Path,
) -> Result<(), String> {
    write_vault_file(vault_path, config_path, &default_config(app, name)?)?;
    log::info!("Reset the config {}", config_path.display());
    Ok(())
}

fn default_config(app: &AppHandle, name: &str) -> Result<String, String> {
    let path = app
        .path()
        .resolve(
            format!("resources/{name}-default-config.toml"),
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|e| format!("Failed to resolve the default config of {name}: {e}"))?;
    std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read the default config {}: {}", path.display(), e))
}

pub struct IweProvider;

#[async_trait::async_trait]
impl LspProvider for IweProvider {
    fn id(&self) -> &str {
        "iwes"
    }

    fn label(&self) -> &str {
        "IWE"
    }

    async fn resolve_binary(
        &self,
        app: &AppHandle,
        custom_path: Option<&str>,
    ) -> Result<PathBuf, String> {
        toolchain::resolver::resolve(
            app,
            "iwes",
            custom_path,
            toolchain::resolver::Fallback::Download,
        )
        .await
    }

    fn build_config(
        &self,
        binary_path: &Path,
        root_uri: &str,
        working_dir: &str,
    ) -> LspClientConfig {
        LspClientConfig {
            binary_path: binary_path.to_string_lossy().into_owned(),
            args: vec![],
            root_uri: root_uri.to_string(),
            capabilities: serde_json::json!({
                "textDocument": {
                    "codeAction": {
                        "codeActionLiteralSupport": {
                            "codeActionKind": {
                                "valueSet": [
                                    "quickfix", "refactor", "refactor.extract",
                                    "refactor.inline", "refactor.rewrite",
                                    "source", "source.organizeImports"
                                ]
                            }
                        },
                        "resolveSupport": {
                            "properties": ["edit"]
                        }
                    },
                    "completion": {
                        "completionItem": {
                            "snippetSupport": false,
                            "resolveSupport": { "properties": ["documentation", "detail"] }
                        }
                    },
                    "hover": { "contentFormat": ["markdown", "plaintext"] },
                    "formatting": { "dynamicRegistration": false },
                    "synchronization": {
                        "didSave": true,
                        "willSave": false
                    },
                    "rename": { "prepareSupport": true },
                    "documentSymbol": {
                        "hierarchicalDocumentSymbolSupport": true
                    },
                    "inlayHint": { "dynamicRegistration": false },
                    "foldingRange": { "dynamicRegistration": false }
                },
                "workspace": {
                    "workspaceEdit": {
                        "documentChanges": true,
                        "resourceOperations": ["create", "rename", "delete"]
                    },
                    "symbol": { "dynamicRegistration": false },
                    "workspaceFolders": false
                }
            }),
            working_dir: Some(working_dir.to_string()),
            path_env: None,
            env: text_run_env(),
            request_timeout_ms: 30_000,
            init_timeout_ms: 30_000,
        }
    }

    fn completion_trigger_characters(&self) -> Vec<String> {
        vec!["+".to_string(), "[".to_string(), "(".to_string()]
    }

    fn supports_workspace_edit(&self) -> bool {
        true
    }

    fn config_path(&self, vault_path: &Path) -> Option<PathBuf> {
        Some(iwe_config_path(vault_path))
    }

    async fn reset_config(&self, app: &AppHandle, vault_path: &Path) -> Result<(), String> {
        reset_vault_config(app, "iwe", vault_path, &iwe_config_path(vault_path))
    }
}

pub struct MarkdownOxideProvider;

#[async_trait::async_trait]
impl LspProvider for MarkdownOxideProvider {
    fn id(&self) -> &str {
        "markdown-oxide"
    }

    fn label(&self) -> &str {
        "Markdown Oxide"
    }

    async fn resolve_binary(
        &self,
        app: &AppHandle,
        custom_path: Option<&str>,
    ) -> Result<PathBuf, String> {
        toolchain::resolver::resolve(
            app,
            "markdown-oxide",
            custom_path,
            toolchain::resolver::Fallback::Download,
        )
        .await
    }

    fn build_config(
        &self,
        binary_path: &Path,
        root_uri: &str,
        working_dir: &str,
    ) -> LspClientConfig {
        LspClientConfig {
            binary_path: binary_path.to_string_lossy().into_owned(),
            args: vec![],
            root_uri: root_uri.to_string(),
            capabilities: serde_json::json!({
                "textDocument": {
                    "completion": {
                        "completionItem": {
                            "snippetSupport": false,
                            "resolveSupport": { "properties": ["documentation", "detail"] }
                        }
                    },
                    "hover": { "contentFormat": ["markdown", "plaintext"] },
                    "synchronization": {
                        "didSave": true,
                        "willSave": false
                    },
                    "rename": { "prepareSupport": true },
                    "references": {},
                    "definition": {},
                    "codeAction": {
                        "codeActionLiteralSupport": {
                            "codeActionKind": {
                                "valueSet": ["quickfix", "refactor", "source"]
                            }
                        }
                    },
                    "documentSymbol": {
                        "hierarchicalDocumentSymbolSupport": true
                    }
                },
                "workspace": {
                    "symbol": { "dynamicRegistration": false },
                    "workspaceFolders": false
                }
            }),
            working_dir: Some(working_dir.to_string()),
            path_env: None,
            env: vec![],
            request_timeout_ms: 30_000,
            init_timeout_ms: 30_000,
        }
    }

    async fn on_pre_start(
        &self,
        app: &AppHandle,
        vault_path: &Path,
    ) -> Result<(), String> {
        ensure_vault_config(vault_path, &vault_path.join(".moxide.toml"), || {
            Ok(default_config(app, "markdown-oxide")
                .unwrap_or_else(|_| "# Generated by Carbide\n".to_string()))
        })
    }

    fn completion_trigger_characters(&self) -> Vec<String> {
        vec![
            "[".to_string(),
            "(".to_string(),
            "#".to_string(),
            "^".to_string(),
        ]
    }

    fn config_path(&self, vault_path: &Path) -> Option<PathBuf> {
        Some(vault_path.join(".moxide.toml"))
    }

    async fn reset_config(&self, app: &AppHandle, vault_path: &Path) -> Result<(), String> {
        reset_vault_config(app, "markdown-oxide", vault_path, &vault_path.join(".moxide.toml"))
    }
}

pub struct MarksmanProvider;

#[async_trait::async_trait]
impl LspProvider for MarksmanProvider {
    fn id(&self) -> &str {
        "marksman"
    }

    fn label(&self) -> &str {
        "Marksman"
    }

    async fn resolve_binary(
        &self,
        app: &AppHandle,
        custom_path: Option<&str>,
    ) -> Result<PathBuf, String> {
        toolchain::resolver::resolve(
            app,
            "marksman",
            custom_path,
            toolchain::resolver::Fallback::Download,
        )
        .await
    }

    fn build_config(
        &self,
        binary_path: &Path,
        root_uri: &str,
        working_dir: &str,
    ) -> LspClientConfig {
        LspClientConfig {
            binary_path: binary_path.to_string_lossy().into_owned(),
            args: vec![],
            root_uri: root_uri.to_string(),
            capabilities: serde_json::json!({
                "textDocument": {
                    "completion": {
                        "completionItem": {
                            "snippetSupport": false,
                            "resolveSupport": { "properties": ["documentation", "detail"] }
                        }
                    },
                    "hover": { "contentFormat": ["markdown", "plaintext"] },
                    "synchronization": {
                        "didSave": true,
                        "willSave": false
                    },
                    "rename": { "prepareSupport": true },
                    "documentSymbol": {
                        "hierarchicalDocumentSymbolSupport": true
                    }
                },
                "workspace": {
                    "symbol": { "dynamicRegistration": false },
                    "workspaceFolders": false
                }
            }),
            working_dir: Some(working_dir.to_string()),
            path_env: None,
            env: vec![],
            request_timeout_ms: 30_000,
            init_timeout_ms: 30_000,
        }
    }

    fn completion_trigger_characters(&self) -> Vec<String> {
        vec!["[".to_string(), "(".to_string(), "#".to_string()]
    }

    fn config_path(&self, vault_path: &Path) -> Option<PathBuf> {
        Some(vault_path.join(".marksman.toml"))
    }

    async fn reset_config(&self, app: &AppHandle, vault_path: &Path) -> Result<(), String> {
        reset_vault_config(app, "marksman", vault_path, &vault_path.join(".marksman.toml"))
    }
}

pub fn provider_for(id: MarkdownLspProvider) -> Box<dyn LspProvider> {
    match id {
        MarkdownLspProvider::Iwes => Box::new(IweProvider),
        MarkdownLspProvider::MarkdownOxide => Box::new(MarkdownOxideProvider),
        MarkdownLspProvider::Marksman => Box::new(MarksmanProvider),
    }
}

struct FallbackEntry {
    provider_id: MarkdownLspProvider,
    lsp_provider: Box<dyn LspProvider>,
}

pub async fn resolve_markdown_lsp_startup(
    app: &AppHandle,
    preferred: &str,
    custom_ref: Option<&str>,
    vault_path: &Path,
    iwe: &IweStartup<'_>,
) -> Result<MarkdownLspStartupResolution, String> {
    let chain: Vec<FallbackEntry> = match preferred {
        "iwes" => vec![
            FallbackEntry {
                provider_id: MarkdownLspProvider::Iwes,
                lsp_provider: Box::new(IweProvider),
            },
            FallbackEntry {
                provider_id: MarkdownLspProvider::MarkdownOxide,
                lsp_provider: Box::new(MarkdownOxideProvider),
            },
            FallbackEntry {
                provider_id: MarkdownLspProvider::Marksman,
                lsp_provider: Box::new(MarksmanProvider),
            },
        ],
        "markdown_oxide" => vec![
            FallbackEntry {
                provider_id: MarkdownLspProvider::MarkdownOxide,
                lsp_provider: Box::new(MarkdownOxideProvider),
            },
            FallbackEntry {
                provider_id: MarkdownLspProvider::Marksman,
                lsp_provider: Box::new(MarksmanProvider),
            },
        ],
        "marksman" => vec![FallbackEntry {
            provider_id: MarkdownLspProvider::Marksman,
            lsp_provider: Box::new(MarksmanProvider),
        }],
        other => return Err(format!("Unknown markdown LSP provider: {}", other)),
    };

    let vault_risk = vault_path::analyze(vault_path);
    let mut last_error = String::new();

    for (i, entry) in chain.iter().enumerate() {
        let is_first = i == 0;
        let custom = if is_first { custom_ref } else { None };

        match entry.lsp_provider.resolve_binary(app, custom).await {
            Ok(binary_path) => {
                if matches!(entry.provider_id, MarkdownLspProvider::Iwes) {
                    match iwe.preflight(|| default_config(app, "iwe"), vault_path, &binary_path).await {
                        Ok(()) => {}
                        Err(PreflightError::Refused(error)) => return Err(error),
                        Err(PreflightError::Failed(error)) => {
                            log_fallback(
                                preferred,
                                entry.provider_id.as_str(),
                                "preflight_failed",
                                &error,
                                &vault_risk,
                            );
                            last_error = error;
                            continue;
                        }
                    }
                }

                log::info!(
                    "Markdown LSP requested_provider={} effective_provider={}",
                    preferred,
                    entry.provider_id.as_str()
                );
                return Ok(MarkdownLspStartupResolution {
                    effective_provider: entry.provider_id,
                    binary_path,
                    lsp_provider: provider_for(entry.provider_id),
                });
            }
            Err(error) => {
                log_fallback(
                    preferred,
                    entry.provider_id.as_str(),
                    "binary_resolution_failed",
                    &error,
                    &vault_risk,
                );
                last_error = error;
            }
        }
    }

    Err(format!(
        "All markdown LSP providers failed. Last error: {}",
        last_error
    ))
}

fn log_fallback(
    requested: &str,
    attempted: &str,
    reason: &str,
    error: &str,
    vault_risk: &vault_path::VaultPathRisk,
) {
    if vault_risk.is_cloud_backed {
        log::warn!(
            "Markdown LSP requested_provider={} attempted_provider={} reason={} cloud_provider={} note=\"Cloud sync may cause indexing timeouts; consider a local vault copy\" error={}",
            requested,
            attempted,
            reason,
            vault_risk.cloud_provider.unwrap_or("unknown"),
            error
        );
    } else {
        log::warn!(
            "Markdown LSP requested_provider={} attempted_provider={} reason={} error={}",
            requested,
            attempted,
            reason,
            error
        );
    }
}
