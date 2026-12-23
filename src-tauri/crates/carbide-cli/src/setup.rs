use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::auth;

/// Claude Code expands this variable when it reads `.mcp.json`, so the vault never
/// holds the token itself.
const CLAUDE_CODE_AUTHORIZATION: &str = "Bearer ${CARBIDE_MCP_TOKEN}";

#[cfg(not(target_os = "windows"))]
const CLAUDE_CODE_TOKEN_HINT: &str = r#"Before you start Claude Code, set the token in the same shell: export CARBIDE_MCP_TOKEN="$(cat ~/.carbide/mcp-token)". To connect without this step, install the Carbide CLI and configure again."#;
#[cfg(target_os = "windows")]
const CLAUDE_CODE_TOKEN_HINT: &str = r#"Before you start Claude Code, set the token in the same PowerShell window: $env:CARBIDE_MCP_TOKEN = Get-Content "$HOME\.carbide\mcp-token". To connect without this step, install the Carbide CLI and configure again."#;

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(target_os = "windows")]
fn local_app_data_dir() -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("AppData/Local"))
}

fn carbide_cli_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        local_app_data_dir().join("Programs/Carbide/bin/carbide.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        home_dir().join(".local/bin/carbide")
    }
}

fn claude_desktop_config_path() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        home_dir().join("Library/Application Support/Claude/claude_desktop_config.json")
    }
    #[cfg(target_os = "linux")]
    {
        home_dir().join(".config/Claude/claude_desktop_config.json")
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
        PathBuf::from(appdata).join("Claude/claude_desktop_config.json")
    }
}

fn build_mcp_server_entry_stdio() -> serde_json::Value {
    serde_json::json!({
        "command": carbide_cli_path(),
        "args": ["mcp"]
    })
}

pub fn cli_installed() -> bool {
    carbide_cli_path().exists()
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

/// Writes a temporary file and renames it, so a failed write keeps the old config.
/// The rename replaces a link, so the write goes to the file behind the link.
fn write_config(path: &Path, content: &str, mode: Option<u32>) -> Result<(), String> {
    let target = config_target(path)?;
    let mut staged = target.clone().into_os_string();
    staged.push(format!(".{}.tmp", std::process::id()));
    let staged = PathBuf::from(staged);

    let written = write_new_file(&staged, content, mode)
        .and_then(|()| std::fs::rename(&staged, &target));
    if written.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    written.map_err(|e| format!("failed to write {}: {e}", path.display()))
}

fn write_new_file(path: &Path, content: &str, mode: Option<u32>) -> std::io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)?;
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    file.write_all(content.as_bytes())?;
    file.sync_all()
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

pub fn setup_desktop() -> Result<(), String> {
    auth::read_token().map_err(|_| {
        "MCP token not found. Start Carbide at least once to generate it.".to_string()
    })?;

    let path = claude_desktop_config_path();
    write_claude_desktop_config(&path)?;

    eprintln!("configured Claude Desktop: {}", path.display());
    eprintln!("  uses stdio transport (carbide mcp)");
    eprintln!("  restart Claude Desktop to pick up changes");
    Ok(())
}

fn write_claude_desktop_config(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create Claude config directory: {e}"))?;
    }

    let mut config: serde_json::Value = if path.exists() {
        let content =
            std::fs::read_to_string(path).map_err(|e| format!("failed to read config: {e}"))?;
        serde_json::from_str(&content).map_err(|e| format!("failed to parse config: {e}"))?
    } else {
        serde_json::json!({})
    };

    let servers = config
        .as_object_mut()
        .ok_or("config is not a JSON object")?
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));

    servers
        .as_object_mut()
        .ok_or("mcpServers is not a JSON object")?
        .insert("carbide".to_string(), build_mcp_server_entry_stdio());

    let output =
        serde_json::to_string_pretty(&config).map_err(|e| format!("failed to serialize: {e}"))?;

    write_config(path, &output, Some(0o600))
}

pub fn setup_code(vault_path: &str) -> Result<(), String> {
    auth::read_token().map_err(|_| {
        "MCP token not found. Start Carbide at least once to generate it.".to_string()
    })?;

    let message = write_claude_code_config(vault_path, cli_installed())?;
    eprintln!("{message}");
    Ok(())
}

