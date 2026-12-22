import { SvelteMap } from "svelte/reactivity";
import { derive_session_title } from "$lib/features/assistant/types/assistant_session_model";
import {
  has_turn_evidence,
  to_assistant_session_summary,
  type AssistantChatMode,
  type AssistantCitation,
  type AssistantContextStats,
  type AssistantMessage,
  type AssistantRole,
  type AssistantScope,
  type AssistantSession,
  type AssistantSessionSummary,
  type AssistantTitleSource,
  type AssistantToolEvent,
} from "$lib/features/assistant/types/session";
import type {
  AssistantSessionPatch,
  AssistantSessionStore,
} from "$lib/features/assistant/state/assistant_session_store.svelte";
import type { AssistantChatSourceInfo } from "$lib/features/assistant/types/chat_stream";
import type { RetrievalReadiness } from "$lib/features/assistant/types/retrieval";
import type { DocumentAttachment } from "$lib/features/assistant/types/attachment";
import {
  apply_permission_request,
  apply_permission_resolved,
  apply_tool_update,
  dismiss_open_permissions,
  finish_tool_event,
  hydrate_placeholder,
  type PermissionRequestPatch,
  type ToolEventPatch,
  type ToolEventRef,
  type ToolUpdatePatch,
} from "$lib/features/assistant/types/tool_event_fold";

const CHAT_KIND = "chat";

type TurnView = {
  // Set from the start of a turn until its caller ends it, which is later than
  // the last streamed token: an agent turn still has proposals to produce.
  turn_id: number | null;
  is_loading: boolean;
  loading_stage: "searching" | "generating";
  streaming_id: string | null;
  error: string | null;
  error_detail: string | null;
  pending_sources: AssistantChatSourceInfo[] | null;
  // A submission made while a turn is in flight waits in this single slot.
  queued_prompt: { text: string } | null;
  // One-shot channel back to the composer: a stopped or failed turn hands the
  // queued text back as editable input instead of sending or dropping it.
  composer_restore: string | null;
};

const IDLE_TURN: TurnView = {
  turn_id: null,
  is_loading: false,
  loading_stage: "searching",
  streaming_id: null,
  error: null,
  error_detail: null,
  pending_sources: null,
  queued_prompt: null,
  composer_restore: null,
};

function join_prompts(waiting: string | null, text: string): string {
  return waiting === null ? text : `${waiting}\n${text}`;
}

