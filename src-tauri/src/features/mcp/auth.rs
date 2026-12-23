use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use subtle::ConstantTimeEq;

use crate::features::ai::agent_stream::ToolSelector;
use crate::features::ai::permissions::SessionPolicy;
use crate::shared::io_utils::atomic_write_with_mode;

pub(crate) const OWNER_ONLY: u32 = 0o600;
const TOKEN_BYTES: usize = 32;

pub fn token_path() -> PathBuf {
    dirs_config_path().join("mcp-token")
}

pub fn dirs_config_path() -> PathBuf {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".carbide")
}

pub fn read_or_create_token() -> Result<String, String> {
    read_or_create_token_in(&dirs_config_path())
}

/// The one owner of the global token while the server runs. Every request reads
/// `current`, so a regenerated token takes effect on the next request without a
/// server restart.
pub struct GlobalToken {
    config_dir: PathBuf,
    current: RwLock<String>,
}

impl GlobalToken {
    /// Starts with a random value that no client knows, so a check made before
    /// `load` refuses every token.
    pub fn new(config_dir: PathBuf) -> Self {
        Self {
            config_dir,
            current: RwLock::new(random_token()),
        }
    }

    pub fn load(&self) -> Result<String, String> {
        self.replace_with(read_or_create_token_in)
    }

    pub fn regenerate(&self) -> Result<String, String> {
        self.replace_with(generate_and_save_token_in)
    }

    pub fn current(&self) -> String {
        self.current
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Holds the lock across the file access: two concurrent calls must not
    /// leave one token in the file and the other in memory.
    fn replace_with(
        &self,
        source: fn(&Path) -> Result<String, String>,
    ) -> Result<String, String> {
        let mut current = self.current.write().unwrap_or_else(PoisonError::into_inner);
        *current = source(&self.config_dir)?;
        Ok(current.clone())
    }
}

/// Takes the config directory explicitly so tests can point it at a temporary
/// directory without mutating the process-global `HOME`, which every other test
/// in this binary shares.
fn read_or_create_token_in(config_dir: &Path) -> Result<String, String> {
    let path = config_dir.join("mcp-token");

    if path.exists() {
        let token = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read MCP token: {}", e))?;
        let token = token.trim().to_string();
        if !token.is_empty() {
            return Ok(token);
        }
    }

    generate_and_save_token_in(config_dir)
}

fn generate_and_save_token_in(config_dir: &Path) -> Result<String, String> {
    let token = random_token();
    atomic_write_with_mode(
        &config_dir.join("mcp-token"),
        token.as_bytes(),
        Some(OWNER_ONLY),
    )
    .map_err(|e| format!("Failed to write MCP token: {}", e))?;

    Ok(token)
}

pub(crate) fn random_token() -> String {
    let mut bytes = [0u8; TOKEN_BYTES];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut bytes);
    hex::encode(bytes)
}

/// What a bearer token resolves to: the surface's tool scope, plus the live
/// consent cell of the session it was minted for. The policy is shared, not
/// copied, so a mid-session flip is visible to the very next request on this
/// token.
#[derive(Clone)]
pub struct TokenScope {
    pub selector: ToolSelector,
    pub policy: Arc<SessionPolicy>,
    /// The vault of the session. Its permission checks assume this vault for a
    /// call that names none. `None` when there is no session behind the token.
    pub vault_id: Option<String>,
}

/// Per-session bearer tokens carrying the scope an agent run was granted. The
/// table is the server-side half of the gate: a harness that ignores its own
/// `--allowedTools` flags still cannot reach a tool outside its selector, nor
/// mutate the vault without the session's consent.
#[derive(Default)]
pub struct ScopedTokenTable {
    tokens: Mutex<HashMap<String, TokenScope>>,
}

impl ScopedTokenTable {
    pub fn mint_scoped_token(
        &self,
        selector: ToolSelector,
        policy: Arc<SessionPolicy>,
        vault_id: Option<String>,
    ) -> String {
        let token = random_token();
        self.lock().insert(
            token.clone(),
            TokenScope {
                selector,
                policy,
                vault_id,
            },
        );
        token
    }

    pub fn revoke(&self, token: &str) {
        self.lock().remove(token);
    }

    pub fn lookup(&self, token: &str) -> Option<TokenScope> {
        self.lock().get(token).cloned()
    }

