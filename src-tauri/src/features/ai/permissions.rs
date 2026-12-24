use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use tokio::sync::oneshot;

use crate::features::ai::agent_stream::{
    AgentEvent, PermissionOptionKind, PermissionOptionSpec, ToolKind,
};

use super::harness::{strip_mcp_prefix, MCP_TOOL_PREFIX};
use super::native_agent::NATIVE_AGENT_ID;
use super::permission_store::{
    default_store_dir, random_hex_id, Grant, GrantScope, GrantStore, GrantTool,
};
use super::tool_paths::{has_wildcard, is_absolute, ToolTarget, VaultRoot};

/// How long a parked request may wait for the user before the engine gives up
/// on it and answers Timeout.
pub const PERMISSION_TIMEOUT: Duration = Duration::from_secs(600);

/// An unconsumed ticket is one the harness asked for and never called; the cap
/// bounds that leak without needing to expire them on a timer.
const MAX_TICKETS: usize = 16;

/// The live permission axis for one assistant session. Shared rather than
/// cloned into a run, so flipping `auto_approve` mid-run is observed by the
/// next tool call on every path that gates one.
#[derive(Default)]
pub struct SessionPolicy {
    auto_approve: AtomicBool,
    /// Single-use approvals for Carbide's own MCP tools. A harness asks over
    /// ACP and then calls over HTTP — two gates on one intention — and the
    /// ticket is what carries the first gate's answer to the second, so the
    /// user is never asked twice and never approves a call that is then
    /// refused. It holds the arguments of the approved call, so it does not
    /// pay for the same tool on a different note.
    tickets: Mutex<VecDeque<Ticket>>,
    /// Request ids this session has parked, so turning auto-approve on answers
    /// exactly its own prompts and no other session's.
    parked: Mutex<Vec<String>>,
}

impl SessionPolicy {
    /// Terminal handoff and the CLI run under the user's own hands, with no
    /// session to flip; they carry a policy that is on and stays on.
    pub fn always_on() -> Self {
        Self {
            auto_approve: AtomicBool::new(true),
            ..Self::default()
        }
    }

    pub fn auto_approve(&self) -> bool {
        self.auto_approve.load(Ordering::Relaxed)
    }

    pub fn set_auto_approve(&self, enabled: bool) {
        self.auto_approve.store(enabled, Ordering::Relaxed);
    }

    /// Records that an approval was produced for `spec`, so the HTTP dispatch
    /// layer can spend it instead of asking again. With consent already
    /// granted the HTTP gate short-circuits ahead of the ticket check, so a
    /// ticket minted then could never be read.
    pub fn grant_for(&self, spec: &PermissionRequestSpec) {
        if self.auto_approve() {
            return;
        }
        if let Some(name) = spec.ticket_tool() {
            self.grant_ticket(name, spec.arguments.as_ref());
        }
    }

    pub fn grant_ticket(&self, name: &str, arguments: Option<&Value>) {
        let mut tickets = self.lock_tickets();
        if tickets.len() == MAX_TICKETS {
            tickets.pop_front();
        }
        tickets.push_back(Ticket {
            name: name.to_string(),
            arguments: arguments.cloned(),
        });
    }

    /// `leaves_vault` is true for a call that names another vault. Only a ticket
    /// that states the arguments pays for it, because the user saw the vault.
    pub fn consume_ticket(
        &self,
        name: &str,
        arguments: Option<&Value>,
        leaves_vault: bool,
    ) -> bool {
        let no_arguments = json!({});
        let arguments = arguments.filter(|a| !a.is_null()).unwrap_or(&no_arguments);
        let mut tickets = self.lock_tickets();
        let find = |stated: Option<&Value>| {
            tickets
                .iter()
                .position(|ticket| ticket.name == name && ticket.arguments.as_ref() == stated)
        };
        let paid = find(Some(arguments)).or_else(|| find(None).filter(|_| !leaves_vault));
        match paid {
            Some(index) => {
                tickets.remove(index);
                true
            }
            None => false,
        }
    }

