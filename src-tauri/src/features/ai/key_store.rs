use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio::sync::Semaphore;
use tokio::task::spawn_blocking;

#[cfg(test)]
use crate::tests::fake_key_store as store;

#[cfg(not(test))]
mod store {
    use keyring::{Entry, Result};

    const SERVICE: &str = "carbide";

    pub fn read(provider_id: &str) -> Result<String> {
        Entry::new(SERVICE, provider_id)?.get_password()
    }

    pub fn write(provider_id: &str, key: &str) -> Result<()> {
        Entry::new(SERVICE, provider_id)?.set_password(key)
    }

    pub fn delete(provider_id: &str) -> Result<()> {
        Entry::new(SERVICE, provider_id)?.delete_credential()
    }
}

const HINT_CHARS: usize = 4;
const MIN_CHARS_FOR_HINT: usize = 12;
const ANSWER_LIMIT: Duration = if cfg!(test) {
    Duration::from_millis(600)
} else {
    Duration::from_secs(10)
};
/// A call that the store never answers keeps its thread, so the number of
/// calls has a limit.
const MAX_OPEN_CALLS: usize = if cfg!(test) { 64 } else { 4 };
static OPEN_CALLS: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(MAX_OPEN_CALLS)));

async fn call_store<T: Send + 'static>(
    call: impl FnOnce() -> keyring::Result<T> + Send + 'static,
) -> Result<Option<T>, String> {
    call_within(OPEN_CALLS.clone(), ANSWER_LIMIT, call)
        .await
        .map_err(|cause| format!("Keychain unavailable: {cause}"))
}

/// Gives `None` when the store has no key.
async fn call_within<T: Send + 'static>(
    open_calls: Arc<Semaphore>,
    limit: Duration,
    call: impl FnOnce() -> keyring::Result<T> + Send + 'static,
) -> Result<Option<T>, String> {
    let answer = async {
        let slot = open_calls.acquire_owned().await.map_err(|e| e.to_string())?;
        spawn_blocking(move || {
            let _slot = slot;
            call()
        })
        .await
        .map_err(|e| e.to_string())
    };
    match tokio::time::timeout(limit, answer).await {
        Err(_) => Err(format!(
            "it did not answer in {limit:?}. Unlock it, then try again."
        )),
        Ok(answer) => match answer? {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        },
    }
}

async fn stored_key(provider_id: &str) -> Result<Option<String>, String> {
    let provider_id = provider_id.to_string();
    let key = call_store(move || store::read(&provider_id)).await?;
    Ok(key.filter(|key| !key.is_empty()))
}

/// The key of one run. A run goes on when the store fails, because a provider
/// can need no key. `store_failure` then explains a request that fails.
#[derive(Debug, Default)]
pub struct RunKey {
    pub token: Option<String>,
    store_failure: Option<String>,
}

impl RunKey {
    fn new(
        stored: Result<Option<String>, String>,
        env: impl Fn(&str) -> Option<String>,
        api_key_env: Option<&str>,
    ) -> Self {
        let (stored, failure) = match stored {
            Ok(key) => (key, None),
            Err(failure) => (None, Some(failure)),
        };
        let token = stored
            .filter(|key| !key.is_empty())
            .or_else(|| env(api_key_env?).filter(|key| !key.is_empty()));
        let store_failure = failure.map(|failure| match api_key_env {
            Some(name) if token.is_some() => {
                format!("{failure} The request used the key from {name}.")
            }
            _ => format!("{failure} The request used no API key."),
        });
        Self { token, store_failure }
    }

    pub fn authorize(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    /// `ai_error_messages.ts` reads the last line, so the failure stays on one line.
    pub fn explain(&self, error: String) -> String {
        match &self.store_failure {
            Some(failure) => format!("{error}\n{}", failure.replace('\n', " ")),
            None => error,
        }
    }
}

pub async fn resolve_api_key(provider_id: &str, api_key_env: Option<&str>) -> RunKey {
    let stored = stored_key(provider_id).await;
    RunKey::new(stored, |name| std::env::var(name).ok(), api_key_env)
}

fn key_hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    let hidden = if chars.len() < MIN_CHARS_FOR_HINT {
        chars.len()
    } else {
        chars.len() - HINT_CHARS
    };
    format!("••••{}", chars[hidden..].iter().collect::<String>())
}

