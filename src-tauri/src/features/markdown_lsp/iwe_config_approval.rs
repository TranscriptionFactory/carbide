use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use super::service::{carbide_command_sections, iwe_config_for_provider, MANAGED_TRANSFORMS};
use super::types::IweConfigReview;
use super::vault_write::{real_file_in_vault, replace_file};
use crate::features::ai::service::AiProviderConfig;
use crate::shared::io_utils::atomic_write;

/// The frontend matches this text and asks the user.
pub const IWE_CONFIG_NOT_APPROVED: &str = "markdown_lsp:iwe_config_not_approved";

static APPROVALS_LOCK: Mutex<()> = Mutex::new(());

pub fn content_hash(content: &str) -> String {
    blake3::hash(content.as_bytes()).to_hex().to_string()
}

/// One approved config content for each vault. The file is outside each vault, so a
/// vault cannot bring its own approval.
#[derive(Clone)]
pub struct IweConfigApprovals {
    path: PathBuf,
}

impl IweConfigApprovals {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// An unreadable file approves nothing, so the user is asked again.
    fn load(&self) -> HashMap<String, String> {
        let Ok(bytes) = std::fs::read(&self.path) else {
            return HashMap::new();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|e| {
            log::warn!("Ignored {}: {}", self.path.display(), e);
            HashMap::new()
        })
    }

    pub fn approves(&self, vault_id: &str, content: &str) -> bool {
        self.load().get(vault_id) == Some(&content_hash(content))
    }

    pub fn approve(&self, vault_id: &str, content_hash: &str) -> Result<(), String> {
        let _guard = APPROVALS_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let mut approvals = self.load();
        approvals.insert(vault_id.to_string(), content_hash.to_string());
        let json = serde_json::to_vec_pretty(&approvals).map_err(|e| e.to_string())?;
        atomic_write(&self.path, json)
    }
}

pub fn iwe_config_path(vault_path: &Path) -> PathBuf {
    vault_path.join(".iwe").join("config.toml")
}

/// The config file behind each link. An error if it is not in the vault.
pub fn locate_iwe_config(vault_path: &Path) -> Result<PathBuf, String> {
    real_file_in_vault(vault_path, &iwe_config_path(vault_path))
}

pub fn read_config(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read the IWE config {}: {}", path.display(), e))
}

/// Puts the commands of the provider in the config. Fails with
/// `IWE_CONFIG_NOT_APPROVED` when the result has a command that neither Carbide
/// wrote nor the user approved, and then does not change the file. A rewrite by
/// Carbide keeps an approval. `config_path` is the result of `locate_iwe_config`.
pub fn prepare_iwe_config(
    approvals: &IweConfigApprovals,
    vault_id: &str,
    config_path: &Path,
    provider: Option<&AiProviderConfig>,
) -> Result<(), String> {
    let current = read_config(config_path)?;
    let next = with_commands_table(match provider {
        Some(provider) => iwe_config_for_provider(&current, provider)?,
        None => current.clone(),
    });
    let approved = approvals.approves(vault_id, &current)
        || approvals.approves(vault_id, &next)
        || unknown_commands(&next, provider).is_empty();

    if !approved {
        return Err(IWE_CONFIG_NOT_APPROVED.to_string());
    }
    if next != current {
        replace_file(config_path, &next)?;
        log::info!("Rewrote IWE config at {}", config_path.display());
    }
    if !approvals.approves(vault_id, &next) {
        approvals.approve(vault_id, &content_hash(&next))?;
    }
    Ok(())
}

/// `iwes` can fail to start with a config that has no `commands` table.
fn with_commands_table(mut content: String) -> String {
    if content.contains("commands") || !unknown_commands(&content, None).is_empty() {
        return content;
    }
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str("\n[commands]\n");
    content
}

/// The check right before each start of `iwes`, also after a crash.
pub fn check_iwe_config(
    approvals: &IweConfigApprovals,
    vault_id: &str,
    config_path: &Path,
) -> Result<(), String> {
    let content = read_config(config_path)?;
    if approvals.approves(vault_id, &content) || unknown_commands(&content, None).is_empty() {
        return Ok(());
    }
    Err(IWE_CONFIG_NOT_APPROVED.to_string())
}