    /// A poisoned lock would disable authentication for every later request, so
    /// the guard is recovered rather than propagated.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, TokenScope>> {
        self.tokens.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Surface scope only — whether this surface advertises the tool at all.
/// Consent is a separate question, answered by `SessionPolicy`.
pub fn selector_allows(selector: &ToolSelector, name: &str) -> bool {
    match selector {
        ToolSelector::Full => true,
        ToolSelector::Only { names } => names.iter().any(|n| n == name),
    }
}

pub fn verify_token(provided: &str, expected: &str) -> bool {
    let provided_bytes = provided.as_bytes();
    let expected_bytes = expected.as_bytes();

    if provided_bytes.len() != expected_bytes.len() {
        return false;
    }

    provided_bytes.ct_eq(expected_bytes).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_verify_token_valid() {
        assert!(verify_token("abc123", "abc123"));
    }

    #[test]
    fn test_verify_token_invalid() {
        assert!(!verify_token("abc123", "xyz789"));
    }

    #[test]
    fn test_verify_token_different_lengths() {
        assert!(!verify_token("short", "longer_token"));
    }

    #[test]
    fn test_verify_token_empty() {
        assert!(verify_token("", ""));
    }

    #[test]
    fn test_read_or_create_token_creates_file() {
        let dir = tempfile::tempdir().unwrap();

        let token = read_or_create_token_in(dir.path()).unwrap();

        assert_eq!(token.len(), TOKEN_BYTES * 2);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(dir.path().join("mcp-token").exists());
    }

    #[test]
    fn test_read_or_create_token_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();

        let token = read_or_create_token_in(dir.path()).unwrap();
        let reread = read_or_create_token_in(dir.path()).unwrap();

        assert_eq!(token, reread);
    }

    #[test]
    fn test_read_or_create_token_replaces_blank_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("mcp-token"), "   \n").unwrap();

        let token = read_or_create_token_in(dir.path()).unwrap();

        assert_eq!(token.len(), TOKEN_BYTES * 2);
    }

    fn token_file(dir: &Path) -> String {
        std::fs::read_to_string(dir.join("mcp-token")).unwrap()
    }

    #[test]
    fn global_token_follows_the_file_through_load_and_regenerate() {
        let dir = tempfile::tempdir().unwrap();
        let token = GlobalToken::new(dir.path().to_path_buf());

        let loaded = token.load().unwrap();
        assert_eq!(token.current(), loaded);
        assert_eq!(token_file(dir.path()), loaded);

        let regenerated = token.regenerate().unwrap();
        assert_ne!(regenerated, loaded);
        assert_eq!(token.current(), regenerated);
        assert_eq!(token_file(dir.path()), regenerated);
    }

    #[test]
    fn global_token_is_never_empty_before_load() {
        let dir = tempfile::tempdir().unwrap();
        let token = GlobalToken::new(dir.path().to_path_buf());

        assert!(!verify_token("", &token.current()));
        assert!(!dir.path().join("mcp-token").exists());
    }

    #[test]
    fn failed_regenerate_keeps_the_token_in_force() {
        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let token = GlobalToken::new(config_dir.clone());
        let loaded = token.load().unwrap();
        std::fs::remove_dir_all(&config_dir).unwrap();
        std::fs::write(&config_dir, "not a directory").unwrap();

        assert!(token.regenerate().is_err());
        assert_eq!(token.current(), loaded);
    }

    #[test]
    fn concurrent_regenerates_leave_file_and_memory_equal() {
        let dir = tempfile::tempdir().unwrap();
        let token = GlobalToken::new(dir.path().to_path_buf());

        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| token.regenerate().unwrap());
            }
        });

        assert_eq!(token.current(), token_file(dir.path()));
    }

    #[cfg(unix)]
    #[test]
    fn test_generated_token_is_owner_readable_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();

        generate_and_save_token_in(dir.path()).unwrap();

        let mode = std::fs::metadata(dir.path().join("mcp-token"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn a_new_token_replaces_the_file_and_never_has_a_wide_mode() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp-token");
        std::fs::write(&path, "old_token").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let old = dir.path().join("old");
        std::fs::hard_link(&path, &old).unwrap();

        let token = generate_and_save_token_in(dir.path()).unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), token);
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "old_token");
        let metadata = std::fs::metadata(&path).unwrap();
        assert_ne!(metadata.ino(), std::fs::metadata(&old).unwrap().ino());
        assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    }
}