    pub fn park(&self, request_id: String) {
        self.lock_parked().push(request_id);
    }

    pub fn unpark(&self, request_id: &str) {
        self.lock_parked().retain(|id| id != request_id);
    }

    /// Empties the list: every caller here is answering the prompts, so
    /// leaving them listed would let a second flip answer them again.
    pub fn take_parked(&self) -> Vec<String> {
        self.lock_parked().drain(..).collect()
    }

    fn parked(&self) -> Vec<String> {
        self.lock_parked().clone()
    }

    fn lock_tickets(&self) -> MutexGuard<'_, VecDeque<Ticket>> {
        self.tickets.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_parked(&self) -> MutexGuard<'_, Vec<String>> {
        self.parked.lock().unwrap_or_else(|e| e.into_inner())
    }
}

struct Ticket {
    name: String,
    /// `None` when the agent asked and did not state the input. The ticket then
    /// pays for one call with any arguments, or the approved call is refused.
    arguments: Option<Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PermissionRequestSpec {
    pub agent_id: String,
    pub tool_call_id: Option<String>,
    pub name: String,
    pub kind: ToolKind,
    pub input_summary: String,
    /// The full input of the call, when the agent states it.
    pub arguments: Option<Value>,
    pub paths: Vec<String>,
    pub target: ToolTarget,
    pub vault: VaultRoot,
    pub mutating: bool,
    /// Already gated elsewhere — prompting would ask twice for one call. The
    /// caller decides this; the engine only honours it.
    pub pre_authorized: bool,
    pub options: Vec<PermissionOptionSpec>,
}

impl PermissionRequestSpec {
    pub fn to_event(&self, request_id: String) -> AgentEvent {
        AgentEvent::PermissionRequest {
            request_id,
            tool_call_id: self.tool_call_id.clone(),
            name: self.name.clone(),
            kind: self.kind,
            input_summary: self.input_summary.clone(),
            paths: self.paths.clone(),
            mutating: self.mutating,
            options: self.offered_options(),
        }
    }

    /// The options with "always" stating what it stores. It is withheld when
    /// there is no scope to state.
    fn offered_options(&self) -> Vec<PermissionOptionSpec> {
        if self.is_plan() {
            return self.options.clone();
        }
        let label = if self.only_yes_is_always() {
            Some("Allow".to_string())
        } else {
            self.grant_scope()
                .map(|scope| format!("Always allow {}", scope.describe(self.vault.path())))
        };
        self.options
            .iter()
            .filter_map(|option| {
                if option.kind != PermissionOptionKind::AllowAlways {
                    return Some(option.clone());
                }
                Some(PermissionOptionSpec {
                    label: label.clone()?,
                    ..option.clone()
                })
            })
            .collect()
    }

    /// The agent then keeps the permission by its own rule, whatever scope
    /// Carbide would state, so Carbide states none and records none.
    fn only_yes_is_always(&self) -> bool {
        select_allow(&self.options)
            .is_some_and(|option| option.kind == PermissionOptionKind::AllowAlways)
    }

    fn allow_once_option(&self) -> Option<&PermissionOptionSpec> {
        self.options
            .iter()
            .find(|option| option.kind == PermissionOptionKind::AllowOnce)
    }

    /// The option id the agent gets. An agent answered with its own "always"
    /// adds a rule of its own, wider than the scope Carbide showed, and stops
    /// asking. Carbide keeps the standing grant and tells the agent "once".
    fn answer_id(&self, option_id: &str, kind: PermissionOptionKind) -> String {
        if kind != PermissionOptionKind::AllowAlways || self.grant_scope().is_none() {
            return option_id.to_string();
        }
        self.allow_once_option()
            .map_or(option_id, |option| option.option_id.as_str())
            .to_string()
    }

