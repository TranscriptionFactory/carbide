import { SvelteMap } from "svelte/reactivity";
import type { Grant } from "$lib/generated/bindings";
import { derive_session_title } from "$lib/features/assistant/types/assistant_session_model";
import {
  to_assistant_session_summary,
  type AssistantChatMode,
  type AssistantCitation,
  type AssistantContextStats,
  type AssistantMessage,
  type AssistantModelChoice,
  type AssistantRole,
  type AssistantScope,
  type AssistantSession,
  type AssistantSessionSummary,
  type AssistantTitleSource,
  type AssistantTurnRun,
} from "$lib/features/assistant/types/session";
import type {
  AssistantSessionPatch,
  AssistantSessionStore,
} from "$lib/features/assistant/state/assistant_session_store.svelte";
import type { AssistantChatSourceInfo } from "$lib/features/assistant/types/chat_stream";
import type { RetrievalReadiness } from "$lib/features/assistant/types/retrieval";
import type { ProviderCheck, RunId } from "$lib/features/assistant/types/run";
import type { DocumentAttachment } from "$lib/features/assistant/types/attachment";
import { dismiss_open_permissions } from "$lib/features/assistant/types/tool_event_fold";
import {
  is_path_same_or_descendant,
  normalize_path_key,
} from "$lib/shared/utils/path";

const CHAT_KIND = "chat";
const NO_VAULT_DRAFT_KEY = "new:";

export type ChatLoadingStage = "searching" | "waiting" | "generating";

// A prompt that waits for the turn before it.
export type QueuedPrompt = {
  id: string;
  text: string;
  // The note that an agent turn names: the one that was open at the submit.
  open_note: string | null;
};

type TurnView = {
  // Set from the start of a turn until its caller ends it, which is later than
  // the last streamed token: an agent turn still has proposals to produce.
  turn_id: number | null;
  // The kernel run of the turn. A turn has none while it still prepares one.
  run_id: RunId | null;
  // Set by Stop. It outlives the click because the turn can have no run yet,
  // and because the backend confirms the end later.
  is_stopping: boolean;
  is_loading: boolean;
  loading_stage: ChatLoadingStage;
  started_at: number | null;
  streaming_id: string | null;
  error: string | null;
  error_detail: string | null;
  pending_sources: AssistantChatSourceInfo[] | null;
  // One-shot channel back to the composer: a prompt that could not start, or
  // that the user edits, comes back as editable input.
  composer_restore: string | null;
};

const IDLE_TURN: TurnView = {
  turn_id: null,
  run_id: null,
  is_stopping: false,
  is_loading: false,
  loading_stage: "searching",
  started_at: null,
  streaming_id: null,
  error: null,
  error_detail: null,
  pending_sources: null,
  composer_restore: null,
};

function join_prompts(waiting: string | null, text: string): string {
  return waiting === null ? text : `${waiting}\n${text}`;
}

// What a delete took away, so that Undo can give it back.
export type DeletedChat = {
  session: AssistantSession;
  was_open: boolean;
  // Changes when the user opens another conversation after the delete.
  revision: number;
  draft: string | null;
  queue: QueuedPrompt[];
  // The new chat of the vault, whose draft took the unsent text.
  heir: { key: string; before: string | undefined; after: string | undefined };
};

type PathMove = { from: string; to: string };

function is_at_or_under(path: string, parent: string): boolean {
  return is_path_same_or_descendant(
    normalize_path_key(path),
    normalize_path_key(parent),
  );
}

// The moves happened together, so each path takes one move.
function paths_after_moves(
  paths: string[],
  moves: readonly PathMove[],
): string[] {
  const moved = paths.map((path) => {
    const move = moves.find(({ from }) => is_at_or_under(path, from));
    return move ? `${move.to}${path.slice(move.from.length)}` : path;
  });
  return moved.some((path, index) => path !== paths[index])
    ? [...new Set(moved)]
    : paths;
}

function scope_after_moves(
  scope: AssistantScope,
  moves: readonly PathMove[],
): AssistantScope {
  const notes = scope.notes && paths_after_moves(scope.notes, moves);
  const folders = scope.folders && paths_after_moves(scope.folders, moves);
  if (notes === scope.notes && folders === scope.folders) return scope;
  return {
    ...scope,
    ...(notes ? { notes } : {}),
    ...(folders ? { folders } : {}),
  };
}

