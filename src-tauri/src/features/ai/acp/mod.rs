pub mod agent_def;
pub mod policy;
pub mod session;
pub mod translate;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::features::ai::permissions::SessionPolicy;
use crate::features::ai::stream::AiMessage;

pub use agent_def::{resolve_acp_launch, AcpAgentSpec, AcpPresetId};
pub use session::{AcpSessionConfig, EventSink, SessionHandle, SessionLimits};
pub use translate::TurnTranslator;

use session::spawn_acp_session;

/// Sessions idle for longer than this are torn down by [`AcpSessionManager::reap_idle`]'s
/// usual caller; the duration is passed in so tests can drive it directly.
pub const DEFAULT_MAX_IDLE: Duration = Duration::from_secs(600);

/// The session id that the frontend stores with a chat and sends back. It names
/// the provider's own session, so a chat can be continued by a new process.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatSessionRef {
    pub chat_key: String,
    pub agent_id: String,
    pub provider_session_id: String,
}

impl ChatSessionRef {
    pub fn encode(&self) -> String {
        serde_json::json!(self).to_string()
    }

    fn decode(session_id: &str) -> Option<Self> {
        serde_json::from_str(session_id).ok()
    }
}

/// The key of the live process for a session id. An id that is not a
/// [`ChatSessionRef`] is its own key.
pub fn chat_key(session_id: &str) -> String {
    ChatSessionRef::decode(session_id)
        .map_or_else(|| session_id.to_string(), |found| found.chat_key)
}

/// The chats whose provider session could not continue. A chat stays here until
/// a turn of it works again, so it outlives the process that failed.
#[derive(Clone, Default)]
pub struct FailedResumes(Arc<Mutex<HashSet<String>>>);

impl FailedResumes {
    fn insert(&self, chat_key: &str) {
        self.0.lock().unwrap().insert(chat_key.to_string());
    }

    fn remove(&self, chat_key: &str) {
        self.0.lock().unwrap().remove(chat_key);
    }

    fn contains(&self, chat_key: &str) -> bool {
        self.0.lock().unwrap().contains(chat_key)
    }
}

/// What a new process needs to continue a chat.
#[derive(Default)]
pub struct EarlierContext {
    /// Set only when the same agent made the session.
    pub provider_session_id: Option<String>,
    /// An agent already answered in this chat, so a new session loses context.
    pub had_agent_session: bool,
    pub history: Vec<AiMessage>,
    pub failed_resumes: FailedResumes,
}

impl EarlierContext {
    pub fn new(session_id: Option<&str>, agent_id: &str, history: Vec<AiMessage>) -> Self {
        Self {
            provider_session_id: session_id
                .and_then(ChatSessionRef::decode)
                .filter(|found| found.agent_id == agent_id)
                .map(|found| found.provider_session_id),
            had_agent_session: session_id.is_some(),
            history,
            failed_resumes: FailedResumes::default(),
        }
    }
}

/// Runs when a session is retired on any path — this is where the scoped MCP
/// token minted for the process gets revoked, so token lifetime is owned by
/// the same thing that owns process lifetime.
type RetireHook = Box<dyn FnOnce() + Send>;

struct ManagedSession {
    handle: SessionHandle,
    agent_fingerprint: String,
    vault_path: String,
    /// The live consent cell the running process reads. Held here so its
    /// lifetime IS the session's — retiring the session drops it, and no
    /// separate table can fall out of step with which policy is live.
    policy: Arc<SessionPolicy>,
    on_retire: Option<RetireHook>,
}

impl ManagedSession {
    /// The live handle and its policy, only when this is the same agent under
    /// the same grant against the same vault.
    fn reuse(
        &self,
        agent_fingerprint: &str,
        vault_path: &str,
    ) -> Option<(SessionHandle, Arc<SessionPolicy>)> {
        if self.agent_fingerprint != agent_fingerprint
            || self.vault_path != vault_path
            || !self.handle.is_alive()
        {
            return None;
        }
        self.handle.touch();
        Some((self.handle.clone(), self.policy.clone()))
    }
}

