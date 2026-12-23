use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri::Manager;

use crate::features::mcp::auth;
use crate::features::mcp::http::{HttpServerState, DEFAULT_PORT};
use crate::shared::io_utils::atomic_write_with_mode;
use crate::shared::storage;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub claude_desktop_configured: bool,
    pub claude_code_configured: bool,
    pub http_port: u16,
    pub token_exists: bool,
    pub cli_installed: bool,
    pub cli_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupResult {
    pub success: bool,
    pub path: String,
    pub message: String,
}

/// Claude Code expands this variable when it reads `.mcp.json`, so the vault never
/// holds the token itself.
const CLAUDE_CODE_AUTHORIZATION: &str = "Bearer ${CARBIDE_MCP_TOKEN}";

#[cfg(not(target_os = "windows"))]
const CLAUDE_CODE_TOKEN_HINT: &str = r#"Before you start Claude Code, set the token in the same shell: export CARBIDE_MCP_TOKEN="$(cat ~/.carbide/mcp-token)". To connect without this step, install the Carbide CLI and configure again."#;
#[cfg(target_os = "windows")]
const CLAUDE_CODE_TOKEN_HINT: &str = r#"Before you start Claude Code, set the token in the same PowerShell window: $env:CARBIDE_MCP_TOKEN = Get-Content "$HOME\.carbide\mcp-token". To connect without this step, install the Carbide CLI and configure again."#;

fn mcp_server_url() -> String {
    format!("http://localhost:{}/mcp", DEFAULT_PORT)
}

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(target_os = "windows")]
fn local_app_data_dir_in(home: &Path) -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("AppData/Local"))
}

fn carbide_cli_path() -> PathBuf {
    carbide_cli_path_in(&home_dir())
}

/// The home-derived paths are taken as arguments rather than read from the
/// environment so tests can redirect them without mutating the process-global
/// `HOME` that every other test in this binary shares.
fn carbide_cli_path_in(home: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        local_app_data_dir_in(home).join("Programs/Carbide/bin/carbide.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        home.join(".local/bin/carbide")
    }
}

fn claude_desktop_config_path_in(home: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        home.join("Library/Application Support/Claude/claude_desktop_config.json")
    }
    #[cfg(target_os = "linux")]
    {
        home.join(".config/Claude/claude_desktop_config.json")
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home.join("AppData/Roaming"))
            .join("Claude/claude_desktop_config.json")
    }
}

fn build_mcp_server_entry(token: &str) -> serde_json::Value {
    build_mcp_server_entry_http(&format!("Bearer {token}"))
}

fn build_mcp_server_entry_http(authorization: &str) -> serde_json::Value {
    serde_json::json!({
        "type": "http",
        "url": mcp_server_url(),
        "headers": {
            "Authorization": authorization
        }
    })
}

fn build_mcp_server_entry_stdio_in(home: &Path) -> serde_json::Value {
    serde_json::json!({
        "command": carbide_cli_path_in(home),
        "args": ["mcp"]
    })
}

fn cli_installed() -> bool {
    cli_installed_in(&home_dir())
}

fn cli_installed_in(home: &Path) -> bool {
    carbide_cli_path_in(home).exists()
}

/// The file that a write to `path` changes. A link stays a link, also when its target
/// does not exist yet.
fn config_target(path: &Path) -> Result<PathBuf, String> {
    if let Ok(target) = std::fs::canonicalize(path) {
        return Ok(target);
    }
    if !path.is_symlink() {
        return Ok(path.to_path_buf());
    }
    missing_link_target(path).ok_or_else(|| dead_link_error(path))
}

/// `None` if the folder of the target does not exist, or if the links make a loop.
fn missing_link_target(link: &Path) -> Option<PathBuf> {
    const MAX_LINKS: usize = 40;
    let mut target = link.to_path_buf();
    for _ in 0..MAX_LINKS {
        let Ok(next) = std::fs::read_link(&target) else {
            let folder = std::fs::canonicalize(target.parent()?).ok()?;
            return Some(folder.join(target.file_name()?));
        };
        target = target.parent()?.join(next);
    }
    None
}

