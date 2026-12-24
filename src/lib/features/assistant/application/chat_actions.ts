import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import type { ActionRegistrationInput } from "$lib/app";
import { ACTION_IDS } from "$lib/app";
import { error_message } from "$lib/shared/utils/error_message";
import { announce } from "$lib/shared/a11y/live_announcer.svelte";
import { collect_open_note_image_parts } from "$lib/features/ai";
import { agent_capability } from "$lib/features/ai";
import type { AiImagePart } from "$lib/features/ai";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type {
  AssistantChatMode,
  AssistantContextStats,
  AssistantTurnRun,
} from "$lib/features/assistant/types/session";
import { should_attach_open_note_images } from "$lib/features/assistant/domain/open_note_images";
import { paths_changed_by } from "$lib/features/assistant/domain/agent_file_ops";
import { agent_open_note_path } from "$lib/features/assistant/domain/agent_open_note";
import { provider_for_chat } from "$lib/features/assistant/domain/chat_model";
import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";
import type { RestoredNote } from "$lib/features/assistant/domain/agent_note_sync";
import { should_autotitle } from "$lib/features/assistant";
import type { AssistantChatService } from "$lib/features/assistant/application/assistant_chat_service";
import { build_chat_query_input } from "$lib/features/assistant/application/chat_query_input";
import { ensure_assistant_session_loaded } from "$lib/features/assistant/application/assistant_sessions_load";
import type { AssistantSessionStore } from "$lib/features/assistant/state/assistant_session_store.svelte";
import type {
  AssistantChatStore,
  AssistantDocumentPort,
  AssistantKernelService,
  AssistantSessionService,
  RunHandle,
} from "$lib/features/assistant";
import {
  AgentRunner,
  type AgentCheckpointOutcome,
  type AgentNoteSnapshot,
} from "$lib/features/assistant/application/agent_runner";
import type { ProviderAvailability } from "$lib/features/assistant/types/run";
import type {
  AssistantPermissionPort,
  PermissionResponse,
} from "$lib/features/assistant/ports";
import {
  AgentProposalService,
  type AgentProposalLinks,
} from "$lib/features/assistant/application/agent_proposal_service";
import { sync_changed_notes as sync_notes } from "$lib/features/assistant/application/note_sync_actions";
import type { AssistantProposalStore } from "$lib/features/assistant";
import {
  is_same_permission,
  type DeletedChat,
} from "$lib/features/assistant/state/assistant_chat_store.svelte";
import type { Grant } from "$lib/generated/bindings";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("chat_actions");

const DELETE_UNDO_DURATION_MS = 10_000;

type ChatTurn = {
  readonly session_id: string;
  readonly op_key: string;
  readonly is_live: () => boolean;
  // Ties the run to the turn, so Stop reaches it. A run that starts after Stop,
  // or after its chat is gone, ends at once.
  readonly on_run_started: (handle: RunHandle) => void;
};

export type ChatTurnClaim = {
  // The vault of the chat, which is not the open one while the chats of the
  // next vault load.
  readonly vault_id: string | null;
  is_current(): boolean;
  // Gives the slot back when no turn starts, with the prompt that asked for it.
  // A rerun has no prompt to give back.
  refuse(prompt: string | null): void;
  // Starts the turn and moves the slot to the session that holds it, which the
  // prompt can create. A null prompt answers the last question again.
  begin(prompt: string | null, run: AssistantTurnRun): ChatTurn | null;
};