function scope_names(scope: AssistantScope, path: string): boolean {
  return [...(scope.notes ?? []), ...(scope.folders ?? [])].some((named) =>
    is_at_or_under(named, path),
  );
}

function new_message(
  role: AssistantRole,
  content: string,
  citations: AssistantCitation[] = [],
): AssistantMessage {
  return { id: crypto.randomUUID(), role, content, citations };
}

export function is_same_permission(a: Grant, b: Grant): boolean {
  return (
    a.agent_id === b.agent_id &&
    a.vault_path === b.vault_path &&
    a.description === b.description
  );
}

// I4: sessions live in the assistant store, which is the single source for
// every conversational surface. What stays here is the chat panel's own view
// state — which session is open, the turn view of each session, and the working
// copies of provider, scope and mode the composer edits before a session
// exists to hold them.
//
// A turn belongs to the session it started in, so every turn method takes a
// session id. A run must pass its own: the default is the open chat, which the
// user can change while the run is live.
export class AssistantChatStore {
  active_id = $state<string | null>(null);
  provider_id = $state("");
  scope = $state<AssistantScope>({});
  mode = $state<AssistantChatMode>("ask");
  auto_approve = $state(false);
  model_choice = $state<AssistantModelChoice | null>(null);
  omit_open_note = $state(false);
  // Changes only when the open conversation changes.
  revision = $state(0);
  readiness = $state<RetrievalReadiness>({ state: "checking" });
  // Composer state (pin 5): never enters the persisted session format.
  attached_document = $state<DocumentAttachment | null>(null);
  provider_check = $state<ProviderCheck | null>(null);
  // The standing permission that an answer of this app session left, by request.
  readonly standing_grants = new SvelteMap<string, Grant>();
  // Opens each note that the agent changes. Off until the user turns it on.
  follow_edits = $state(false);
  private drafts = new SvelteMap<string, string>();
  // Kept by chat like the drafts, so a queue outlives the turn views of its vault.
  private queues = new SvelteMap<string, QueuedPrompt[]>();
  // The null key is the chat that has no session yet.
  private turns = new SvelteMap<string | null, TurnView>();
  private last_turn_id = 0;
  // What each session was called in a list of chats before it had an id.
  private unsaved_names = new Map<string, string>();

  constructor(readonly store: AssistantSessionStore) {}

  // Getters rather than $derived: a class field initializer would run before
  // the injected store is assigned.
  get sessions(): AssistantSession[] {
    return this.store.of_kind(CHAT_KIND);
  }

  get active(): AssistantSession | null {
    return this.sessions.find((s) => s.id === this.active_id) ?? null;
  }

  get is_loading(): boolean {
    return this.turn_view().is_loading;
  }

  get loading_stage(): ChatLoadingStage {
    return this.turn_view().loading_stage;
  }

  get is_stopping(): boolean {
    return this.turn_view().is_stopping;
  }

  get streaming_id(): string | null {
    return this.turn_view().streaming_id;
  }

  get error(): string | null {
    return this.turn_view().error;
  }

  get error_detail(): string | null {
    return this.turn_view().error_detail;
  }

  get pending_sources(): AssistantChatSourceInfo[] | null {
    return this.turn_view().pending_sources;
  }

  get queued_prompts(): QueuedPrompt[] {
    return this.queues.get(this.draft_key()) ?? [];
  }

  get composer_restore(): string | null {
    return this.turn_view().composer_restore;
  }

  // What the user has typed into the open chat and not sent.
  get draft(): string {
    return this.drafts.get(this.draft_key()) ?? "";
  }

  get last_user_message(): AssistantMessage | null {
    return this.messages.findLast((m) => m.role === "user") ?? null;
  }

  get last_question(): string | null {
    return this.last_user_message?.content.trim() || null;
  }

  // The reply that can be regenerated. Null while the last question has none.
  get last_reply_id(): string | null {
    const last = this.messages.findLast((m) => m.role !== "tool" && !m.notice);
    return last?.role === "assistant" ? last.id : null;
  }

  get last_turn_ran_tools(): boolean {
    const asked_at = this.messages.findLastIndex((m) => m.role === "user");
    return this.messages
      .slice(asked_at + 1)
      .some((m) => (m.tool_events?.length ?? 0) > 0);
  }