/// A vault can bring a link, so Carbide creates no file at the target of its link.
fn refuse_dead_vault_link(path: &Path) -> Result<(), String> {
    if path.is_symlink() && !path.exists() {
        return Err(dead_link_error(path));
    }
    Ok(())
}

fn dead_link_error(path: &Path) -> String {
    format!("{} is a link with no target. Repair or remove the link.", path.display())
}

/// The rename of an atomic write replaces a link, so the write goes to the file
/// behind the link.
fn write_config(path: &Path, content: &str, mode: Option<u32>) -> Result<(), String> {
    let target = config_target(path)?;
    atomic_write_with_mode(&target, content.as_bytes(), mode)
        .map_err(|e| format!("Failed to write {}: {}", path.display(), e))
}

#[cfg(unix)]
fn current_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    let metadata = std::fs::metadata(path).ok()?;
    Some(metadata.permissions().mode() & 0o777)
}

#[cfg(not(unix))]
fn current_mode(_path: &Path) -> Option<u32> {
    None
}

pub fn write_claude_desktop_config(token: &str) -> Result<SetupResult, String> {
    write_claude_desktop_config_in(&home_dir(), token)
}

fn write_claude_desktop_config_in(home: &Path, token: &str) -> Result<SetupResult, String> {
    let path = claude_desktop_config_path_in(home);

    let mut config: serde_json::Value = if path.exists() {
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read existing config: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse existing config: {}", e))?
    } else {
        serde_json::json!({})
    };

    let servers = config
        .as_object_mut()
        .ok_or("Config is not a JSON object")?
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));

    // Use stdio transport if CLI is installed, otherwise fall back to HTTP
    let entry = if cli_installed_in(home) {
        build_mcp_server_entry_stdio_in(home)
    } else {
        build_mcp_server_entry(token)
    };

    servers
        .as_object_mut()
        .ok_or("mcpServers is not a JSON object")?
        .insert("carbide".to_string(), entry);

    let output = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize config: {}", e))?;

    write_config(&path, &output, Some(auth::OWNER_ONLY))?;

    let transport = if cli_installed_in(home) { "stdio" } else { "http" };
    Ok(SetupResult {
        success: true,
        path: path.to_string_lossy().to_string(),
        message: format!(
            "Claude Desktop configured with Carbide MCP server ({transport} transport)"
        ),
    })
}

pub fn write_claude_code_config(vault_path: &str) -> Result<SetupResult, String> {
    write_claude_code_config_in(&home_dir(), vault_path)
}

fn write_claude_code_config_in(home: &Path, vault_path: &str) -> Result<SetupResult, String> {
    let vault_dir = PathBuf::from(vault_path);
    let mcp_json_path = vault_dir.join(".mcp.json");
    refuse_dead_vault_link(&mcp_json_path)?;

    let mut config: serde_json::Value = if mcp_json_path.exists() {
        let content = std::fs::read_to_string(&mcp_json_path)
            .map_err(|e| format!("Failed to read existing .mcp.json: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse existing .mcp.json: {}", e))?
    } else {
        serde_json::json!({})
    };

    // Use stdio transport if CLI is installed, otherwise fall back to HTTP
    let uses_stdio = cli_installed_in(home);
    let entry = if uses_stdio {
        build_mcp_server_entry_stdio_in(home)
    } else {
        build_mcp_server_entry_http(CLAUDE_CODE_AUTHORIZATION)
    };

    let servers = config
        .as_object_mut()
        .ok_or(".mcp.json is not a JSON object")?
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));

    servers
        .as_object_mut()
        .ok_or("mcpServers is not a JSON object")?
        .insert("carbide".to_string(), entry);

    let output = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize .mcp.json: {}", e))?;

    write_config(&mcp_json_path, &output, current_mode(&mcp_json_path))?;

    let message = if uses_stdio {
        "Claude Code configured with Carbide MCP server (stdio transport)".to_string()
    } else {
        format!(
            "Claude Code configured with Carbide MCP server (http transport). \
             {CLAUDE_CODE_TOKEN_HINT}"
        )
    };
    Ok(SetupResult {
        success: true,
        path: mcp_json_path.to_string_lossy().to_string(),
        message,
    })
}

pub fn write_agent_mcp_config(port: u16, token: &str) -> Result<PathBuf, String> {
    write_agent_mcp_config_in(&auth::dirs_config_path(), port, token)
}