// Takes the chat's slot before the first await of a turn. A turn that takes it
// after the provider resolves lets a second submit pass the same check. Null
// when a turn already holds it.
export function claim_chat_turn(
  chat_store: AssistantChatStore,
  stores: Pick<ActionRegistrationInput["stores"], "op" | "vault">,
): ChatTurnClaim | null {
  const asked_in = chat_store.active_id;
  const vault_id = chat_store.store.vault_id ?? stores.vault.active_vault_id;
  const revision = chat_store.revision;
  const claimed_key = chat_op_key(asked_in);
  if (stores.op.is_pending(claimed_key)) return null;
  stores.op.start(claimed_key, Date.now());

  const refuse = (prompt: string | null) => {
    stores.op.reset(claimed_key);
    if (prompt !== null) {
      chat_store.return_prompt(prompt, { session_id: asked_in, vault_id });
    }
  };

  return {
    vault_id,
    // The open vault changes before its sessions load, and the revision only
    // changes after.
    is_current: () =>
      revision === chat_store.revision &&
      vault_id === stores.vault.active_vault_id,
    refuse,
    begin: (prompt, run) => {
      if (prompt !== null) chat_store.add_user_message(prompt, run);
      const session_id = chat_store.active_id;
      if (!session_id) {
        refuse(null);
        return null;
      }
      const op_key = chat_op_key(session_id);
      if (op_key !== claimed_key) {
        stores.op.reset(claimed_key);
        stores.op.start(op_key, Date.now());
      }
      const turn_id = chat_store.begin_turn(session_id);
      chat_store.start_loading(session_id);
      const is_live = () => chat_store.is_turn_live(session_id, turn_id);
      return {
        session_id,
        op_key,
        is_live,
        on_run_started: (handle) => {
          if (is_live()) chat_store.set_turn_run(session_id, handle.id);
          if (!is_live() || chat_store.is_stop_requested(session_id)) {
            handle.stop();
          }
        },
      };
    },
  };
}

export async function resolve_or_refuse<T>(
  claim: ChatTurnClaim,
  prompt: string | null,
  resolving: Promise<T>,
): Promise<T> {
  try {
    return await resolving;
  } catch (error) {
    claim.refuse(prompt);
    throw error;
  }
}

// Both open surfaces (sidebar rag.open, panel assistant.open_panel) prime the
// same store the same way: resolve a provider on first open. Consent is not
// primed — it starts off for every session and is only ever granted in the
// conversation it applies to.
export async function prime_chat_store(
  chat_store: AssistantChatStore,
  assistant_kernel: AssistantKernelService,
  settings: { ai_default_provider_id: string },
): Promise<void> {
  if (chat_store.provider_id) return;
  const provider = await assistant_kernel.resolve_provider(
    settings.ai_default_provider_id,
  );
  if (provider) chat_store.set_provider(provider.id);
}

function payload_field(payload: unknown, field: string): string {
  if (typeof payload === "string") return payload;
  return String((payload as Record<string, unknown>)?.[field] ?? "");
}

// A button passes a callback, because an action returns no result: a permission
// prompt must work again when its answer did not reach the agent, and a copy
// button says "Copied" only when the text reached the clipboard.
function call_if_function(callback: unknown) {
  if (typeof callback === "function") (callback as () => void)();
}