function new_message(
  role: AssistantRole,
  content: string,
  citations: AssistantCitation[] = [],
): AssistantMessage {
  return { id: crypto.randomUUID(), role, content, citations };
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
  // Changes only when the open conversation changes.
  revision = $state(0);
  readiness = $state<RetrievalReadiness>({ state: "checking" });
  // Composer state (pin 5): never enters the persisted session format.
  attached_document = $state<DocumentAttachment | null>(null);
  // The null key is the chat that has no session yet.
  private turns = new SvelteMap<string | null, TurnView>();
  private last_turn_id = 0;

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

  get loading_stage(): "searching" | "generating" {
    return this.turn_view().loading_stage;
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

  get queued_prompt(): { text: string } | null {
    return this.turn_view().queued_prompt;
  }

  get composer_restore(): string | null {
    return this.turn_view().composer_restore;
  }

  get last_question(): string | null {
    const question = this.messages.findLast((m) => m.role === "user");
    return question?.content.trim() || null;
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

  set_readiness(readiness: RetrievalReadiness) {
    this.readiness = readiness;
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

  set_auto_approve(auto_approve: boolean) {
    this.auto_approve = auto_approve;
    this.patch_active({ auto_approve });
  }

  set_agent_session_id(agent_session_id: string) {
    this.patch_active({ agent_session_id });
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

  add_streaming_tool_event(event: AssistantToolEvent) {
    this.update_streaming(this.active_id, (m) => {
      const events = m.tool_events ?? [];
      return {
        tool_events: hydrate_placeholder(events, event) ?? [...events, event],
      };
    });
  }

  apply_streaming_permission_request(request: PermissionRequestPatch) {
    this.update_streaming(this.active_id, (m) => ({
      tool_events: apply_permission_request(m.tool_events ?? [], request),
    }));
  }

  apply_streaming_permission_resolved(
    request_id: string,
    outcome: string,
    auto: boolean,
  ) {
    this.update_streaming(this.active_id, (m) => ({
      tool_events: apply_permission_resolved(
        m.tool_events ?? [],
        request_id,
        outcome,
        auto,
      ),
    }));
  }

  apply_streaming_tool_update(update: ToolUpdatePatch) {
    this.update_streaming(this.active_id, (m) => ({
      tool_events: apply_tool_update(m.tool_events ?? [], update),
    }));
  }

  finish_streaming_tool_event(ref: ToolEventRef, patch: ToolEventPatch) {
    this.update_streaming(this.active_id, (m) => ({
      tool_events: finish_tool_event(m.tool_events ?? [], ref, patch),
    }));
  }

  add_user_message(content: string): AssistantMessage {
    const message = new_message("user", content);
    const id = this.active_id ?? this.create_session(content);
    this.store.append_message(id, message);
    return message;
  }

  add_assistant_message(
    content: string,
    citations: AssistantCitation[],
    session_id: string | null = this.active_id,
  ): AssistantMessage {
    const message = new_message("assistant", content, citations);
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

  finish_streaming(session_id: string | null = this.active_id) {
    this.update_streaming(session_id, (m) => ({
      tool_events: dismiss_open_permissions(m.tool_events ?? []),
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
      this.close_partial(session_id, streaming_id, {
        error,
        ...(detail ? { error_detail: detail } : {}),
      });
    }
    this.patch_turn(session_id, { streaming_id: null, pending_sources: null });
    this.set_error(error, detail, session_id);
  }

  // Closes every turn in flight, whatever chat it is in, and returns the
  // sessions that held one.
  stop_turns(): string[] {
    const stopped: string[] = [];
    for (const [session_id, view] of [...this.turns]) {
      if (session_id === null || view.turn_id === null) continue;
      if (view.streaming_id) {
        this.finish_streaming(session_id);
        this.close_partial(session_id, view.streaming_id, { stopped: true });
      }
      this.turns.delete(session_id);
      stopped.push(session_id);
    }
    return stopped;
  }

  start_loading(session_id: string | null = this.active_id) {
    this.patch_turn(session_id, {
      is_loading: true,
      loading_stage: "searching",
      error: null,
      error_detail: null,
    });
  }

  set_loading_stage(
    stage: "searching" | "generating",
    session_id: string | null = this.active_id,
  ) {
    this.patch_turn(session_id, { loading_stage: stage });
  }

  finish_loading() {
    this.patch_turn(this.active_id, { is_loading: false });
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
    this.mode = "ask";
    this.auto_approve = false;
  }

  switch_session(id: string) {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) return;
    this.show_session(id);
    this.provider_id = session.provider_id;
    this.scope = session.scope;
    this.mode = session.mode;
    this.auto_approve = session.auto_approve;
  }

  rename_session(
    id: string,
    title: string,
    source: AssistantTitleSource = "manual",
  ) {
    this.store.rename(id, title, source);
  }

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
      auto_approve: session.auto_approve,
    });
    // A fork of a chat the user named is still named, not up for autotitling.
    this.store.rename(fork.id, fork.title, session.title_source);
    this.store.replace_messages(
      fork.id,
      JSON.parse(
        JSON.stringify(session.messages.slice(0, idx + 1)),
      ) as AssistantMessage[],
    );
    this.store.patch_session(fork.id, {
      changed_files: session.changed_files,
      ...(session.agent_session_id
        ? { agent_session_id: session.agent_session_id }
        : {}),
    });

    this.show_session(fork.id);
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
    if (user_idx < 0) return;
    this.store.replace_messages(
      session.id,
      session.messages.slice(0, user_idx + 1),
    );
  }

  delete_session(id: string) {
    this.store.delete_session(id);
    this.turns.delete(id);
    if (this.active_id !== id) return;
    this.active_id = null;
    this.revision += 1;
  }

  // Sessions arrive through the assistant store's own hydrate on a vault
  // switch; what the panel must drop is the view state still pointing at the
  // old vault's sessions.
  reset_view_state() {
    this.active_id = null;
    this.attached_document = null;
    this.turns.clear();
    this.revision += 1;
  }

  begin_turn(session_id: string | null = this.active_id): number {
    this.last_turn_id += 1;
    this.patch_turn(session_id, {
      turn_id: this.last_turn_id,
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
    this.patch_turn(session_id, { turn_id: null });
  }

  queue_prompt(text: string) {
    const waiting = this.turn_view().queued_prompt?.text ?? null;
    this.patch_turn(this.active_id, {
      queued_prompt: { text: join_prompts(waiting, text) },
    });
  }

  take_queued_prompt(
    session_id: string | null = this.active_id,
  ): string | null {
    const { queued_prompt } = this.turn_view(session_id);
    if (!queued_prompt) return null;
    this.patch_turn(session_id, { queued_prompt: null });
    return queued_prompt.text;
  }

  restore_queued_prompt(session_id: string | null = this.active_id) {
    const text = this.take_queued_prompt(session_id);
    if (text !== null) this.restore_to_composer(text, session_id);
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

  clear_composer_restore() {
    this.patch_turn(this.active_id, { composer_restore: null });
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
      if (composer_restore !== null) this.restore_to_composer(composer_restore);
    }
    this.active_id = id;
    this.revision += 1;
  }

  private close_partial(
    session_id: string,
    message_id: string,
    outcome: Partial<AssistantMessage>,
  ) {
    const messages = this.store.get(session_id)?.messages ?? [];
    const partial = messages.find((m) => m.id === message_id);
    if (!partial) return;
    if (has_turn_evidence(partial)) {
      this.store.update_message(session_id, message_id, outcome);
      return;
    }
    this.store.replace_messages(
      session_id,
      messages.filter((m) => m.id !== message_id),
    );
  }

  private create_session(first_content: string): string {
    const session = this.store.create({
      kind: CHAT_KIND,
      title: derive_session_title(first_content),
      provider_id: this.provider_id,
      scope: this.scope,
      mode: this.mode,
      auto_approve: this.auto_approve,
    });
    this.turns.set(session.id, this.turn_view(null));
    this.turns.delete(null);
    this.active_id = session.id;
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