    /// The narrowest standing grant that would answer this call, or `None`
    /// when nothing Carbide can see bounds it.
    pub fn grant_scope(&self) -> Option<GrantScope> {
        if self.names_another_vault() || self.reads_beyond_its_paths() {
            return None;
        }
        match self.kind {
            ToolKind::Execute if self.target.command.is_some() => self.command_scope(),
            ToolKind::Execute if !self.is_carbide_tool() => None,
            ToolKind::Fetch => self.web_scope(),
            ToolKind::Read | ToolKind::Search if self.reaches_web() && self.target.url.is_some() => {
                self.web_scope()
            }
            ToolKind::SwitchMode | ToolKind::Think => None,
            _ if self.paths.is_empty() => {
                is_tool_name(&self.name).then(|| GrantScope::Tool {
                    name: self.name.clone(),
                })
            }
            _ => Some(GrantScope::Folder {
                tool: self.grant_tool()?,
                path: self.common_folder()?,
            }),
        }
    }

    /// A folder that is stated but cannot be resolved gives no scope: a grant
    /// that dropped it would say "any folder" about a call that named one.
    fn command_scope(&self) -> Option<GrantScope> {
        let dir = match &self.target.command_dir {
            Some(dir) => Some(self.vault.resolve(dir)?),
            None => None,
        };
        Some(GrantScope::Command {
            command: self.target.command.clone()?,
            dir,
            inputs: self.target.command_inputs.clone(),
        })
    }

    fn web_scope(&self) -> Option<GrantScope> {
        match &self.target.url {
            Some(url) => web_host(url).map(|host| GrantScope::Host { host }),
            None => self.target.searches_web.then_some(GrantScope::WebSearch),
        }
    }

    fn grant_tool(&self) -> Option<GrantTool> {
        if is_tool_name(&self.name) {
            return Some(GrantTool::Named(self.name.clone()));
        }
        matches!(
            self.kind,
            ToolKind::Read | ToolKind::Search | ToolKind::Edit | ToolKind::Delete | ToolKind::Move
        )
        .then_some(GrantTool::Kind(self.kind))
    }

    /// The deepest folder that holds every path of the call. A folder that
    /// contains the vault is no limit, so it is not offered as one.
    fn common_folder(&self) -> Option<PathBuf> {
        let mut common: Option<PathBuf> = None;
        for path in &self.paths {
            let resolved = self.vault.resolve(path)?;
            let is_ambiguous = self
                .below_start_dirs(path)
                .any(|other| self.vault.resolve(&other).as_ref() != Some(&resolved));
            if is_ambiguous {
                return None;
            }
            let folder = resolved.parent()?;
            common = Some(match common {
                None => folder.to_path_buf(),
                Some(acc) => common_prefix(&acc, folder),
            });
        }
        let vault = self.vault.path();
        common.filter(|folder| folder == vault || !vault.starts_with(folder))
    }

    /// An address or a search text can carry vault text out. A search that
    /// names a path is a file search, and Carbide's own searches are local.
    fn reaches_web(&self) -> bool {
        !self.is_carbide_tool()
            && (self.target.url.is_some() || (self.target.searches_web && self.paths.is_empty()))
    }

    fn stays_in_vault(&self) -> bool {
        if self.names_another_vault() || self.reads_beyond_its_paths() {
            return false;
        }
        if self.paths.is_empty() {
            // Without a pattern, nothing shows that the search is for files.
            return self.is_carbide_tool()
                || (self.kind == ToolKind::Search && self.target.pattern.is_some());
        }
        self.paths.iter().all(|path| self.vault.contains(path))
    }

    /// Whether a read or a search has an input that can reach further than the
    /// paths of the call show. No folder that Carbide could state bounds it.
    fn reads_beyond_its_paths(&self) -> bool {
        matches!(self.kind, ToolKind::Read | ToolKind::Search)
            && (self.pattern_leaves_its_folder()
                || (!self.is_carbide_tool()
                    && (self.exceeds_its_label() || self.names_a_place_outside())))
    }