fn write_claude_code_config(vault_path: &str, use_stdio: bool) -> Result<String, String> {
    let vault_dir = PathBuf::from(vault_path);
    if !vault_dir.is_dir() {
        return Err(format!("vault path does not exist: {vault_path}"));
    }

    let mcp_json_path = vault_dir.join(".mcp.json");
    refuse_dead_vault_link(&mcp_json_path)?;

    let mut config: serde_json::Value = if mcp_json_path.exists() {
        let content = std::fs::read_to_string(&mcp_json_path)
            .map_err(|e| format!("failed to read .mcp.json: {e}"))?;
        serde_json::from_str(&content).map_err(|e| format!("failed to parse .mcp.json: {e}"))?
    } else {
        serde_json::json!({})
    };

    let entry = if use_stdio {
        build_mcp_server_entry_stdio()
    } else {
        serde_json::json!({
            "type": "http",
            "url": "http://localhost:3457/mcp",
            "headers": {
                "Authorization": CLAUDE_CODE_AUTHORIZATION
            }
        })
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

    let output =
        serde_json::to_string_pretty(&config).map_err(|e| format!("failed to serialize: {e}"))?;

    write_config(&mcp_json_path, &output, current_mode(&mcp_json_path))?;

    let transport = if use_stdio {
        "uses stdio transport (carbide mcp)".to_string()
    } else {
        format!("uses HTTP transport (direct)\n  {CLAUDE_CODE_TOKEN_HINT}")
    };
    Ok(format!(
        "configured Claude Code: {}\n  {transport}",
        mcp_json_path.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expected_carbide_cli_path() -> std::path::PathBuf {
        #[cfg(target_os = "windows")]
        {
            return local_app_data_dir().join("Programs/Carbide/bin/carbide.exe");
        }

        #[cfg(not(target_os = "windows"))]
        {
            home_dir().join(".local/bin/carbide")
        }
    }

    #[test]
    fn carbide_cli_path_matches_platform_default() {
        assert_eq!(carbide_cli_path(), expected_carbide_cli_path());
    }

    #[test]
    fn build_mcp_server_entry_stdio_format() {
        let entry = build_mcp_server_entry_stdio();
        assert_eq!(
            entry["command"],
            carbide_cli_path().to_string_lossy().to_string()
        );
        assert_eq!(entry["args"][0], "mcp");
        assert!(entry.get("type").is_none());
    }

    fn vault_with_old_setup() -> tempfile::TempDir {
        let vault = tempfile::tempdir().unwrap();
        let config = serde_json::json!({
            "mcpServers": {
                "carbide": {
                    "type": "http",
                    "url": "http://localhost:3457/mcp",
                    "headers": { "Authorization": "Bearer clear_text_token" }
                },
                "other": { "command": "other" }
            },
            "custom": true
        });
        std::fs::write(vault.path().join(".mcp.json"), config.to_string()).unwrap();
        vault
    }

    fn set_up(vault: &tempfile::TempDir, use_stdio: bool) -> (String, String, serde_json::Value) {
        let path = vault.path().to_string_lossy().to_string();
        let message = write_claude_code_config(&path, use_stdio).unwrap();
        let content = std::fs::read_to_string(vault.path().join(".mcp.json")).unwrap();
        let config = serde_json::from_str(&content).unwrap();
        (message, content, config)
    }

    #[test]
    fn code_setup_over_http_replaces_a_clear_text_token_with_the_variable() {
        let vault = vault_with_old_setup();

        let (message, content, config) = set_up(&vault, false);

        assert!(!content.contains("clear_text_token"));
        assert_eq!(
            config["mcpServers"]["carbide"]["headers"]["Authorization"],
            "Bearer ${CARBIDE_MCP_TOKEN}"
        );
        assert_eq!(config["mcpServers"]["other"]["command"], "other");
        assert_eq!(config["custom"], true);
        assert!(message.contains("CARBIDE_MCP_TOKEN"));
        assert!(!message.contains("clear_text_token"));
    }

    #[test]
    fn code_setup_with_the_cli_replaces_a_clear_text_token_with_stdio() {
        let vault = vault_with_old_setup();

        let (message, content, config) = set_up(&vault, true);

        assert!(!content.contains("clear_text_token"));
        assert_eq!(
            config["mcpServers"]["carbide"],
            build_mcp_server_entry_stdio()
        );
        assert_eq!(config["mcpServers"]["other"]["command"], "other");
        assert!(!message.contains("CARBIDE_MCP_TOKEN"));
    }

    #[test]
    fn cli_installed_returns_bool() {
        let _ = cli_installed();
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
    fn the_desktop_config_is_replaced_in_one_step_and_is_private() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("claude/config.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"theme":"dark"}"#).unwrap();
        set_mode(&path, 0o644);
        let old = dir.path().join("old.json");
        std::fs::hard_link(&path, &old).unwrap();

        write_claude_desktop_config(&path).unwrap();

        assert_eq!(std::fs::read_to_string(&old).unwrap(), r#"{"theme":"dark"}"#);
        assert_ne!(inode_of(&path), inode_of(&old));
        assert_eq!(mode_of(&path), 0o600);
        let config: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(config["theme"], "dark");
        assert_eq!(config["mcpServers"]["carbide"], build_mcp_server_entry_stdio());
        assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_home_config_link_with_no_target_creates_the_target() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("dotfiles")).unwrap();
        let link = dir.path().join("config.json");
        std::os::unix::fs::symlink("second.json", &link).unwrap();
        std::os::unix::fs::symlink("dotfiles/real.json", dir.path().join("second.json")).unwrap();

        write_claude_desktop_config(&link).unwrap();

        assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("second.json"));
        assert!(std::fs::read_to_string(dir.path().join("dotfiles/real.json")).unwrap().contains("carbide"));
    }

    #[cfg(unix)]
    #[test]
    fn a_home_config_link_into_a_missing_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for target in ["gone/real.json", "config.json"] {
            let link = dir.path().join("config.json");
            std::os::unix::fs::symlink(target, &link).unwrap();

            let error = write_claude_desktop_config(&link).unwrap_err();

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

        let error = write_claude_code_config(vault.path().to_str().unwrap(), true).unwrap_err();

        assert!(error.contains(&link.display().to_string()), "{error}");
        assert_eq!(std::fs::read_link(&link).unwrap(), target);
        assert!(!target.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_code_config_stays_a_link_and_keeps_its_mode() {
        let vault = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let real = elsewhere.path().join("mcp.json");
        std::fs::write(&real, "{}").unwrap();
        set_mode(&real, 0o640);
        let old_inode = inode_of(&real);
        std::os::unix::fs::symlink(&real, vault.path().join(".mcp.json")).unwrap();

        let (_, _, config) = set_up(&vault, true);

        assert!(config["mcpServers"]["carbide"].is_object());
        assert_eq!(std::fs::read_link(vault.path().join(".mcp.json")).unwrap(), real);
        assert_ne!(inode_of(&real), old_inode);
        assert_eq!(mode_of(&real), 0o640);
    }
}