fn retire(mut session: ManagedSession) {
    session.handle.shutdown();
    if let Some(hook) = session.on_retire.take() {
        hook();
    }
}

/// Live ACP agent processes, one per Carbide chat session.
#[derive(Default)]
pub struct AcpSessionManager {
    sessions: Mutex<HashMap<String, ManagedSession>>,
    failed_resumes: FailedResumes,
}

impl AcpSessionManager {
    /// The cheap path for follow-up turns: returns the live handle only when
    /// it is the same agent under the same grant against the same vault, so
    /// callers can skip launch resolution, token minting and catalog work
    /// entirely. The fingerprint covers the surface's tool scope, which the
    /// scoped token is minted against; consent is not in it, because it lives
    /// in the cell returned alongside the handle — which is exactly what lets
    /// it be flipped without retiring the process.
    pub fn get_matching(
        &self,
        chat_session_id: &str,
        agent_fingerprint: &str,
        vault_path: &str,
    ) -> Option<(SessionHandle, Arc<SessionPolicy>)> {
        let sessions = self.sessions.lock().unwrap();
        sessions
            .get(chat_session_id)?
            .reuse(agent_fingerprint, vault_path)
    }

    /// The cell a mid-conversation flip is addressed to.
    pub fn policy(&self, session_id: &str) -> Option<Arc<SessionPolicy>> {
        Some(self.sessions.lock().unwrap().get(&chat_key(session_id))?.policy.clone())
    }

    /// Reuses the running agent for this chat only when it is the same agent
    /// against the same vault under the same grant; anything else is a
    /// different conversation as far as the agent is concerned, so the old
    /// process is retired first.
    /// Returns the policy alongside the handle so the caller always ends up
    /// holding the cell the *returned* session actually reads — on the reuse
    /// branch that is the existing session's, not the one just built for a
    /// spawn that did not happen.
    pub fn get_or_spawn(
        &self,
        chat_session_id: &str,
        agent_fingerprint: &str,
        mut config: AcpSessionConfig,
        on_retire: RetireHook,
    ) -> Result<(SessionHandle, Arc<SessionPolicy>), String> {
        let mut sessions = self.sessions.lock().unwrap();

        if let Some(existing) = sessions.get(chat_session_id) {
            if let Some(found) = existing.reuse(agent_fingerprint, &config.cwd) {
                on_retire();
                return Ok(found);
            }
            if let Some(stale) = sessions.remove(chat_session_id) {
                retire(stale);
            }
        }

        config.earlier.failed_resumes = self.failed_resumes.clone();
        let vault_path = config.cwd.clone();
        let policy = config.policy.clone();
        let handle = spawn_acp_session(config)?;
        sessions.insert(
            chat_session_id.to_string(),
            ManagedSession {
                handle: handle.clone(),
                agent_fingerprint: agent_fingerprint.to_string(),
                vault_path,
                policy: policy.clone(),
                on_retire: Some(on_retire),
            },
        );
        Ok((handle, policy))
    }

    pub fn remove(&self, chat_session_id: &str) {
        if let Some(session) = self.sessions.lock().unwrap().remove(chat_session_id) {
            retire(session);
        }
    }

    pub fn shutdown_all(&self) {
        for (_, session) in self.sessions.lock().unwrap().drain() {
            retire(session);
        }
    }

    /// Returns how many sessions were retired.
    pub fn reap_idle(&self, max_idle: Duration) -> usize {
        let mut sessions = self.sessions.lock().unwrap();
        let expired: Vec<String> = sessions
            .iter()
            .filter(|(_, session)| {
                session.handle.is_idle_longer_than(max_idle) || !session.handle.is_alive()
            })
            .map(|(id, _)| id.clone())
            .collect();

        for id in &expired {
            if let Some(session) = sessions.remove(id) {
                retire(session);
            }
        }
        expired.len()
    }
}