#[tauri::command]
#[specta::specta]
pub async fn ai_set_api_key(provider_id: String, key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("API key is empty".to_string());
    }
    call_store(move || store::write(&provider_id, &key)).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn ai_delete_api_key(provider_id: String) -> Result<(), String> {
    call_store(move || store::delete(&provider_id)).await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn ai_has_api_key(provider_id: String) -> Result<Option<String>, String> {
    Ok(stored_key(&provider_id).await?.map(|key| key_hint(&key)))
}

#[cfg(test)]
mod tests {
    use super::{call_within, key_hint, RunKey};
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::Semaphore;

    fn env_key(name: &str) -> Option<String> {
        (name == "MY_KEY").then(|| "env-key".to_string())
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    fn token(
        stored: Option<&str>,
        env: impl Fn(&str) -> Option<String>,
        api_key_env: Option<&str>,
    ) -> Option<String> {
        RunKey::new(Ok(stored.map(str::to_string)), env, api_key_env).token
    }

    #[test]
    fn keychain_hit_beats_env() {
        assert_eq!(token(Some("kc-key"), env_key, Some("MY_KEY")), Some("kc-key".into()));
    }

    #[test]
    fn empty_keychain_falls_back_to_env() {
        assert_eq!(token(None, env_key, Some("MY_KEY")), Some("env-key".into()));
    }

    #[test]
    fn empty_string_keychain_value_falls_back_to_env() {
        assert_eq!(token(Some(""), env_key, Some("MY_KEY")), Some("env-key".into()));
    }

    #[test]
    fn no_key_anywhere_is_none() {
        assert_eq!(token(None, no_env, Some("MY_KEY")), None);
    }

    #[test]
    fn missing_env_name_skips_env_lookup() {
        assert_eq!(token(None, |_| Some("env-key".into()), None), None);
    }

    #[test]
    fn empty_env_value_is_none() {
        assert_eq!(token(None, |_| Some(String::new()), Some("MY_KEY")), None);
    }

    #[test]
    fn a_store_failure_says_which_key_the_request_used_and_not_its_value() {
        let failed = || Err("Keychain unavailable: locked.\nTwice.".to_string());

        let with_env = RunKey::new(failed(), env_key, Some("MY_KEY"));
        assert_eq!(with_env.token, Some("env-key".into()));
        assert_eq!(
            with_env.explain("401".into()),
            "401\nKeychain unavailable: locked. Twice. The request used the key from MY_KEY."
        );

        let with_none = RunKey::new(failed(), no_env, Some("MY_KEY"));
        assert_eq!(
            with_none.explain("401".into()),
            "401\nKeychain unavailable: locked. Twice. The request used no API key."
        );
    }

    #[test]
    fn a_store_that_answers_adds_nothing_to_an_error() {
        let key = RunKey::new(Ok(None), no_env, None);
        assert_eq!(key.explain("401".into()), "401");
    }

    #[test]
    fn a_hint_clamps_short_keys() {
        assert_eq!(key_hint("abcdefghijkl"), "••••ijkl");
        assert_eq!(key_hint("abcdefghijk"), "••••");
        assert_eq!(key_hint(""), "••••");
    }

    #[tokio::test]
    async fn a_call_that_hangs_keeps_its_slot_until_the_store_answers() {
        let slots = Arc::new(Semaphore::new(1));
        let limit = Duration::from_millis(50);
        let (release, wait) = std::sync::mpsc::channel::<()>();

        let hung = call_within(slots.clone(), limit, move || {
            let _ = wait.recv();
            Ok(())
        });
        assert!(hung.await.unwrap_err().contains("did not answer"));
        let refused = call_within(slots.clone(), limit, || -> keyring::Result<()> {
            panic!("no slot is free")
        });
        assert!(refused.await.unwrap_err().contains("did not answer"));

        release.send(()).unwrap();
        let answered = call_within(slots, Duration::from_secs(5), || Ok(7)).await;
        assert_eq!(answered, Ok(Some(7)));
    }
}