fn write_agent_mcp_config_in(
    config_dir: &Path,
    port: u16,
    token: &str,
) -> Result<PathBuf, String> {
    let path = config_dir.join("agent-mcp-config.json");
    let config = serde_json::json!({
        "mcpServers": {
            "carbide": {
                "type": "http",
                "url": format!("http://127.0.0.1:{port}/mcp"),
                "headers": {
                    "Authorization": format!("Bearer {token}")
                }
            }
        }
    });
    let output = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize agent MCP config: {}", e))?;
    write_config(&path, &output, Some(auth::OWNER_ONLY))?;
    Ok(path)
}

pub fn check_claude_desktop_configured() -> bool {
    check_claude_desktop_configured_in(&home_dir())
}

fn check_claude_desktop_configured_in(home: &Path) -> bool {
    let Ok(token) = std::fs::read_to_string(home.join(".carbide/mcp-token")) else {
        return false;
    };
    carbide_entry_connects(
        &claude_desktop_config_path_in(home),
        &format!("Bearer {}", token.trim()),
    )
}

pub fn check_claude_code_configured(vault_path: &str) -> bool {
    carbide_entry_connects(
        &Path::new(vault_path).join(".mcp.json"),
        CLAUDE_CODE_AUTHORIZATION,
    )
}

/// A stdio entry reads the token file when it starts, so only an HTTP entry can
/// hold a wrong credential. Setup writes the full path of the CLI. A command with no
/// folder is the user's own, and the client finds it.
fn carbide_entry_connects(config_path: &Path, authorization: &str) -> bool {
    let Ok(content) = std::fs::read_to_string(config_path) else {
        return false;
    };
    let Ok(config) = serde_json::from_str::<serde_json::Value>(&content) else {
        return false;
    };
    let entry = &config["mcpServers"]["carbide"];
    match entry["command"].as_str() {
        Some(command) => !Path::new(command).is_absolute() || Path::new(command).exists(),
        None => entry["headers"]["Authorization"] == authorization,
    }
}

fn token_exists() -> bool {
    home_dir().join(".carbide/mcp-token").exists()
}