    fn exceeds_its_label(&self) -> bool {
        match self.kind {
            ToolKind::Read => self.target.exceeds_read,
            ToolKind::Search => self.target.exceeds_search,
            ToolKind::Think => self.target.exceeds_think,
            _ => false,
        }
    }

    /// The text that a text search or a web search looks for is not a path.
    fn names_a_place_outside(&self) -> bool {
        let query = self
            .target
            .query
            .as_ref()
            .filter(|_| !self.reaches_web() && !is_text_search(&self.name));
        self.target
            .texts
            .iter()
            .chain(query)
            .chain(&self.paths)
            .any(|text| {
                let is_path = self.paths.contains(text);
                if has_wildcard(text) && !is_path {
                    return !self.bounds_pattern(text);
                }
                (!is_path && !self.vault.contains(text))
                    || self
                        .below_start_dirs(text)
                        .any(|path| !self.vault.contains(&path))
            })
    }

    /// The places that a relative path names if the tool starts in a folder of
    /// the call and not in the vault.
    fn below_start_dirs<'a>(&'a self, path: &'a str) -> impl Iterator<Item = String> + 'a {
        self.target
            .start_dirs
            .iter()
            .filter(move |dir| !is_absolute(path) && *dir != path)
            .map(move |dir| Path::new(dir).join(path).to_string_lossy().into_owned())
    }

    /// A file pattern can name a place of its own, such as `/etc/*`, whatever
    /// path stands next to it. The pattern of a text search is not a path.
    fn pattern_leaves_its_folder(&self) -> bool {
        !is_text_search(&self.name)
            && self
                .target
                .pattern
                .as_ref()
                .is_some_and(|pattern| !self.bounds_pattern(pattern))
    }

    /// A relative pattern starts in the folder of the call, which can stand in
    /// any input.
    fn bounds_pattern(&self, pattern: &str) -> bool {
        let folders = self
            .target
            .texts
            .iter()
            .filter(|text| !is_absolute(pattern) && !has_wildcard(text));
        (!self.paths.is_empty() || self.vault.bounds_pattern(None, pattern))
            && self.paths.iter().chain(folders).all(|dir| {
                self.vault.bounds_pattern(Some(dir), pattern)
                    && self
                        .below_start_dirs(dir)
                        .all(|dir| self.vault.bounds_pattern(Some(&dir), pattern))
            })
    }

    /// An agent asks to leave its plan mode with a mode switch.
    fn is_plan(&self) -> bool {
        self.kind == ToolKind::SwitchMode
    }

    /// Carbide's tools take a vault id, so a session can reach another vault.
    fn names_another_vault(&self) -> bool {
        self.is_carbide_tool() && self.has_other_vault_id()
    }

    fn has_other_vault_id(&self) -> bool {
        self.target
            .vault_id
            .as_deref()
            .is_some_and(|id| id != self.vault.id())
    }

    /// The Carbide tool that the HTTP gate stops until it finds a ticket: one
    /// that changes notes, or a call to another vault. Some agents state a read
    /// tool by its bare name.
    fn ticket_tool(&self) -> Option<&str> {
        if self.has_other_vault_id() {
            return Some(strip_mcp_prefix(&self.name));
        }
        self.name
            .strip_prefix(MCP_TOOL_PREFIX)
            .filter(|_| self.mutating)
    }