export function register_chat_actions(
  input: ActionRegistrationInput & {
    chat_store: AssistantChatStore;
    assistant_sessions: AssistantSessionStore;
    chat_service: AssistantChatService;
    session_service: AssistantSessionService;
    assistant_kernel: AssistantKernelService;
    permissions: AssistantPermissionPort;
    assistant_proposals: AssistantProposalStore;
    documents: AssistantDocumentPort;
    note_links: AgentProposalLinks;
  },
) {
  const {
    registry,
    stores,
    services,
    chat_store,
    assistant_sessions,
    chat_service,
    session_service,
    assistant_kernel,
    permissions,
    assistant_proposals,
    documents,
    note_links,
  } = input;

  const sync_changed_notes = (
    paths: string[],
    restored: readonly RestoredNote[],
  ) => sync_notes({ stores, services }, paths, restored);

  const agent_proposals = new AgentProposalService(
    services.git,
    {
      write_note: async (note_path, content, expected_mtime) => {
        await services.note.write_note_content(
          as_note_path(note_path),
          as_markdown_text(content),
          expected_mtime,
        );
      },
    },
    assistant_proposals,
    () => Date.now(),
    note_links,
    input.on_paths_moved,
  );

  // Disk, not the editor store: a note that has been through "Keep my changes"
  // carries a stored mtime of 0, which resolves to no guard at all.
  async function read_note_snapshot(
    note_path: string,
  ): Promise<AgentNoteSnapshot | null> {
    const vault_id = stores.vault.active_vault_id;
    if (!vault_id) return null;
    const doc = await services.note.read_note(
      vault_id,
      as_note_path(note_path),
    );
    return { mtime_ms: doc.meta.mtime_ms, markdown: String(doc.markdown) };
  }

  // A failed commit refreshes the git status first, so the store tells whether
  // an unfinished pull is the cause.
  async function create_agent_checkpoint(
    description: string,
  ): Promise<AgentCheckpointOutcome> {
    const outcome = await services.git.create_checkpoint(description);
    return outcome.status === "failed" && stores.git.pull_in_progress !== null
      ? { status: "pull_unfinished" }
      : outcome;
  }

  // False when no live run has that agent session, null when the call failed.
  async function push_auto_approve(
    agent_session_id: string,
    enabled: boolean,
  ): Promise<boolean | null> {
    try {
      return await permissions.set_auto_approve(agent_session_id, enabled);
    } catch (e) {
      toast_error("Couldn't change auto-approve for this agent run", e);
      return null;
    }
  }

  const agent_runner = new AgentRunner(
    assistant_kernel,
    chat_store,
    stores.vault,
    { create_checkpoint: create_agent_checkpoint },
    () => registry.execute(ACTION_IDS.folder_refresh_tree),
    sync_changed_notes,
    agent_proposals,
    read_note_snapshot,
    { proposals: assistant_proposals, ops: stores.op },
    push_auto_approve,
    () => [...stores.tab.conflicted_note_paths.values()].map(String),
  );

  function get_providers(): AiProviderConfig[] {
    return stores.ui.editor_settings.ai_providers;
  }

  // The sessions name their own vault: the open one changes before the next
  // vault's sessions replace these.
  function persist_session(
    id: string,
    vault_id: string | null = assistant_sessions.vault_id ??
      stores.vault.active_vault_id,
  ) {
    const session = assistant_sessions.get_loaded(id);
    if (!vault_id || !session) return;
    void session_service.save_session(vault_id, session);
  }

  function persist_open_session() {
    if (chat_store.active_id) persist_session(chat_store.active_id);
  }

  // The standing permission that the answer made, by the sentence that the user
  // clicked. The newest one is last in the list.
  async function record_standing_grant(request_id: string) {
    const label = chat_store.messages
      .flatMap((message) => message.tool_events ?? [])
      .find((event) => event.permission?.request_id === request_id)
      ?.permission?.options.find(
        (option) => option.kind === "allow_always",
      )?.label;
    if (label === undefined) return;
    try {
      const grant = (await permissions.grants()).findLast(
        ({ description }) => label === `Always allow ${description}`,
      );
      if (grant) chat_store.standing_grants.set(request_id, grant);
    } catch (e) {
      log.warn("Agent permission grants were not read", {
        error: error_message(e),
      });
    }
  }

  // Sessions hydrate as summary stubs; anything that reads or saves a body
  // goes through here first and stops when the body cannot be loaded.
  async function ensure_loaded(id: string): Promise<boolean> {
    const loaded = await ensure_assistant_session_loaded(
      assistant_sessions,
      session_service,
      id,
    );
    if (!loaded) toast.error("Could not load that chat session");
    return loaded;
  }

  registry.register({
    id: ACTION_IDS.rag_open,
    label: "Chat with Vault",
    execute: async () => {
      await prime_chat_store(
        chat_store,
        assistant_kernel,
        stores.ui.editor_settings,
      );
      stores.ui.show_view("assistant");
    },
  });

  function stop_turn(session_id: string | null) {
    const run_id = chat_store.request_stop(session_id);
    if (run_id !== null) assistant_kernel.stop(run_id);
    if (session_id !== null) agent_runner.stop_waiting(session_id);
  }

  // The mode the composer shows says nothing about the run in flight, so each
  // stop action ends the turn whatever its kind.
  function stop_open_turn() {
    stop_turn(chat_store.active_id);
  }

  function claim_turn(): ChatTurnClaim | null {
    return claim_chat_turn(chat_store, stores);
  }

  function settle_turn(session_id: string, vault_id: string | null) {
    chat_store.end_turn(session_id);
    persist_session(session_id, vault_id);
  }

  registry.register({
    id: ACTION_IDS.rag_stop,
    label: "Stop Vault Chat Reply",
    execute: stop_open_turn,
  });

  async function maybe_autotitle(
    provider: AiProviderConfig,
    session_id: string,
    vault_id: string | null,
  ) {
    const revision = chat_store.revision;
    const session = assistant_sessions.get(session_id);
    if (!session || !should_autotitle(session)) return;
    const replies = session.messages.filter(
      (m) => m.role === "assistant" && !m.notice && !m.stopped,
    );
    if (replies.length !== 1) return;
    const title = await session_service.generate_title(
      provider,
      session.messages,
    );
    if (title === null) return;
    if (revision !== chat_store.revision) return;
    const live = chat_store.sessions.find((s) => s.id === session_id);
    if (!live || !should_autotitle(live)) return;
    chat_store.rename_session(session_id, title, "generated");
    persist_session(session_id, vault_id);
  }

  function ensure_ai_enabled(): boolean {
    if (stores.ui.editor_settings.ai_enabled) return true;
    toast.info("AI Assistant is disabled in settings");
    return false;
  }

  function requested_provider_id(): string {
    return (
      chat_store.provider_id || stores.ui.editor_settings.ai_default_provider_id
    );
  }

  let last_provider_check = 0;

  async function check_provider(): Promise<ProviderAvailability> {
    last_provider_check += 1;
    const check_id = last_provider_check;
    chat_store.set_provider_check({ status: "checking" });
    const result = await assistant_kernel.check_provider(
      requested_provider_id(),
    );
    if (check_id === last_provider_check) chat_store.set_provider_check(result);
    return result;
  }

  registry.register({
    id: ACTION_IDS.rag_check_provider,
    label: "Check Vault Chat Provider",
    execute: async () => {
      await check_provider();
    },
  });

  async function resolve_ask_provider(): Promise<AiProviderConfig | null> {
    if (!ensure_ai_enabled()) return null;
    const provider = await assistant_kernel.resolve_provider(
      requested_provider_id(),
    );
    if (!provider) {
      const check = await check_provider();
      if (check.status === "missing") toast.error(check.reason);
      return null;
    }
    return provider_for_chat(provider, chat_store.model_choice);
  }

  // D4: a turn that was stopped or failed is not consent to send what waited.
  // A runner returns the chat of a turn that completed, or null, and the caller
  // continues the queue of that chat.
  async function run_ask(
    claim: ChatTurnClaim,
    question: string,
    reuse_last_user: boolean,
  ): Promise<string | null> {
    const typed = reuse_last_user ? null : question;
    const provider = await resolve_or_refuse(
      claim,
      typed,
      resolve_ask_provider(),
    );
    if (!provider || !claim.is_current()) {
      claim.refuse(typed);
      return null;
    }

    if (reuse_last_user) chat_store.drop_last_reply();
    const messages = [...chat_store.messages];
    const history = reuse_last_user
      ? messages.slice(
          0,
          messages.findLastIndex((m) => m.role === "user"),
        )
      : messages;
    const turn = claim.begin(typed, {
      kind: "ask",
    });
    if (!turn) return null;
    const { session_id, op_key, is_live } = turn;
    const { vault_id } = claim;
    const { scope, attached_document: attached } = chat_store;

    const open_note = stores.editor.open_note;
    const has_note_images =
      open_note !== null &&
      should_attach_open_note_images({
        question,
        scope,
        note_path: String(open_note.meta.path),
        note_title: String(open_note.meta.title),
      });
    const abandon = () => {
      stores.op.reset(op_key);
      return null;
    };

    let context_stats: AssistantContextStats | null = null;
    let run_started = false;
    // The service yields `done` only on a natural finish: a stopped run ends the
    // stream without it, and an errored one yields `error` instead.
    let completed = false;
    try {
      const image_parts: AiImagePart[] = has_note_images
        ? await collect_open_note_image_parts(input)
        : [];
      // The query searches the vault that is open when it starts.
      if (!is_live() || vault_id !== stores.vault.active_vault_id) {
        return abandon();
      }

      // The attachment resolves fresh from the open buffer at submit time
      // (snapshot chip, live content). A closed tab silently drops out of the
      // turn — the chip renders "(closed)" as the signal.
      const attachment = attached
        ? (documents.read_document(attached.path) ?? undefined)
        : undefined;

      let errored = false;
      const query_input = () =>
        build_chat_query_input({
          question,
          provider_config: provider,
          settings: stores.ui.editor_settings,
          history,
          scope,
          image_parts,
          ...(attachment ? { attachment } : {}),
          session_id,
          on_run_started: (handle) => {
            run_started = true;
            turn.on_run_started(handle);
          },
        });
      const events = chat_store.is_stop_requested(session_id)
        ? []
        : chat_service.query(query_input());
      for await (const event of events) {
        if (!is_live()) break;
        // Stopped while retrieval ran: leave before the service starts a run.
        if (!run_started && chat_store.is_stop_requested(session_id)) break;
        if (event.type === "generating") {
          chat_store.set_loading_stage("generating", session_id);
        } else if (event.type === "sources") {
          context_stats = event.stats;
          chat_store.set_pending_sources(event.sources, session_id);
        } else if (event.type === "text" || event.type === "reasoning") {
          if (!chat_store.is_streaming(session_id)) {
            chat_store.start_streaming(session_id);
            if (context_stats) {
              chat_store.set_streaming_context_stats(context_stats, session_id);
            }
          }
          if (event.type === "text") {
            chat_store.append_streaming_text(event.text, session_id);
          } else {
            chat_store.append_streaming_reasoning(event.text, session_id);
          }
        } else if (event.type === "citation") {
          chat_store.add_streaming_citation(event.citation, session_id);
        } else if (event.type === "error") {
          chat_store.fail_streaming(event.error, event.detail, session_id);
          stores.op.fail(op_key, event.error);
          errored = true;
        } else if (event.type === "done") {
          completed = true;
        }
      }
      if (!is_live()) return abandon();
      if (!errored) {
        if (completed) chat_store.finish_streaming(session_id);
        else chat_store.stop_streaming(session_id);
        stores.op.succeed(op_key);
      }
      if (completed) {
        announce("Vault chat reply ready");
        void maybe_autotitle(provider, session_id, vault_id);
      }
    } catch (err) {
      if (!is_live()) return abandon();
      const message = error_message(err);
      chat_store.fail_streaming(message, undefined, session_id);
      stores.op.fail(op_key, message);
    }
    const continues = completed && !chat_store.is_stop_requested(session_id);
    // persist failed turns too, so the exchange survives a reload
    settle_turn(session_id, vault_id);
    return continues ? session_id : null;
  }

  async function resolve_agent_run() {
    const provider = await resolve_ask_provider();
    if (!provider) return null;
    const capability = agent_capability(provider);
    if (!capability) {
      toast.error(`${provider.name} does not support agent mode`);
      return null;
    }
    return { provider, backend: capability.backend };
  }

  async function run_agent(
    claim: ChatTurnClaim,
    prompt: string,
    open_note: string | null,
    reuse_last_user: boolean,
  ): Promise<string | null> {
    const typed = reuse_last_user ? null : prompt;
    const run = await resolve_or_refuse(claim, typed, resolve_agent_run());
    if (!run || !claim.is_current()) {
      claim.refuse(typed);
      return null;
    }
    const { provider, backend } = run;

    const messages_before = chat_store.messages;
    const agent_session_before = chat_store.active?.agent_session_id;
    if (reuse_last_user) chat_store.drop_last_reply();
    const turn = claim.begin(typed, {
      kind: "agent",
      ...(open_note === null ? {} : { open_note }),
    });
    if (!turn) return null;
    const { session_id, op_key, is_live } = turn;
    const { vault_id } = claim;
    chat_store.set_loading_stage("generating", session_id);

    const result = await agent_runner
      .run_turn(provider, prompt, backend, is_live, open_note)
      .catch((err: unknown) => {
        const message = error_message(err);
        chat_store.fail_streaming(message, undefined, session_id);
        return { status: "error" as const, message };
      });
    if (!is_live()) {
      stores.op.reset(op_key);
      // Undo can bring a deleted chat back while its run still ends.
      persist_session(session_id, vault_id);
      return null;
    }
    if (result.status === "done") {
      stores.op.succeed(op_key);
      announce("Vault chat reply ready");
      void maybe_autotitle(provider, session_id, vault_id);
    } else if (result.status === "stopped") {
      stores.op.succeed(op_key);
    } else if (result.status === "refused") {
      stores.op.reset(op_key);
      toast.error(result.message);
      assistant_sessions.replace_messages(session_id, messages_before);
      assistant_sessions.patch_session(session_id, {
        agent_session_id: agent_session_before,
      });
      if (typed !== null) chat_store.restore_to_composer(typed, session_id);
    } else {
      stores.op.fail(op_key, result.message);
    }
    const continues =
      result.status === "done" && !chat_store.is_stop_requested(session_id);
    settle_turn(session_id, vault_id);
    return continues ? session_id : null;
  }

  function run_chat_turn(
    claim: ChatTurnClaim,
    question: string,
    run: { kind: AssistantChatMode; open_note: string | null },
    reuse_last_user: boolean,
  ): Promise<string | null> {
    return run.kind === "agent"
      ? run_agent(claim, question, run.open_note, reuse_last_user)
      : run_ask(claim, question, reuse_last_user);
  }

  function open_note_to_send(): string | null {
    if (chat_store.omit_open_note) return null;
    return agent_open_note_path(stores.editor.open_note, stores.tab.active_tab);
  }

  async function submit_prompt(
    prompt: string,
    open_note: string | null,
  ): Promise<string | null> {
    const claim = claim_turn();
    if (!claim) {
      chat_store.queue_prompt(prompt, open_note);
      return null;
    }
    const run = { kind: chat_store.mode, open_note };
    return await run_chat_turn(claim, prompt, run, false);
  }

  // Sends the waiting prompts of the open chat, one turn each, until one does not
  // complete or the user opens another chat.
  async function send_queued_prompts() {
    const { active_id } = chat_store;
    if (stores.op.is_pending(chat_op_key(active_id))) return;
    const next = chat_store.take_queued_prompt();
    if (next)
      await continue_queue(await submit_prompt(next.text, next.open_note));
  }

  async function continue_queue(completed_in: string | null) {
    if (completed_in === null || completed_in !== chat_store.active_id) return;
    await send_queued_prompts();
  }

  registry.register({
    id: ACTION_IDS.rag_ask,
    label: "Ask Vault Chat",
    execute: async (payload: unknown) => {
      const question = payload_field(payload, "question").trim();
      if (!question) return;
      await continue_queue(await submit_prompt(question, open_note_to_send()));
    },
  });

  registry.register({
    id: ACTION_IDS.rag_send_queued_prompts,
    label: "Send Queued Vault Chat Prompts",
    execute: send_queued_prompts,
  });

  registry.register({
    id: ACTION_IDS.rag_edit_queued_prompt,
    label: "Edit Queued Vault Chat Prompt",
    execute: (...args: unknown[]) => {
      if (typeof args[0] === "string") chat_store.edit_queued_prompt(args[0]);
    },
  });

  registry.register({
    id: ACTION_IDS.rag_remove_queued_prompt,
    label: "Remove Queued Vault Chat Prompt",
    execute: (...args: unknown[]) => {
      if (typeof args[0] === "string") chat_store.remove_queued_prompt(args[0]);
    },
  });

  // Runs the last question again the way it ran before, whatever mode the
  // composer shows now. The runner drops the old reply once its run can start.
  async function rerun_last_turn(): Promise<void> {
    const question = chat_store.last_question;
    if (!question) return;
    // A question saved before runs were recorded is asked: that changes no note.
    const run = chat_store.last_user_message?.run ?? {
      kind: "ask" as const,
    };
    if (run.kind === "edit") {
      await registry.execute(
        ACTION_IDS.assistant_edit_open_tab,
        question,
        run.target,
      );
      return;
    }
    const claim = claim_turn();
    if (!claim) return;
    const runnable = await resolve_or_refuse<unknown>(
      claim,
      null,
      run.kind === "agent" ? resolve_agent_run() : resolve_ask_provider(),
    );
    if (!runnable || !claim.is_current()) {
      claim.refuse(null);
      return;
    }
    const { kind, open_note = null } = run;
    await continue_queue(
      await run_chat_turn(claim, question, { kind, open_note }, true),
    );
  }

  registry.register({
    id: ACTION_IDS.rag_retry,
    label: "Retry Vault Chat Question",
    execute: rerun_last_turn,
  });

  registry.register({
    id: ACTION_IDS.rag_set_mode,
    label: "Set Vault Chat Mode",
    execute: (...args: unknown[]) => {
      const mode = args[0];
      if (mode !== "ask" && mode !== "agent") return;
      if (mode === "agent" && !ensure_ai_enabled()) return;
      chat_store.set_mode(mode);
      persist_open_session();
    },
  });

  registry.register({
    id: ACTION_IDS.assistant_permission_respond,
    label: "Respond to Agent Permission Request",
    execute: async (...args: unknown[]) => {
      const [request_id, response, on_failed] = args;
      if (typeof request_id !== "string" || request_id === "") return;
      if (typeof response !== "object" || response === null) return;
      try {
        await permissions.respond(request_id, response as PermissionResponse);
      } catch (e) {
        toast_error("Couldn't send the permission answer to the agent", e);
        call_if_function(on_failed);
        return;
      }
      if ((response as PermissionResponse).kind === "allow_always") {
        await record_standing_grant(request_id);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.assistant_undo_always_allow,
    label: "Undo Always Allow",
    execute: async (...args: unknown[]) => {
      // A card names its request, and Settings names the grant.
      const target = args[0] as string | Grant | undefined;
      const made =
        typeof target === "string"
          ? chat_store.standing_grants.get(target)
          : target;
      if (!made) return;
      try {
        // A second answer with the same scope replaces the grant under a new id.
        const grant = (await permissions.grants()).find((stored) =>
          is_same_permission(stored, made),
        );
        if (grant) await permissions.revoke(grant.id);
        chat_store.forget_standing_grants(made);
      } catch (e) {
        toast_error("Couldn't remove the standing permission", e);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.rag_agent_abort,
    label: "Stop Vault Agent Run",
    execute: stop_open_turn,
  });

  registry.register({
    id: ACTION_IDS.assistant_set_auto_approve,
    label: "Set Agent Auto-approve",
    execute: async (...args: unknown[]) => {
      const [enabled, on_failed] = args;
      if (typeof enabled !== "boolean") return;

      // The store first, unconditionally: it is what the next run reads, and
      // it must reflect the switch even when nothing is in flight to push to.
      chat_store.set_auto_approve(enabled);
      persist_open_session();

      const session_id = chat_store.active?.agent_session_id;
      if (!session_id) {
        call_if_function(on_failed);
        return;
      }
      // Turning it on here is also the answer to any prompt this session
      // has parked — the backend decides those rather than leaving the run
      // blocked on a question the user just answered globally. A false
      // reply means there was no live run to tell, which matters when the
      // flip was made from inside a prompt that is now waiting on it.
      const reached = await push_auto_approve(session_id, enabled);
      if (reached === false && enabled) {
        toast.error("This agent run has ended — answer it from a new turn");
      }
      if (reached === null || (!reached && enabled)) {
        call_if_function(on_failed);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.rag_copy_message,
    label: "Copy Vault Chat Message",
    execute: async (...args: unknown[]) => {
      const id = typeof args[0] === "string" ? args[0] : "";
      const message = chat_store.messages.find((m) => m.id === id);
      if (!message) return;
      try {
        await services.clipboard.copy_text(message.content);
        call_if_function(args[1]);
      } catch {
        toast.error("Failed to copy message");
      }
    },
  });

  registry.register({
    id: ACTION_IDS.rag_edit_message,
    label: "Edit Vault Chat Question",
    execute: (...args: unknown[]) => {
      const message = chat_store.messages.find((m) => m.id === args[0]);
      if (message?.role !== "user") return;
      chat_store.restore_to_composer(message.content);
    },
  });

  registry.register({
    id: ACTION_IDS.rag_copy_error_detail,
    label: "Copy Vault Chat Error Details",
    execute: async (...args: unknown[]) => {
      const detail = typeof args[0] === "string" ? args[0] : "";
      if (!detail) return;
      try {
        await services.clipboard.copy_text(detail);
        call_if_function(args[1]);
      } catch {
        toast.error("Failed to copy error details");
      }
    },
  });

  registry.register({
    id: ACTION_IDS.rag_regenerate,
    label: "Regenerate Vault Chat Reply",
    execute: async (...args: unknown[]) => {
      // An earlier reply has turns after it that a rerun would remove. Fork is
      // the way back to it.
      if (!args[0] || args[0] !== chat_store.last_reply_id) return;
      await rerun_last_turn();
    },
  });

  registry.register({
    id: ACTION_IDS.rag_fork,
    label: "Fork Vault Chat",
    execute: (...args: unknown[]) => {
      const id = typeof args[0] === "string" ? args[0] : "";
      if (!id) return;
      const changed_files = chat_store.active?.changed_files ?? [];
      const new_id = chat_store.fork_session(id);
      if (!new_id) return;
      const kept_calls = chat_store.messages.flatMap(
        (m) => m.tool_events ?? [],
      );
      chat_store.add_changed_files(
        paths_changed_by(
          kept_calls,
          changed_files,
          String(stores.vault.vault?.path ?? ""),
        ),
        new_id,
      );
      persist_session(new_id);
    },
  });

  registry.register({
    id: ACTION_IDS.rag_new_chat,
    label: "New Vault Chat",
    execute: () => {
      chat_store.start_new_session();
    },
  });

  registry.register({
    id: ACTION_IDS.rag_switch_session,
    label: "Switch Vault Chat Session",
    execute: async (...args: unknown[]) => {
      const id = typeof args[0] === "string" ? args[0] : "";
      if (!id) return;
      // The panel's history lists every session kind, but only a chat can
      // become the panel's active conversation — switch_session resolves
      // against chat sessions alone and drops anything else on the floor.
      // Inline and note sessions open as the read-only transcript they are.
      // The branch lives here so the list never has to know a session kind.
      if (!chat_store.sessions.some((session) => session.id === id)) {
        await registry.execute(ACTION_IDS.assistant_open_session, id);
        return;
      }
      if (!(await ensure_loaded(id))) return;
      chat_store.switch_session(id);
    },
  });

  registry.register({
    id: ACTION_IDS.rag_rename_session,
    label: "Rename Vault Chat Session",
    execute: async (...args: unknown[]) => {
      const [id, title] = args as [unknown, unknown];
      if (typeof id !== "string" || typeof title !== "string") return;
      if (!(await ensure_loaded(id))) return;
      chat_store.rename_session(id, title);
      persist_session(id);
    },
  });

  function undo_delete(deleted: DeletedChat, vault_id: string | null) {
    const open_vault_id =
      assistant_sessions.vault_id ?? stores.vault.active_vault_id;
    chat_store.restore_deleted(deleted, open_vault_id === vault_id);
    if (vault_id) void session_service.save_session(vault_id, deleted.session);
  }

  registry.register({
    id: ACTION_IDS.rag_delete_session,
    label: "Delete Vault Chat Session",
    execute: async (...args: unknown[]) => {
      const id = typeof args[0] === "string" ? args[0] : "";
      if (!id) return;
      const sessions_vault_id = assistant_sessions.vault_id;
      const vault_id = sessions_vault_id ?? stores.vault.active_vault_id;
      stop_turn(id);
      // Undo needs the text of a chat that the list knows only by its title.
      if (!assistant_sessions.is_loaded(id)) {
        await ensure_assistant_session_loaded(
          assistant_sessions,
          session_service,
          id,
        );
        if (assistant_sessions.vault_id !== sessions_vault_id) return;
      }
      const title = assistant_sessions.get(id)?.title;
      if (title === undefined) return;
      chat_store.stop_streaming(id);
      const deleted = chat_store.delete_session(id);
      if (vault_id) void session_service.delete_session(vault_id, id);
      if (!deleted) {
        toast.info(`Deleted "${title}"`, {
          description: "The chat could not be read, so there is no Undo.",
        });
        return;
      }
      toast.info(`Deleted "${title}"`, {
        duration: DELETE_UNDO_DURATION_MS,
        action: {
          label: "Undo",
          onClick: () => {
            undo_delete(deleted, vault_id);
          },
        },
      });
    },
  });

  registry.register({
    id: ACTION_IDS.rag_open_citation,
    label: "Open Cited Note",
    execute: async (payload: unknown) => {
      const note_path = payload_field(payload, "note_path");
      if (!note_path) return;
      await registry.execute(ACTION_IDS.note_open, note_path);
    },
  });
}