  get messages(): AssistantMessage[] {
    return this.active?.messages ?? [];
  }

  get summaries(): AssistantSessionSummary[] {
    return this.sessions
      .map(to_assistant_session_summary)
      .sort((a, b) => b.updated_at - a.updated_at);
  }

  set_provider(provider_id: string) {
    this.provider_id = provider_id;
    this.patch_active({ provider_id });
  }

  set_scope(scope: AssistantScope) {
    this.scope = scope;
    this.patch_active({ scope });
  }

  // The revision changes with the open conversation, so it tells one chat with no
  // session from the next.
  private get unsaved_name(): string {
    return `unsaved:${String(this.revision)}`;
  }

  // A scope names its notes and folders by path.
  chats_scoped_to(path: string): string[] {
    const ids = this.sessions
      .filter(({ scope }) => scope_names(scope, path))
      .map(({ id }) => id);
    const is_unsaved = this.active_id === null && scope_names(this.scope, path);
    return is_unsaved ? [...ids, this.unsaved_name] : ids;
  }

  // Returns the sessions that changed.
  move_scope_paths(
    moves: readonly PathMove[],
    only_ids?: readonly string[],
  ): string[] {
    const can_move = (id: string | null) => {
      if (!only_ids) return true;
      if (id === null) return only_ids.includes(this.unsaved_name);
      const unsaved_name = this.unsaved_names.get(id);
      return (
        only_ids.includes(id) ||
        (unsaved_name !== undefined && only_ids.includes(unsaved_name))
      );
    };
    if (can_move(this.active_id)) {
      this.scope = scope_after_moves(this.scope, moves);
    }
    const changed: string[] = [];
    for (const { id, scope } of this.sessions) {
      if (!can_move(id)) continue;
      const moved = scope_after_moves(scope, moves);
      if (moved === scope) continue;
      this.store.patch_session(id, { scope: moved });
      changed.push(id);
    }
    return changed;
  }

  set_readiness(readiness: RetrievalReadiness) {
    this.readiness = readiness;
  }

  set_provider_check(check: ProviderCheck) {
    this.provider_check = check;
  }

  set_draft(text: string) {
    if (text === "") this.drafts.delete(this.draft_key());
    else this.drafts.set(this.draft_key(), text);
  }

  attach_document(attachment: DocumentAttachment) {
    this.attached_document = attachment;
  }

  detach_document() {
    this.attached_document = null;
  }

  set_mode(mode: AssistantChatMode) {
    this.mode = mode;
    this.patch_active({ mode });
  }

  set_model(choice: AssistantModelChoice | null) {
    this.model_choice = choice;
    this.patch_active({ model_choice: choice ?? undefined });
  }

  set_omit_open_note(omit_open_note: boolean) {
    this.omit_open_note = omit_open_note;
    this.patch_active({ omit_open_note });
  }

  set_auto_approve(auto_approve: boolean) {
    this.auto_approve = auto_approve;
    this.patch_active({ auto_approve });
  }

  add_changed_files(
    paths: string[],
    session_id: string | null = this.active_id,
  ) {
    const session = session_id ? this.store.get(session_id) : null;
    if (!session) return;
    this.store.patch_session(session.id, {
      changed_files: [
        ...session.changed_files,
        ...paths.filter((p) => !session.changed_files.includes(p)),
      ],
    });
  }

  add_user_message(content: string, run?: AssistantTurnRun): AssistantMessage {
    const message = {
      ...new_message("user", content),
      ...(run ? { run } : {}),
    };
    const id = this.active_id ?? this.create_session(content);
    this.store.append_message(id, message);
    return message;
  }

  add_assistant_message(
    content: string,
    citations: AssistantCitation[],
    session_id: string | null = this.active_id,
    extra: Pick<AssistantMessage, "notice" | "run_id" | "duration_ms"> = {},
  ): AssistantMessage {
    const message = {
      ...new_message("assistant", content, citations),
      ...extra,
    };
    if (session_id) this.store.append_message(session_id, message);
    return message;
  }

  start_streaming(session_id: string | null = this.active_id): string | null {
    if (!session_id || !this.store.get(session_id)) return null;
    const message = new_message("assistant", "");
    this.store.append_message(session_id, message);
    this.show_streaming(message.id, session_id);
    return message.id;
  }