    fn is_carbide_tool(&self) -> bool {
        self.agent_id == NATIVE_AGENT_ID || self.name.starts_with(MCP_TOOL_PREFIX)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Evaluation {
    Allow,
    Prompt,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParkedDecision {
    Selected {
        option_id: String,
        kind: PermissionOptionKind,
        /// True when the answer came from auto-approve being switched on
        /// rather than from the user picking this option. The transcript
        /// reports the two differently.
        auto: bool,
    },
    Cancelled,
}

/// How a parked request ended, from the waiting caller's point of view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParkOutcome {
    Selected {
        option_id: String,
        kind: PermissionOptionKind,
        auto: bool,
    },
    Cancelled,
    Timeout,
}

struct Pending {
    spec: PermissionRequestSpec,
    responder: oneshot::Sender<ParkedDecision>,
}

pub struct PermissionEngine {
    store: Mutex<GrantStore>,
    pending: Mutex<HashMap<String, Pending>>,
}

impl Default for PermissionEngine {
    fn default() -> Self {
        Self::new(&default_store_dir())
    }
}

impl PermissionEngine {
    pub fn new(store_dir: &Path) -> Self {
        Self {
            store: Mutex::new(GrantStore::load(store_dir)),
            pending: Mutex::new(HashMap::new()),
        }
    }

    pub fn evaluate(&self, policy: &SessionPolicy, spec: &PermissionRequestSpec) -> Evaluation {
        if spec.pre_authorized {
            return Evaluation::Allow;
        }

        // A plan is a decision about the work, not a permission for one call.
        if spec.is_plan() {
            return Evaluation::Prompt;
        }

        // Above the grant store deliberately: a standing grant can only widen
        // an answer that is already Allow, so consulting it would be a lock
        // and a scan whose result is thrown away on every call of the session.
        if policy.auto_approve() {
            return Evaluation::Allow;
        }

        if spec.grant_scope().is_some_and(|scope| {
            self.store()
                .has_grant(&spec.agent_id, spec.vault.path(), &scope)
        }) {
            return Evaluation::Allow;
        }

        preset_decision(policy, spec)
    }

    /// Asks the user, on behalf of the session that `policy` belongs to. The
    /// request is parked before this returns, in the engine first: a flip of
    /// auto-approve takes the ids off the policy and answers them in the engine.
    /// A flip that ran before the park is seen by the check after it.
    pub fn ask(
        self: &Arc<Self>,
        policy: &Arc<SessionPolicy>,
        request_id: String,
        spec: PermissionRequestSpec,
    ) -> impl Future<Output = ParkOutcome> + Send + 'static {
        let decision = self.await_decision(request_id.clone(), spec);
        policy.park(request_id.clone());
        if policy.auto_approve() {
            self.resolve_auto(&request_id);
        }
        let policy = policy.clone();
        async move {
            let outcome = decision.await;
            policy.unpark(&request_id);
            outcome
        }
    }

    /// Parks the request and owns the whole wait: the timer, the empty-option
    /// normalisation, and — through the guard — removing the pending entry on
    /// every exit, including the future being dropped by a session teardown.
    pub fn await_decision(
        self: &Arc<Self>,
        request_id: String,
        spec: PermissionRequestSpec,
    ) -> impl Future<Output = ParkOutcome> + Send + 'static {
        let receiver = self.park(request_id.clone(), spec);
        let guard = PendingGuard {
            engine: self.clone(),
            request_id,
        };
        async move {
            let _guard = guard;
            wait_for_decision(receiver).await
        }
    }

    pub fn park(
        &self,
        request_id: String,
        spec: PermissionRequestSpec,
    ) -> oneshot::Receiver<ParkedDecision> {
        let (responder, receiver) = oneshot::channel();
        self.pending()
            .insert(request_id, Pending { spec, responder });
        receiver
    }

    /// Returns false when nothing was waiting on `request_id` — an unknown id,
    /// or one whose caller already gave up and dropped its receiver.
    pub fn resolve(
        &self,
        request_id: &str,
        option_id: &str,
        option_kind: PermissionOptionKind,
    ) -> bool {
        let Some(pending) = self.pending().remove(request_id) else {
            return false;
        };

        let delivered = pending
            .responder
            .send(ParkedDecision::Selected {
                option_id: pending.spec.answer_id(option_id, option_kind),
                kind: option_kind,
                auto: false,
            })
            .is_ok();

        if delivered {
            self.record_choice(&pending.spec, option_kind);
        }
        delivered
    }