pub fn get_setup_status(vault_path: Option<&str>) -> SetupStatus {
    let is_installed = cli_installed();
    SetupStatus {
        claude_desktop_configured: check_claude_desktop_configured(),
        claude_code_configured: vault_path
            .map(|p| check_claude_code_configured(p))
            .unwrap_or(false),
        http_port: DEFAULT_PORT,
        token_exists: token_exists(),
        cli_installed: is_installed,
        cli_path: if is_installed {
            Some(carbide_cli_path().to_string_lossy().to_string())
        } else {
            None
        },
    }
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_setup_claude_desktop() -> Result<SetupResult, String> {
    let token = auth::read_or_create_token()?;
    write_claude_desktop_config(&token)
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_setup_claude_code(
    app: AppHandle,
    vault_id: String,
) -> Result<SetupResult, String> {
    auth::read_or_create_token()?;
    let vault_path = storage::vault_path(&app, &vault_id)?;
    write_claude_code_config(&vault_path.to_string_lossy())
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_read_token() -> Result<String, String> {
    auth::read_or_create_token()
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_regenerate_token(
    server: tauri::State<'_, HttpServerState>,
) -> Result<String, String> {
    server.regenerate_global_token()
}

fn is_carbide_binary(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let name = name.strip_suffix(".exe").unwrap_or(name);
    matches!(name, "carbide" | "carbide-cli") || name.starts_with("carbide-cli-")
}

/// Windows installs a copy and not a link, so a file at the install path cannot be
/// told apart from another program there.
fn refuse_foreign_file(link: &Path) -> Result<(), String> {
    match std::fs::read_link(link) {
        Ok(target) if !is_carbide_binary(&target) => Err(format!(
            "{} points to {}, which Carbide did not install. Move it, then try again.",
            link.display(),
            target.display()
        )),
        Err(_) if cfg!(unix) && link.symlink_metadata().is_ok() => Err(format!(
            "{} is a file that Carbide did not install. Move it, then try again.",
            link.display()
        )),
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn create_symlink(original: &Path, link: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(original, link).map_err(|e| {
        format!(
            "failed to create symlink {} -> {}: {e}",
            link.display(),
            original.display()
        )
    })
}

#[cfg(not(unix))]
fn create_symlink(original: &Path, link: &Path) -> Result<(), String> {
    std::fs::copy(original, link).map(|_| ()).map_err(|e| {
        format!(
            "failed to copy {} -> {}: {e}",
            original.display(),
            link.display()
        )
    })
}

fn remove_symlink(link: &Path) -> Result<(), String> {
    std::fs::remove_file(link).map_err(|e| format!("failed to remove {}: {e}", link.display()))
}

fn install_cli_link(sidecar: &Path, link: &Path) -> Result<(), String> {
    refuse_foreign_file(link)?;
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("failed to create {}: {e}", dir.display()))?;
    }
    if link.symlink_metadata().is_ok() {
        remove_symlink(link)?;
    }
    create_symlink(sidecar, link)
}

fn uninstall_cli_link(link: &Path) -> Result<(), String> {
    refuse_foreign_file(link)?;
    remove_symlink(link)
}

fn resolve_cli_sidecar(app: &AppHandle) -> Result<PathBuf, String> {
    const TARGET_TRIPLE: &str = env!("TARGET_TRIPLE");
    let base = "carbide-cli";

    let names = if cfg!(target_os = "windows") {
        vec![format!("{base}-{TARGET_TRIPLE}.exe"), format!("{base}.exe")]
    } else {
        vec![format!("{base}-{TARGET_TRIPLE}"), base.to_string()]
    };

    let search_dirs: Vec<PathBuf> = [
        // Bundled app: Tauri places sidecars next to the main executable (no subdirectory)
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf())),
        // Dev mode / manual layout: binaries/ subdirectory next to executable
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("binaries"))),
        app.path().resource_dir().ok().map(|d| d.join("binaries")),
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries")),
    ]
    .into_iter()
    .flatten()
    .collect();

    for dir in &search_dirs {
        for name in &names {
            let candidate = dir.join(name);
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }

    Err(format!(
        "CLI sidecar '{base}' not found in search paths: {:?}",
        search_dirs
    ))
}

pub fn ensure_cli_current(app: &AppHandle) {
    let link = carbide_cli_path();
    let current_target = match std::fs::read_link(&link) {
        Ok(t) => t,
        Err(_) => return, // not installed as symlink — nothing to update
    };

    if !is_carbide_binary(&current_target) {
        return;
    }

    let sidecar = match resolve_cli_sidecar(app) {
        Ok(s) => s,
        Err(_) => return,
    };

    if current_target == sidecar {
        return;
    }

    if let Err(e) = remove_symlink(&link) {
        log::warn!("CLI auto-update: failed to remove old symlink: {e}");
        return;
    }
    if let Err(e) = create_symlink(&sidecar, &link) {
        log::warn!("CLI auto-update: failed to create new symlink: {e}");
        return;
    }
    log::info!(
        "CLI auto-updated: {} -> {}",
        link.display(),
        sidecar.display()
    );
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_install_cli(app: AppHandle) -> Result<SetupResult, String> {
    let sidecar = resolve_cli_sidecar(&app)?;
    if !sidecar.exists() {
        return Err(format!(
            "CLI sidecar not found at {}. The app bundle may be incomplete.",
            sidecar.display()
        ));
    }

    let link = carbide_cli_path();
    install_cli_link(&sidecar, &link)?;

    Ok(SetupResult {
        success: true,
        path: link.to_string_lossy().to_string(),
        message: format!("CLI installed at {}", link.display()),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_uninstall_cli() -> Result<SetupResult, String> {
    let link = carbide_cli_path();

    if link.symlink_metadata().is_err() {
        return Ok(SetupResult {
            success: true,
            path: link.to_string_lossy().to_string(),
            message: "CLI is not installed, nothing to remove.".to_string(),
        });
    }

    uninstall_cli_link(&link)?;

    Ok(SetupResult {
        success: true,
        path: link.to_string_lossy().to_string(),
        message: format!("CLI removed from {}", link.display()),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_get_setup_status(app: AppHandle) -> Result<SetupStatus, String> {
    let vault_path = storage::load_store(&app).ok().and_then(|store| {
        store
            .last_vault_id
            .as_ref()
            .and_then(|id| storage::vault_path_by_id(&store, id))
    });
    Ok(get_setup_status(vault_path.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mcp_server_url() {
        assert_eq!(
            mcp_server_url(),
            format!("http://localhost:{}/mcp", DEFAULT_PORT)
        );
    }

    #[test]
    fn test_build_mcp_server_entry() {
        let entry = build_mcp_server_entry("test_token");
        assert_eq!(entry["type"], "http");
        assert_eq!(
            entry["url"],
            format!("http://localhost:{}/mcp", DEFAULT_PORT)
        );
        assert_eq!(entry["headers"]["Authorization"], "Bearer test_token");
    }

    #[test]
    fn test_build_mcp_server_entry_stdio() {
        let entry = build_mcp_server_entry_stdio_in(&home_dir());
        assert_eq!(
            entry["command"],
            carbide_cli_path().to_string_lossy().to_string()
        );
        assert_eq!(entry["args"][0], "mcp");
        assert!(entry.get("type").is_none());
        assert!(entry.get("headers").is_none());
    }

    #[test]
    fn test_cli_installed_returns_bool() {
        let _ = cli_installed();
    }

    /// Windows resolves the Claude config location from `APPDATA`, not from the
    /// home directory, so these two tests would write to the real user profile
    /// rather than the temporary one they are given.
    #[cfg(not(target_os = "windows"))]
    fn written_config(home: &Path) -> serde_json::Value {
        let content = std::fs::read_to_string(claude_desktop_config_path_in(home)).unwrap();
        serde_json::from_str(&content).unwrap()
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn test_write_claude_desktop_config_creates_new() {
        let dir = tempfile::tempdir().unwrap();

        let result = write_claude_desktop_config_in(dir.path(), "test_token_123").unwrap();

        assert!(result.success);
        let config = written_config(dir.path());
        assert!(config["mcpServers"]["carbide"].is_object());
        // A temporary home holds no carbide CLI, so the HTTP transport is used.
        assert_eq!(config["mcpServers"]["carbide"]["type"], "http");
        assert_eq!(
            config["mcpServers"]["carbide"]["headers"]["Authorization"],
            "Bearer test_token_123"
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn test_write_claude_desktop_config_preserves_other_servers() {
        let dir = tempfile::tempdir().unwrap();
        let path = claude_desktop_config_path_in(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"{"mcpServers":{"other":{"command":"other-server"}},"theme":"dark"}"#,
        )
        .unwrap();

        write_claude_desktop_config_in(dir.path(), "test_token_456").unwrap();

        let config = written_config(dir.path());
        assert_eq!(config["mcpServers"]["other"]["command"], "other-server");
        assert!(config["mcpServers"]["carbide"].is_object());
        assert_eq!(config["theme"], "dark");
    }

    #[test]
    fn test_write_claude_code_config_creates_new() {
        let dir = tempfile::tempdir().unwrap();
        let vault_path = dir.path().to_string_lossy().to_string();

        let result = write_claude_code_config(&vault_path).unwrap();
        assert!(result.success);

        let mcp_json = dir.path().join(".mcp.json");
        let content = std::fs::read_to_string(&mcp_json).unwrap();
        let config: serde_json::Value = serde_json::from_str(&content).unwrap();

        // Transport depends on whether CLI is installed; verify entry exists
        assert!(config["mcpServers"]["carbide"].is_object());
        if cli_installed() {
            assert_eq!(
                config["mcpServers"]["carbide"]["command"],
                carbide_cli_path().to_string_lossy().to_string()
            );
            assert_eq!(config["mcpServers"]["carbide"]["args"][0], "mcp");
        } else {
            assert_eq!(config["mcpServers"]["carbide"]["type"], "http");
            assert_eq!(
                config["mcpServers"]["carbide"]["headers"]["Authorization"],
                "Bearer ${CARBIDE_MCP_TOKEN}"
            );
        }
    }

    #[test]
    fn the_cli_gives_the_same_authorization_and_hint() {
        let cli = include_str!("../../../crates/carbide-cli/src/setup.rs");
        assert!(cli.contains(CLAUDE_CODE_AUTHORIZATION));
        assert!(cli.contains(CLAUDE_CODE_TOKEN_HINT));
    }

    fn save_token(home: &Path, token: &str) {
        let config_dir = home.join(".carbide");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(config_dir.join("mcp-token"), token).unwrap();
    }

    fn vault_mcp_json(vault: &Path) -> (String, serde_json::Value) {
        let content = std::fs::read_to_string(vault.join(".mcp.json")).unwrap();
        let config = serde_json::from_str(&content).unwrap();
        (content, config)
    }

    #[test]
    fn claude_code_setup_without_the_cli_keeps_the_token_out_of_the_vault() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let vault_path = vault.path().to_string_lossy().to_string();
        save_token(home.path(), "clear_text_token");
        std::fs::write(
            vault.path().join(".mcp.json"),
            serde_json::json!({ "mcpServers": {
                "carbide": build_mcp_server_entry("clear_text_token"),
                "other": { "command": "other" }
            }})
            .to_string(),
        )
        .unwrap();
        assert!(
            !check_claude_code_configured(&vault_path),
            "a clear-text token in the vault must ask for a new setup"
        );

        let result = write_claude_code_config_in(home.path(), &vault_path).unwrap();

        let (content, config) = vault_mcp_json(vault.path());
        assert!(!content.contains("clear_text_token"));
        let entry = &config["mcpServers"]["carbide"];
        assert_eq!(entry["type"], "http");
        assert_eq!(
            entry["headers"]["Authorization"],
            "Bearer ${CARBIDE_MCP_TOKEN}"
        );
        assert_eq!(config["mcpServers"]["other"]["command"], "other");
        assert!(result.message.contains("CARBIDE_MCP_TOKEN"));
        assert!(result.message.contains(".carbide"));
        assert!(!result.message.contains("clear_text_token"));
        assert!(check_claude_code_configured(&vault_path));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn claude_code_setup_with_the_cli_uses_stdio_and_no_token() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let vault_path = vault.path().to_string_lossy().to_string();
        let cli = carbide_cli_path_in(home.path());
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli, "").unwrap();

        let result = write_claude_code_config_in(home.path(), &vault_path).unwrap();

        let (_, config) = vault_mcp_json(vault.path());
        let entry = &config["mcpServers"]["carbide"];
        assert_eq!(entry["command"], cli.to_string_lossy().to_string());
        assert!(entry.get("headers").is_none());
        assert!(!result.message.contains("CARBIDE_MCP_TOKEN"));
        assert!(check_claude_code_configured(&vault_path));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn claude_desktop_needs_a_new_setup_after_the_token_changes() {
        let home = tempfile::tempdir().unwrap();
        save_token(home.path(), "old_token");
        write_claude_desktop_config_in(home.path(), "old_token").unwrap();
        assert!(check_claude_desktop_configured_in(home.path()));

        save_token(home.path(), "new_token");
        assert!(!check_claude_desktop_configured_in(home.path()));

        write_claude_desktop_config_in(home.path(), "new_token").unwrap();
        assert!(check_claude_desktop_configured_in(home.path()));
    }

    #[test]
    fn test_write_claude_code_config_merges_existing() {
        let dir = tempfile::tempdir().unwrap();
        let vault_path = dir.path().to_string_lossy().to_string();
        let mcp_json = dir.path().join(".mcp.json");

        let existing = serde_json::json!({
            "mcpServers": {
                "other_server": { "command": "other" }
            }
        });
        std::fs::write(&mcp_json, serde_json::to_string_pretty(&existing).unwrap()).unwrap();

        write_claude_code_config(&vault_path).unwrap();

        let content = std::fs::read_to_string(&mcp_json).unwrap();
        let config: serde_json::Value = serde_json::from_str(&content).unwrap();

        assert!(config["mcpServers"]["other_server"].is_object());
        assert!(config["mcpServers"]["carbide"].is_object());
    }

    #[test]
    fn test_check_claude_code_configured_false_no_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!check_claude_code_configured(&dir.path().to_string_lossy()));
    }

    #[test]
    fn test_check_claude_code_configured_true() {
        let dir = tempfile::tempdir().unwrap();
        let vault_path = dir.path().to_string_lossy().to_string();

        write_claude_code_config(&vault_path).unwrap();
        assert!(check_claude_code_configured(&vault_path));
    }

    #[test]
    fn test_get_setup_status_no_vault() {
        let status = get_setup_status(None);
        assert!(!status.claude_code_configured);
        assert_eq!(status.http_port, DEFAULT_PORT);
        if status.cli_installed {
            assert!(status.cli_path.is_some());
        } else {
            assert!(status.cli_path.is_none());
        }
    }

    #[test]
    fn test_setup_result_serialization() {
        let result = SetupResult {
            success: true,
            path: "/tmp/test".to_string(),
            message: "done".to_string(),
        };
        let json = serde_json::to_value(&result).unwrap();
        assert_eq!(json["success"], true);
        assert_eq!(json["path"], "/tmp/test");
    }

    #[cfg(unix)]
    fn linked(dir: &Path, target: &str) -> PathBuf {
        let link = dir.join("carbide");
        std::os::unix::fs::symlink(target, &link).unwrap();
        link
    }

    #[cfg(unix)]
    #[test]
    fn install_and_uninstall_keep_a_file_that_carbide_did_not_make() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("carbide");
        std::fs::write(&link, "my own script").unwrap();

        let error = install_cli_link(Path::new("/opt/carbide-cli"), &link).unwrap_err();
        assert!(error.contains(&link.display().to_string()), "{error}");
        assert!(uninstall_cli_link(&link).is_err());

        assert_eq!(std::fs::read_to_string(&link).unwrap(), "my own script");
    }

    #[cfg(unix)]
    #[test]
    fn install_and_uninstall_keep_a_link_to_another_program() {
        for target in ["/usr/bin/python3", "/opt/carbide-lang/bin/carbide-lang"] {
            let dir = tempfile::tempdir().unwrap();
            let link = linked(dir.path(), target);

            assert!(install_cli_link(Path::new("/opt/carbide-cli"), &link).is_err());
            assert!(uninstall_cli_link(&link).is_err());

            assert_eq!(std::fs::read_link(&link).unwrap(), Path::new(target));
        }
    }

    #[cfg(unix)]
    #[test]
    fn install_replaces_a_dead_link_to_an_old_carbide() {
        for target in ["/gone/carbide-cli", "/gone/carbide-cli-x86_64-unknown-linux-gnu"] {
            let dir = tempfile::tempdir().unwrap();
            let link = linked(dir.path(), target);

            install_cli_link(Path::new("/opt/carbide-cli"), &link).unwrap();
            assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("/opt/carbide-cli"));

            uninstall_cli_link(&link).unwrap();
            assert!(link.symlink_metadata().is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn install_creates_the_folder_of_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("bin/carbide");

        install_cli_link(Path::new("/opt/carbide-cli"), &link).unwrap();

        assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("/opt/carbide-cli"));
    }

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[cfg(unix)]
    fn inode_of(path: &Path) -> u64 {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(path).unwrap().ino()
    }

    #[cfg(unix)]
    #[test]
    fn files_that_hold_the_token_are_readable_by_the_owner_only() {
        let home = tempfile::tempdir().unwrap();
        let desktop = claude_desktop_config_path_in(home.path());
        std::fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        std::fs::write(&desktop, "{}").unwrap();
        set_mode(&desktop, 0o644);
        std::fs::write(home.path().join("agent-mcp-config.json"), "{}").unwrap();

        write_claude_desktop_config_in(home.path(), "secret").unwrap();
        let agent = write_agent_mcp_config_in(home.path(), 3457, "secret").unwrap();

        assert_eq!(mode_of(&desktop), 0o600);
        assert_eq!(mode_of(&agent), 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn each_config_is_replaced_in_one_step() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let desktop = claude_desktop_config_path_in(home.path());
        std::fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        let agent = home.path().join("agent-mcp-config.json");
        let code = vault.path().join(".mcp.json");
        let paths = [&desktop, &agent, &code];
        for path in paths {
            std::fs::write(path, "{}").unwrap();
            std::fs::hard_link(path, path.with_extension("old")).unwrap();
        }

        write_claude_desktop_config_in(home.path(), "secret").unwrap();
        write_agent_mcp_config_in(home.path(), 3457, "secret").unwrap();
        write_claude_code_config_in(home.path(), vault.path().to_str().unwrap()).unwrap();

        for path in paths {
            let old = path.with_extension("old");
            assert_ne!(inode_of(path), inode_of(&old), "{}", path.display());
            assert_eq!(std::fs::read_to_string(&old).unwrap(), "{}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_config_stays_a_link_and_the_vault_file_keeps_its_mode() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let real = home.path().join("dotfiles.json");
        std::fs::write(&real, "{}").unwrap();
        set_mode(&real, 0o640);
        let link = vault.path().join(".mcp.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_claude_code_config_in(home.path(), vault.path().to_str().unwrap()).unwrap();

        assert_eq!(std::fs::read_link(&link).unwrap(), real);
        assert!(std::fs::read_to_string(&real).unwrap().contains("carbide"));
        assert_eq!(mode_of(&real), 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn a_home_config_link_with_no_target_creates_the_target() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("dotfiles")).unwrap();
        let link = dir.path().join("agent-mcp-config.json");
        std::os::unix::fs::symlink("second.json", &link).unwrap();
        std::os::unix::fs::symlink("dotfiles/real.json", dir.path().join("second.json")).unwrap();

        write_agent_mcp_config_in(dir.path(), 1, "token").unwrap();

        assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("second.json"));
        assert!(std::fs::read_to_string(dir.path().join("dotfiles/real.json")).unwrap().contains("carbide"));
    }

    #[cfg(unix)]
    #[test]
    fn a_home_config_link_into_a_missing_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for target in ["gone/real.json", "agent-mcp-config.json"] {
            let link = dir.path().join("agent-mcp-config.json");
            std::os::unix::fs::symlink(target, &link).unwrap();

            let error = write_agent_mcp_config_in(dir.path(), 1, "token").unwrap_err();

            assert!(error.contains(&link.display().to_string()), "{error}");
            assert_eq!(std::fs::read_link(&link).unwrap(), Path::new(target));
            assert!(!dir.path().join("gone").exists());
            std::fs::remove_file(&link).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_vault_config_link_with_no_target_is_refused() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let target = home.path().join("new.json");
        let link = vault.path().join(".mcp.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let error = write_claude_code_config_in(home.path(), vault.path().to_str().unwrap()).unwrap_err();

        assert!(error.contains(&link.display().to_string()), "{error}");
        assert_eq!(std::fs::read_link(&link).unwrap(), target);
        assert!(!target.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_stdio_setup_needs_an_installed_cli() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let vault_path = vault.path().to_str().unwrap();
        save_token(home.path(), "token");
        let cli = carbide_cli_path_in(home.path());
        let binary = home.path().join("carbide-cli");
        std::fs::write(&binary, "").unwrap();
        install_cli_link(&binary, &cli).unwrap();
        write_claude_code_config_in(home.path(), vault_path).unwrap();
        write_claude_desktop_config_in(home.path(), "token").unwrap();
        assert!(check_claude_code_configured(vault_path));
        assert!(check_claude_desktop_configured_in(home.path()));

        std::fs::remove_file(&binary).unwrap();
        assert!(!check_claude_code_configured(vault_path), "dead link");

        uninstall_cli_link(&cli).unwrap();
        assert!(!check_claude_code_configured(vault_path), "no link");
        assert!(!check_claude_desktop_configured_in(home.path()));
    }

    #[cfg(unix)]
    #[test]
    fn a_dead_cli_link_gives_an_http_setup() {
        let home = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let vault_path = vault.path().to_str().unwrap();
        install_cli_link(Path::new("/gone/carbide-cli"), &carbide_cli_path_in(home.path())).unwrap();

        write_claude_code_config_in(home.path(), vault_path).unwrap();

        assert_eq!(vault_mcp_json(vault.path()).1["mcpServers"]["carbide"]["type"], "http");
        assert!(check_claude_code_configured(vault_path));
    }

    #[test]
    fn a_command_that_the_shell_finds_counts_as_configured() {
        let vault = tempfile::tempdir().unwrap();
        std::fs::write(
            vault.path().join(".mcp.json"),
            r#"{"mcpServers":{"carbide":{"command":"carbide","args":["mcp"]}}}"#,
        )
        .unwrap();
        assert!(check_claude_code_configured(vault.path().to_str().unwrap()));
    }
}