  show_streaming(message_id: string, session_id: string) {
    this.patch_turn(session_id, {
      streaming_id: message_id,
      is_loading: false,
    });
  }

  is_streaming(session_id: string): boolean {
    return this.turn_view(session_id).streaming_id !== null;
  }

  append_streaming_text(
    text: string,
    session_id: string | null = this.active_id,
  ) {
    this.update_streaming(session_id, (m) => ({ content: m.content + text }));
  }

  append_streaming_reasoning(
    text: string,
    session_id: string | null = this.active_id,
  ) {
    this.update_streaming(session_id, (m) => ({
      reasoning: (m.reasoning ?? "") + text,
    }));
  }

  set_streaming_context_stats(
    stats: AssistantContextStats,
    session_id: string | null = this.active_id,
  ) {
    this.update_streaming(session_id, () => ({ context_stats: stats }));
  }

  set_pending_sources(
    sources: AssistantChatSourceInfo[],
    session_id: string | null = this.active_id,
  ) {
    this.patch_turn(session_id, { pending_sources: sources });
  }

  add_streaming_citation(
    citation: AssistantCitation,
    session_id: string | null = this.active_id,
  ) {
    this.update_streaming(session_id, (m) =>
      m.citations.some((c) => c.index === citation.index)
        ? {}
        : { citations: [...m.citations, citation] },
    );
  }

  // Cards of the same permission can hold different grant ids.
  forget_standing_grants(revoked: Grant) {
    for (const [request_id, grant] of this.standing_grants) {
      if (is_same_permission(grant, revoked)) {
        this.standing_grants.delete(request_id);
      }
    }
  }

  finish_streaming(session_id: string | null = this.active_id) {
    this.update_streaming(session_id, (m) => ({
      tool_events: dismiss_open_permissions(m.tool_events ?? []),
      ...this.turn_duration(session_id),
    }));
    this.patch_turn(session_id, {
      streaming_id: null,
      is_loading: false,
      pending_sources: null,
    });
  }

  fail_streaming(
    error: string,
    detail?: string,
    session_id: string | null = this.active_id,
  ) {
    const { streaming_id } = this.turn_view(session_id);
    if (session_id && streaming_id) {
      // keep a partial turn and record why it failed, so the trail survives
      // persistence; the transient error banner renders beneath it
      this.store.close_partial_message(session_id, streaming_id, {
        error,
        ...(detail ? { error_detail: detail } : {}),
        ...this.turn_duration(session_id),
      });
    }
    this.patch_turn(session_id, { streaming_id: null, pending_sources: null });
    this.set_error(error, detail, session_id);
  }

  // Ends the stream of a turn the user stopped, with what it said so far.
  stop_streaming(session_id: string) {
    const { streaming_id } = this.turn_view(session_id);
    this.finish_streaming(session_id);
    if (!streaming_id) return;
    this.store.close_partial_message(session_id, streaming_id, {
      stopped: true,
    });
  }

  // Closes every turn in flight, whatever chat it is in, and returns the
  // sessions that held one.
  stop_turns(): string[] {
    this.move_waiting_text_to_drafts();
    const stopped: string[] = [];
    for (const [session_id, view] of [...this.turns]) {
      if (session_id === null || view.turn_id === null) continue;
      this.stop_streaming(session_id);
      this.turns.delete(session_id);
      stopped.push(session_id);
    }
    return stopped;
  }

  start_loading(session_id: string | null = this.active_id) {
    this.patch_turn(session_id, {
      is_loading: true,
      loading_stage: "searching",
      started_at: this.store.now(),
      error: null,
      error_detail: null,
    });
  }

  turn_duration(
    session_id: string | null = this.active_id,
  ): Pick<AssistantMessage, "duration_ms"> {
    const { started_at } = this.turn_view(session_id);
    return started_at === null
      ? {}
      : { duration_ms: this.store.now() - started_at };
  }

  set_loading_stage(
    stage: ChatLoadingStage,
    session_id: string | null = this.active_id,
  ) {
    // The wait for the agent of another chat is not a part of this turn.
    const has_waited = this.turn_view(session_id).loading_stage === "waiting";
    this.patch_turn(session_id, {
      loading_stage: stage,
      ...(has_waited ? { started_at: this.store.now() } : {}),
    });
  }