    /// Answers a parked request with the mildest allow it was offered — this
    /// is auto-approve being switched on while the user left a prompt
    /// standing. No grant is recorded: the session-wide flip is the consent,
    /// and persisting it as a standing grant would outlive the session.
    ///
    /// Returns the spec so the caller can settle its own bookkeeping (an ACP
    /// session mints a ticket for a Carbide MCP call here). A plan stays
    /// parked: only the user answers it.
    pub fn resolve_auto(&self, request_id: &str) -> Option<PermissionRequestSpec> {
        let pending = {
            let mut pending = self.pending();
            if pending.get(request_id)?.spec.is_plan() {
                return None;
            }
            pending.remove(request_id)?
        };
        // No allow on offer is the same dead end `auto_answer` hits: there is
        // nothing to say yes with, so the call is cancelled rather than
        // silently left parked.
        let decision = match select_allow(&pending.spec.options) {
            Some(option) => ParkedDecision::Selected {
                option_id: option.option_id.clone(),
                kind: option.kind,
                auto: true,
            },
            None => ParkedDecision::Cancelled,
        };
        pending.responder.send(decision).ok()?;
        Some(pending.spec)
    }

    /// Answers the prompts that a session left parked when its auto-approve is
    /// switched on. A plan stays listed, so a stopped turn can still cancel it.
    pub fn resolve_parked(&self, policy: &SessionPolicy) {
        for request_id in policy.parked() {
            if let Some(spec) = self.resolve_auto(&request_id) {
                policy.unpark(&request_id);
                policy.grant_for(&spec);
            }
        }
    }

    /// Unblocks one parked prompt as Cancelled — the session that owns the
    /// request calls this when its turn is aborted, without disturbing other
    /// sessions' pending prompts.
    pub fn cancel(&self, request_id: &str) -> bool {
        let Some(pending) = self.pending().remove(request_id) else {
            return false;
        };
        pending.responder.send(ParkedDecision::Cancelled).is_ok()
    }

    pub fn record_choice(&self, spec: &PermissionRequestSpec, kind: PermissionOptionKind) {
        if kind != PermissionOptionKind::AllowAlways || spec.only_yes_is_always() {
            return;
        }
        let Some(scope) = spec.grant_scope() else {
            return;
        };

        let write = {
            let mut store = self.store();
            store.insert_grant(&spec.agent_id, spec.vault.path(), scope);
            store.pending_write()
        };

        match write {
            Ok(write) => write.schedule(),
            Err(e) => log::warn!("Failed to persist permission grant for {}: {e}", spec.name),
        }
    }

    pub fn grants(&self) -> Vec<Grant> {
        self.store().grants()
    }

    pub fn revoke(&self, id: &str) -> Result<(), String> {
        self.store().revoke(id)
    }

    /// Both guards recover from poisoning: a panic while holding them would
    /// otherwise wedge every later permission decision.
    fn store(&self) -> MutexGuard<'_, GrantStore> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn pending(&self) -> MutexGuard<'_, HashMap<String, Pending>> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner())
    }
}

async fn wait_for_decision(receiver: oneshot::Receiver<ParkedDecision>) -> ParkOutcome {
    match tokio::time::timeout(PERMISSION_TIMEOUT, receiver).await {
        // An empty option_id is the synthetic Deny for a prompt the agent
        // offered no reject option for; there is nothing to answer with.
        Ok(Ok(ParkedDecision::Selected {
            option_id,
            kind,
            auto,
        })) if !option_id.is_empty() => ParkOutcome::Selected {
            option_id,
            kind,
            auto,
        },
        Ok(Ok(_)) | Ok(Err(_)) => ParkOutcome::Cancelled,
        Err(_) => ParkOutcome::Timeout,
    }
}