pub fn review_iwe_config(config_path: &Path) -> Result<IweConfigReview, String> {
    let content = read_config(config_path)?;
    Ok(IweConfigReview {
        config_path: config_path.to_string_lossy().to_string(),
        content_hash: content_hash(&content),
        unknown_commands: unknown_commands(&content, None),
        content,
    })
}

/// The sections that can hold a command that Carbide did not write. There is no TOML
/// parser here, so a section that is not clearly free of commands is in the result.
pub fn unknown_commands(content: &str, provider: Option<&AiProviderConfig>) -> Vec<String> {
    let generated = provider.map(carbide_command_sections).unwrap_or_default();
    sections(content)
        .into_iter()
        .filter(|section| {
            may_hold_command(section)
                && !is_carbide_command(section)
                && !generated.iter().any(|own| own.trim() == *section)
        })
        .map(str::to_string)
        .collect()
}

fn sections(content: &str) -> Vec<&str> {
    let mut starts = vec![0];
    let mut offset = 0;
    for line in content.split_inclusive('\n') {
        if offset > 0 && line.trim_start().starts_with('[') {
            starts.push(offset);
        }
        offset += line.len();
    }
    starts.push(content.len());
    starts
        .windows(2)
        .map(|range| content[range[0]..range[1]].trim())
        .filter(|section| !section.is_empty())
        .collect()
}

fn code_lines(section: &str) -> impl Iterator<Item = &str> {
    section
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
}

fn may_hold_command(section: &str) -> bool {
    let mut lines = code_lines(section);
    if section.starts_with("[commands]") {
        return lines.next() != Some("[commands]") || lines.next().is_some();
    }
    lines.any(|line| line.contains("commands") || has_escaped_key(line))
}

/// TOML permits `"\u0063ommands"` as a key.
fn has_escaped_key(line: &str) -> bool {
    let key = if line.starts_with('[') {
        line
    } else {
        match line.split_once('=') {
            Some((key, _)) => key,
            None => return false,
        }
    };
    key.contains('\\')
}

/// True for the default config and for the commands of each preset CLI, in the form
/// that this version and each earlier version of Carbide wrote them.
fn is_carbide_command(section: &str) -> bool {
    let mut lines = code_lines(section);
    let Some(transform) = lines.next().and_then(|header| {
        MANAGED_TRANSFORMS
            .iter()
            .find(|t| header == format!("[commands.{}]", t.command_name))
    }) else {
        return false;
    };

    let (mut run, mut args) = (None, None);
    for line in lines {
        let Some((key, value)) = line.split_once(" = ") else {
            return false;
        };
        match key {
            "run" => run = serde_json::from_str::<String>(value).ok(),
            "args" => args = serde_json::from_str::<Vec<String>>(value).ok(),
            "shell" if value == "false" => {}
            "timeout_seconds" if value == "120" => {}
            _ => return false,
        }
    }
    let (Some(run), Some(args)) = (run, args) else {
        return false;
    };
    is_preset_run(&run, &args, &format!("{}\n\n{{{{context}}}}", transform.prompt))
}

fn is_preset_run(run: &str, args: &[String], prompt: &str) -> bool {
    let mut args: Vec<&str> = args.iter().map(String::as_str).collect();
    if let Some(index) = args.iter().position(|arg| *arg == "--model") {
        if args.get(index + 1).is_none_or(|model| model.starts_with('-')) {
            return false;
        }
        args.drain(index..index + 2);
    }
    match (run, args.as_slice()) {
        ("claude", ["-p", text, "--output-format", "text"] | ["--print", text]) => *text == prompt,
        ("claude", ["-p", "--output-format", "text"]) => true,
        ("opencode", ["run"]) => true,
        ("pi", ["-p", "--no-tools"] | ["--no-tools", "-p"]) => true,
        ("ollama", ["run", model] | ["run", "--hidethinking", model]) => !model.starts_with('-'),
        _ => false,
    }
}