  set_error(
    error: string | null,
    detail?: string,
    session_id: string | null = this.active_id,
  ) {
    this.patch_turn(session_id, {
      error,
      error_detail: detail ?? null,
      is_loading: false,
    });
  }

  // A fresh chat starts in Ask with consent withheld, regardless of what the
  // previous session ran as; the invariant lives here so every entry point
  // gets it, not just the new-chat action.
  start_new_session() {
    this.show_session(null);
    this.start_with_defaults();
  }

  switch_session(id: string) {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) return;
    this.show_session(id);
    this.provider_id = session.provider_id;
    this.scope = session.scope;
    this.mode = session.mode;
    this.auto_approve = session.auto_approve;
    this.model_choice = session.model_choice ?? null;
    this.omit_open_note = session.omit_open_note ?? false;
  }

  rename_session(
    id: string,
    title: string,
    source: AssistantTitleSource = "manual",
  ) {
    this.store.rename(id, title, source);
  }

  // A fork is a new conversation with the kept turns as its history. The
  // provider session of the original also holds the turns that the fork left
  // out, and consent is given to one conversation.
  fork_session(message_id: string): string | null {
    const session = this.active;
    if (!session) return null;
    const idx = session.messages.findIndex((m) => m.id === message_id);
    if (idx === -1) return null;

    const fork = this.store.create({
      kind: CHAT_KIND,
      title: `${session.title} (fork)`,
      provider_id: session.provider_id,
      origin: session.origin,
      scope: session.scope,
      mode: session.mode,
      model_choice: session.model_choice,
      omit_open_note: session.omit_open_note,
    });
    // A fork of a chat the user named is still named, not up for autotitling.
    this.store.rename(fork.id, fork.title, session.title_source);
    this.store.replace_messages(
      fork.id,
      JSON.parse(
        JSON.stringify(session.messages.slice(0, idx + 1)),
      ) as AssistantMessage[],
    );

    this.show_session(fork.id);
    this.auto_approve = false;
    return fork.id;
  }

  truncate_after(message_id: string) {
    const session = this.active;
    if (!session) return;
    const idx = session.messages.findIndex((m) => m.id === message_id);
    if (idx === -1) return;
    let user_idx = idx;
    while (user_idx >= 0 && session.messages[user_idx]?.role !== "user") {
      user_idx -= 1;
    }
    if (user_idx < 0 || user_idx === session.messages.length - 1) return;
    this.store.replace_messages(
      session.id,
      session.messages.slice(0, user_idx + 1),
    );
    // The provider session still holds the messages that are gone here.
    this.store.patch_session(session.id, { agent_session_id: undefined });
  }

  // Clears the way for the last question to run again. A reply that ran tools
  // changed things, so its record stays and the new attempt follows it.
  drop_last_reply() {
    const asked = this.last_user_message;
    if (asked && !this.last_turn_ran_tools) this.truncate_after(asked.id);
  }

  // What the user typed into the chat and did not send moves to the new chat.
  delete_session(id: string): DeletedChat | null {
    const session = this.store.get_loaded(id);
    const was_open = this.active_id === id;
    const heir_key = this.draft_key(null);
    const before = this.drafts.get(heir_key);
    const queue = this.queues.get(id) ?? [];
    const { composer_restore } = this.turn_view(id);
    const typed = this.drafts.get(id);
    const draft =
      composer_restore !== null && typed !== undefined
        ? join_prompts(composer_restore, typed)
        : (composer_restore ?? typed ?? null);

    this.move_queue_to_draft(id);
    this.move_to_draft(id);
    const unsent = this.drafts.get(id);
    this.store.delete_session(id);
    this.turns.delete(id);
    this.drafts.delete(id);
    if (unsent !== undefined) this.add_to_draft(heir_key, unsent);
    if (was_open) {
      this.active_id = null;
      this.start_with_defaults();
      this.revision += 1;
    }
    if (!session) return null;
    const after = this.drafts.get(heir_key);
    return {
      session,
      was_open,
      revision: this.revision,
      draft,
      queue,
      heir: { key: heir_key, before, after },
    };
  }

  // The unsent text comes back only while the new chat still holds it as the
  // delete left it: after an edit or a send there, it has one owner already.
  restore_deleted(deleted: DeletedChat, is_in_vault: boolean) {
    const { session, heir, draft, queue } = deleted;
    if (is_in_vault) this.store.restore(session);
    if (
      heir.before !== heir.after &&
      this.drafts.get(heir.key) === heir.after
    ) {
      if (heir.before === undefined) this.drafts.delete(heir.key);
      else this.drafts.set(heir.key, heir.before);
      if (draft !== null) this.drafts.set(session.id, draft);
      if (queue.length > 0) this.queues.set(session.id, queue);
    }
    if (!is_in_vault || !deleted.was_open) return;
    if (this.revision === deleted.revision && this.active_id === null) {
      this.switch_session(session.id);
    }
  }

  // Sessions arrive through the assistant store's own hydrate on a vault
  // switch; what the panel must drop is the view state still pointing at the
  // old vault's sessions.
  reset_view_state() {
    this.active_id = null;
    this.scope = {};
    this.start_with_defaults();
    this.attached_document = null;
    this.turns.clear();
    this.adopt_early_draft();
    this.move_queue(NO_VAULT_DRAFT_KEY, this.draft_key());
    this.revision += 1;
  }

  // The composer accepts text before the vault's chats load, when the store
  // does not know the vault yet.
  private adopt_early_draft() {
    const early = this.drafts.get(NO_VAULT_DRAFT_KEY);
    if (early === undefined || this.store.vault_id === null) return;
    this.drafts.delete(NO_VAULT_DRAFT_KEY);
    this.set_draft(join_prompts(this.draft || null, early));
  }

  private start_with_defaults() {
    this.mode = "ask";
    this.auto_approve = false;
    this.model_choice = null;
    this.omit_open_note = false;
  }

  begin_turn(session_id: string | null = this.active_id): number {
    this.last_turn_id += 1;
    this.patch_turn(session_id, {
      turn_id: this.last_turn_id,
      run_id: null,
      is_stopping: false,
      pending_sources: null,
    });
    return this.last_turn_id;
  }

  // False once the turn's chat was deleted or its vault was left. The run can
  // outlive both, and then has nowhere to write.
  is_turn_live(session_id: string, turn_id: number): boolean {
    return this.turn_view(session_id).turn_id === turn_id;
  }

  end_turn(session_id: string) {
    this.patch_turn(session_id, {
      turn_id: null,
      run_id: null,
      is_stopping: false,
    });
  }

  // Marks the turn as stopping and returns the run to stop, if it has one.
  request_stop(session_id: string | null): RunId | null {
    const { turn_id, run_id } = this.turn_view(session_id);
    if (turn_id === null) return null;
    this.patch_turn(session_id, { is_stopping: true });
    return run_id;
  }

  is_stop_requested(session_id: string): boolean {
    return this.turn_view(session_id).is_stopping;
  }

  set_turn_run(session_id: string, run_id: RunId) {
    this.patch_turn(session_id, { run_id });
  }

  queue_prompt(text: string, open_note: string | null = null) {
    this.set_queue([
      ...this.queued_prompts,
      { id: crypto.randomUUID(), text, open_note },
    ]);
  }

  remove_queued_prompt(id: string) {
    this.set_queue(this.queued_prompts.filter((prompt) => prompt.id !== id));
  }

  edit_queued_prompt(id: string) {
    const prompt = this.queued_prompts.find((queued) => queued.id === id);
    if (!prompt) return;
    this.remove_queued_prompt(id);
    this.restore_to_composer(prompt.text);
  }

  take_queued_prompt(): QueuedPrompt | null {
    const [next, ...rest] = this.queued_prompts;
    if (!next) return null;
    this.set_queue(rest);
    return next;
  }

  restore_to_composer(
    text: string,
    session_id: string | null = this.active_id,
  ) {
    const waiting = this.turn_view(session_id).composer_restore;
    this.patch_turn(session_id, {
      composer_restore: join_prompts(waiting, text),
    });
  }

  // Gives back the prompt of a turn that never started. By then its chat can be
  // deleted or its vault left, and no composer shows it: the text waits in a
  // draft.
  return_prompt(
    text: string,
    asked_in: { session_id: string | null; vault_id: string | null },
  ) {
    const { session_id, vault_id } = asked_in;
    if (vault_id !== this.store.vault_id) {
      this.add_to_draft(this.draft_key(session_id, vault_id), text);
    } else if (session_id !== null && !this.store.get(session_id)) {
      this.add_to_draft(this.draft_key(null), text);
    } else {
      this.restore_to_composer(text, session_id);
    }
  }

  // Call before the sessions of another vault replace these. The turn views go
  // with the sessions, and the drafts stay.
  move_waiting_text_to_drafts() {
    for (const session_id of [...this.turns.keys()]) {
      this.move_to_draft(session_id);
    }
  }

  private move_to_draft(session_id: string | null) {
    const { composer_restore } = this.turn_view(session_id);
    if (composer_restore === null) return;
    this.add_to_draft(this.draft_key(session_id), composer_restore);
    this.patch_turn(session_id, { composer_restore: null });
  }

  private move_queue_to_draft(session_id: string) {
    const prompts = this.queues.get(session_id);
    if (!prompts) return;
    this.queues.delete(session_id);
    this.add_to_draft(
      session_id,
      prompts.map((prompt) => prompt.text).join("\n"),
    );
  }

  private move_queue(from: string, to: string) {
    const moved = this.queues.get(from);
    if (!moved || from === to) return;
    this.queues.delete(from);
    this.queues.set(to, [...(this.queues.get(to) ?? []), ...moved]);
  }

  private set_queue(prompts: QueuedPrompt[]) {
    if (prompts.length === 0) this.queues.delete(this.draft_key());
    else this.queues.set(this.draft_key(), prompts);
  }

  private add_to_draft(key: string, text: string) {
    const draft = this.drafts.get(key);
    this.drafts.set(key, draft ? join_prompts(text, draft) : text);
  }

  clear_composer_restore() {
    this.patch_turn(this.active_id, { composer_restore: null });
  }

  // A chat with no session has no id, and each vault has its own.
  private draft_key(
    session_id: string | null = this.active_id,
    vault_id: string | null = this.store.vault_id,
  ): string {
    return session_id ?? `${NO_VAULT_DRAFT_KEY}${vault_id ?? ""}`;
  }

  private turn_view(session_id: string | null = this.active_id): TurnView {
    return this.turns.get(session_id) ?? IDLE_TURN;
  }

  // A run can end after its chat is gone. It must not leave a view behind.
  private patch_turn(session_id: string | null, changes: Partial<TurnView>) {
    if (session_id !== null && !this.store.get(session_id)) return;
    this.turns.set(session_id, { ...this.turn_view(session_id), ...changes });
  }

  // A live turn keeps its view while another chat is open. A finished one
  // leaves nothing behind except text the composer has not taken back yet.
  private show_session(id: string | null) {
    const { turn_id, composer_restore } = this.turn_view();
    if (turn_id === null) {
      this.turns.delete(this.active_id);
      if (composer_restore !== null) {
        this.patch_turn(this.active_id, { composer_restore });
      }
    }
    this.active_id = id;
    this.revision += 1;
  }

  private create_session(first_content: string): string {
    const session = this.store.create({
      kind: CHAT_KIND,
      title: derive_session_title(first_content),
      provider_id: this.provider_id,
      scope: this.scope,
      mode: this.mode,
      auto_approve: this.auto_approve,
      model_choice: this.model_choice ?? undefined,
      omit_open_note: this.omit_open_note,
    });
    this.unsaved_names.set(session.id, this.unsaved_name);
    this.turns.set(session.id, this.turn_view(null));
    this.turns.delete(null);
    this.move_queue(this.draft_key(null), session.id);
    const { draft } = this;
    this.set_draft("");
    this.active_id = session.id;
    this.set_draft(draft);
    return session.id;
  }

  private patch_active(changes: AssistantSessionPatch) {
    if (this.active_id) this.store.patch_session(this.active_id, changes);
  }

  private update_streaming(
    session_id: string | null,
    transform: (message: AssistantMessage) => Partial<AssistantMessage>,
  ) {
    const { streaming_id } = this.turn_view(session_id);
    if (!session_id || !streaming_id) return;
    const message = this.store
      .get(session_id)
      ?.messages.find((m) => m.id === streaming_id);
    if (!message) return;
    this.store.update_message(session_id, streaming_id, transform(message));
  }
}