struct PendingGuard {
    engine: Arc<PermissionEngine>,
    request_id: String,
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        self.engine.pending().remove(&self.request_id);
    }
}

/// Auto-approve covers every tool call, `Delete` and `Execute` included. Carving
/// those out would not be a safety floor — an approved `Execute` can delete
/// anything — and a switch labelled "auto-approve" that still interrupts is
/// the mislabelling this control exists to remove.
///
/// Below the flip, every kind is spelled out: a new one must fail to compile
/// rather than default to a permission.
fn preset_decision(policy: &SessionPolicy, spec: &PermissionRequestSpec) -> Evaluation {
    if policy.auto_approve() {
        return Evaluation::Allow;
    }
    if spec.reaches_web() {
        return Evaluation::Prompt;
    }
    match spec.kind {
        ToolKind::Think if !spec.exceeds_its_label() => Evaluation::Allow,
        ToolKind::Think => Evaluation::Prompt,
        ToolKind::Read | ToolKind::Search if spec.stays_in_vault() => Evaluation::Allow,
        // A fetch can carry vault text out in its address.
        ToolKind::Read | ToolKind::Search | ToolKind::Fetch => Evaluation::Prompt,
        ToolKind::Edit | ToolKind::Move | ToolKind::SwitchMode => Evaluation::Prompt,
        ToolKind::Delete | ToolKind::Execute | ToolKind::Other => Evaluation::Prompt,
    }
}

/// The option to answer an auto-allow with: the mildest grant on offer.
pub fn select_allow(options: &[PermissionOptionSpec]) -> Option<&PermissionOptionSpec> {
    [
        PermissionOptionKind::AllowOnce,
        PermissionOptionKind::AllowAlways,
    ]
    .iter()
    .find_map(|kind| options.iter().find(|option| option.kind == *kind))
}

pub fn option_kind_name(kind: PermissionOptionKind) -> &'static str {
    match kind {
        PermissionOptionKind::AllowOnce => "allow_once",
        PermissionOptionKind::AllowAlways => "allow_always",
        PermissionOptionKind::RejectOnce => "reject_once",
        PermissionOptionKind::RejectAlways => "reject_always",
    }
}

// Request identity is minted here, not borrowed from the tool call: an agent
// that re-asks for the same call must produce a distinct request, or the answer
// cannot be routed back to the right parked responder.
pub fn mint_request_id() -> String {
    format!("perm-{}", random_hex_id())
}

/// A stable tool name, as opposed to a title written for people.
fn is_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn is_text_search(name: &str) -> bool {
    let tool = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .next()
        .unwrap_or_default();
    ["grep", "rg", "ripgrep"]
        .iter()
        .any(|known| tool.eq_ignore_ascii_case(known))
}

fn web_host(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str().filter(|_| parsed.scheme().starts_with("http"))?;
    Some(match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

fn common_prefix(a: &Path, b: &Path) -> PathBuf {
    a.components()
        .zip(b.components())
        .take_while(|(x, y)| x == y)
        .map(|(x, _)| x.as_os_str())
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn agent_permission_decide(
    engine: State<'_, Arc<PermissionEngine>>,
    request_id: String,
    option_id: String,
    option_kind: PermissionOptionKind,
) -> Result<bool, String> {
    Ok(engine.resolve(&request_id, &option_id, option_kind))
}

#[tauri::command]
#[specta::specta]
pub async fn agent_permission_grants(
    engine: State<'_, Arc<PermissionEngine>>,
) -> Result<Vec<Grant>, String> {
    Ok(engine.grants())
}

#[tauri::command]
#[specta::specta]
pub async fn agent_permission_revoke(
    engine: State<'_, Arc<PermissionEngine>>,
    id: String,
) -> Result<(), String> {
    engine.revoke(&id)
}
