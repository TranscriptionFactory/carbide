<script lang="ts">
  import { tick, untrack } from "svelte";
  import {
    MessagesSquare,
    Loader2,
    AlertCircle,
    ArrowDown,
    SquarePen,
    History,
    FileText,
    FileDiff,
  } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button";
  import CollapsibleSection from "$lib/components/ui/collapsible_section.svelte";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import AssistantMessage from "$lib/features/assistant/ui/chat_message.svelte";
  import ChatInput from "$lib/features/assistant/ui/chat_input.svelte";
  import ChatQueue from "$lib/features/assistant/ui/chat_queue.svelte";
  import { agent_open_note_path } from "$lib/features/assistant/domain/agent_open_note";
  import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";
  import ChatFollowToggle from "$lib/features/assistant/ui/chat_follow_toggle.svelte";
  import { searchable_text } from "$lib/features/assistant/domain/session_search";
  import { session_run_states } from "$lib/features/assistant/domain/session_run_state";
  import type { Proposal } from "$lib/features/assistant/types/proposal";
  import ChatModeToggle from "$lib/features/assistant/ui/chat_mode_toggle.svelte";
  import ChatWaitIndicator from "$lib/features/assistant/ui/chat_wait_indicator.svelte";
  import ChatErrorDetail from "$lib/features/assistant/ui/chat_error_detail.svelte";
  import {
    agent_capability,
    agent_scope_copy,
    ai_error_remedy,
  } from "$lib/features/ai";
  import {
    AssistantPresence,
    AssistantSessionList,
    type RunId,
  } from "$lib/features/assistant";
  import type {
    AssistantScope,
    AssistantChatMode,
  } from "$lib/features/assistant/types/session";
  import { has_open_permission } from "$lib/features/assistant/domain/open_permission";
  import { follows_after_scroll } from "$lib/features/assistant/domain/transcript_follow";
  import { message_changed_files } from "$lib/features/assistant/domain/message_changed_files";
  import { scope_phrase } from "$lib/features/assistant/domain/chat_scope";
  import {
    build_question,
    resolve_questions,
  } from "$lib/shared/domain/prompt_recipes";

  const { stores, services, action_registry } = use_app_context();

  const rag = stores.assistant_chat;
  const providers = $derived(stores.ui.editor_settings.ai_providers);
  const provider_id = $derived(
    rag.provider_id ||
      stores.ui.editor_settings.ai_default_provider_id ||
      (providers[0]?.id ?? ""),
  );
  const sessions = $derived(stores.assistant_sessions.summaries);

  // Coverage the pass cannot finish, said the same way in the banner above the
  // transcript and in the composer's placeholder: how much of the embeddable set
  // is done, and how many indexed files the pass never selects.
  const partial_coverage = $derived(
    rag.readiness.state === "partial"
      ? `${rag.readiness.embedded} of ${rag.readiness.total} notes embedded · ${rag.readiness.skipped} files skipped`
      : null,
  );

  const active_note_path = $derived(
    stores.editor.open_note ? String(stores.editor.open_note.meta.path) : null,
  );

  // tool-call replay messages are persisted for the native agent loop, not shown
  const visible_messages = $derived(
    rag.messages.filter((m) => m.role !== "tool"),
  );

  let transcript_element = $state<HTMLElement>();
  let messages_element = $state<HTMLElement>();
  let composer = $state<ReturnType<typeof ChatInput>>();
  let is_following = $state(true);
  // The cards of a reply come below its text, and the text stays in view.
  let is_paused_for_cards = false;
  let last_top = 0;

  function go_to_end() {
    is_following = true;
    const element = transcript_element;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    last_top = element.scrollTop;
  }

  function keep_to_end() {
    if (is_following) go_to_end();
  }

  function on_transcript_scroll() {
    const element = transcript_element;
    if (!element) return;
    const { scrollTop: top, scrollHeight, clientHeight } = element;
    is_following = follows_after_scroll(is_following, {
      previous_top: last_top,
      top,
      distance_to_end: scrollHeight - top - clientHeight,
    });
    if (top !== last_top) is_paused_for_cards = false;
    last_top = top;
  }

  // The wait indicator renders after the message loop, and the queue takes height
  // from the transcript, so a message count alone misses the submit that only
  // produces one of those.
  const transcript_signal = $derived(
    [
      visible_messages.length,
      rag.is_loading,
      rag.streaming_id,
      rag.queued_prompts.length,
    ].join("|"),
  );

  $effect(() => {
    void transcript_signal;
    void tick().then(keep_to_end);
  });

  // Another chat, or the transcript shown again, starts at its end.
  $effect(() => {
    void rag.active_id;
    if (!transcript_element) return;
    is_following = true;
    void tick().then(keep_to_end);
  });

  // The answer grows inside one message, and the composer grows into the
  // transcript. Neither changes the signal above.
  $effect(() => {
    if (!transcript_element || !messages_element) return;
    const observer = new ResizeObserver(keep_to_end);
    observer.observe(transcript_element);
    observer.observe(messages_element);
    return () => observer.disconnect();
  });

  const is_waiting_for_approval = $derived(
    has_open_permission(
      rag.messages.find((m) => m.id === rag.streaming_id)?.tool_events,
    ),
  );

  async function show_permission_prompt() {
    show_sessions = false;
    // The first tick mounts the transcript, which then goes to its end.
    await tick();
    await tick();
    transcript_element
      ?.querySelector('[data-testid="permission-prompt"]')
      ?.scrollIntoView({ block: "center" });
  }

  let show_sessions = $state(false);

  // A chat can be opened from outside the panel, also the one that is open
  // already. A delete leaves no open chat, and the list stays for the next one.
  $effect(() => {
    void rag.revision;
    if (untrack(() => rag.active_id) !== null) show_sessions = false;
  });

  const templates = $derived(
    resolve_questions(stores.ui.editor_settings.ai_question_recipes).map(
      (recipe) => ({
        id: recipe.id,
        label: recipe.label,
        query: build_question(recipe, scope_phrase(rag.scope)),
      }),
    ),
  );

  function ask(question: string) {
    is_following = true;
    void action_registry.execute(ACTION_IDS.rag_ask, question);
  }

  function retry() {
    is_following = true;
    void action_registry.execute(ACTION_IDS.rag_retry);
  }

  const MENTION_SUGGEST_LIMIT = 8;

  async function suggest_notes(
    partial: string,
  ): Promise<Array<{ path: string; title: string }>> {
    const result = await services.search.suggest_wiki_links(partial);
    const notes: Array<{ path: string; title: string }> = [];
    for (const suggestion of result.results) {
      if (suggestion.kind !== "existing") continue;
      notes.push({
        path: suggestion.note.path,
        title: suggestion.note.title,
      });
      if (notes.length === MENTION_SUGGEST_LIMIT) break;
    }
    return notes;
  }

  let sources_open = $state(false);
  // statement form: the vite ssr transform drops the parens in
  // `a && (b || c)`, evaluating `c` even when the guard fails
  const show_pending_sources = $derived.by(() => {
    if (rag.loading_stage !== "generating") return false;
    if (rag.pending_sources === null) return false;
    return rag.is_loading || rag.streaming_id !== null;
  });

  $effect(() => {
    if (rag.pending_sources === null) sources_open = false;
  });

  function open_source(note_path: string) {
    void action_registry.execute(ACTION_IDS.rag_open_citation, note_path);
  }

  function stop() {
    void action_registry.execute(ACTION_IDS.rag_stop);
  }

  function stop_run(run_id: RunId) {
    void action_registry.execute(ACTION_IDS.assistant_stop_run, run_id);
  }

  function clear_runs() {
    void action_registry.execute(ACTION_IDS.assistant_clear_runs);
  }

  const pending_proposal_count = $derived(
    stores.assistant_proposals.reviewable.length,
  );

  function open_proposals() {
    void action_registry.execute(ACTION_IDS.assistant_open_proposals);
  }

  // Editable-type check runs through the document service so the assistant
  // slice never imports the document feature. Viewer-only probe (no content
  // read): the chip's visibility must not recompute per keystroke; content is
  // resolved fresh at attach/submit anyway.
  const active_document = $derived.by(() => {
    const tab = stores.tab.active_tab;
    if (!tab || tab.kind !== "document") return null;
    const target = services.document.get_document_edit_target(tab.id);
    return target ? { path: target.file_path, title: target.file_title } : null;
  });

  const attached_document = $derived(rag.attached_document);
  const attached_open = $derived(
    attached_document !== null &&
      stores.tab.tabs.some(
        (t) => t.kind === "document" && t.file_path === attached_document.path,
      ),
  );

  const can_edit = $derived(
    (attached_document !== null && attached_open) ||
      active_document !== null ||
      active_note_path !== null,
  );

  function attach_document() {
    void action_registry.execute(ACTION_IDS.assistant_attach_document);
  }

  function detach_document() {
    void action_registry.execute(ACTION_IDS.assistant_detach_document);
  }

  function edit_open_tab(instructions: string) {
    is_following = true;
    void action_registry.execute(
      ACTION_IDS.assistant_edit_open_tab,
      instructions,
    );
  }

  const capability = $derived.by(() => {
    const config = providers.find((p) => p.id === provider_id);
    return config ? agent_capability(config) : null;
  });
  const agent_supported = $derived(capability !== null);
  const scope_copy = $derived(
    capability !== null ? agent_scope_copy(capability) : null,
  );

  function set_mode(mode: AssistantChatMode) {
    void action_registry.execute(ACTION_IDS.rag_set_mode, mode);
  }

  function set_auto_approve(enabled: boolean) {
    void action_registry.execute(
      ACTION_IDS.assistant_set_auto_approve,
      enabled,
    );
  }

  const vault_path = $derived(String(stores.vault.vault?.path ?? ""));
  const session_files = $derived(rag.active?.changed_files ?? []);
  const proposals_by_run = $derived.by(() => {
    const by_run = new Map<RunId, Proposal[]>();
    for (const proposal of stores.assistant_proposals.proposals) {
      const { run_id } = proposal.origin;
      if (run_id === null) continue;
      by_run.set(run_id, [...(by_run.get(run_id) ?? []), proposal]);
    }
    return by_run;
  });

  const last_turn = $derived.by(() => {
    const start = visible_messages.findLastIndex((m) => m.role === "user");
    return {
      question_id: visible_messages[start]?.id ?? null,
      cards: visible_messages
        .slice(start + 1)
        .flatMap((m) => proposals_by_run.get(m.run_id ?? "") ?? []).length,
    };
  });

  // A reply that comes together with its cards was never in view.
  function show_answer_end() {
    const element = transcript_element;
    const line = [
      ...(messages_element?.querySelectorAll(
        '[data-testid="chat-message-turn-end"]',
      ) ?? []),
    ].at(-1);
    if (!element || !line) return;
    const hidden =
      line.getBoundingClientRect().bottom -
      element.getBoundingClientRect().bottom;
    if (hidden <= 0) return;
    element.scrollTop += hidden;
    last_top = element.scrollTop;
  }

  async function pause_for_cards() {
    is_following = false;
    is_paused_for_cards = true;
    await tick();
    show_answer_end();
    // All of a short transcript can be in view, and then it is at its end.
    on_transcript_scroll();
  }

  let seen_turn: typeof last_turn | null = null;
  $effect(() => {
    const seen = seen_turn;
    seen_turn = last_turn;
    if (seen?.question_id !== last_turn.question_id) {
      if (is_paused_for_cards) is_following = true;
      is_paused_for_cards = false;
      return;
    }
    if (last_turn.cards > seen.cards && untrack(() => is_following)) {
      void pause_for_cards();
    }
  });

  const provider_name = $derived(
    providers.find((p) => p.id === provider_id)?.name ?? "the AI provider",
  );

  const is_empty = $derived(visible_messages.length === 0 && !rag.is_loading);
  const ai_enabled = $derived(stores.ui.editor_settings.ai_enabled);

  function check_provider() {
    void action_registry.execute(ACTION_IDS.rag_check_provider);
  }

  // The empty chat is where a missing provider must show, before a question is
  // spent on it.
  $effect(() => {
    void provider_id;
    void providers;
    if (!is_empty || show_sessions || !ai_enabled) return;
    untrack(check_provider);
  });

  const missing_provider = $derived.by(() => {
    if (!ai_enabled) return "The AI assistant is off. Turn it on in Settings.";
    const check = rag.provider_check;
    return check?.status === "missing" ? check.reason : null;
  });

  const provider_hint = $derived.by(() => {
    const check = rag.provider_check;
    if (check?.status === "checking") return "Checking the AI provider…";
    if (check?.status === "ready") return `${check.provider_name} is ready`;
    return undefined;
  });

  function open_ai_settings() {
    void action_registry.execute(ACTION_IDS.settings_open, "ai");
  }

  function open_terminal() {
    void action_registry.execute(ACTION_IDS.terminal_open);
  }

  const error_remedy = $derived.by(() => {
    const provider = providers.find((p) => p.id === provider_id);
    const raw = rag.error_detail ?? rag.error;
    return provider && raw ? ai_error_remedy(raw, provider) : null;
  });

  async function edit_message(message_id: string) {
    await action_registry.execute(ACTION_IDS.rag_edit_message, message_id);
    await tick();
    composer?.focus();
  }

  async function edit_queued_prompt(id: string) {
    await action_registry.execute(ACTION_IDS.rag_edit_queued_prompt, id);
    await tick();
    composer?.focus();
  }

  function remove_queued_prompt(id: string) {
    void action_registry.execute(ACTION_IDS.rag_remove_queued_prompt, id);
    composer?.focus();
  }

  function send_queued_prompts() {
    is_following = true;
    void action_registry.execute(ACTION_IDS.rag_send_queued_prompts);
  }

  function persist_active_session() {
    const vault_id =
      stores.assistant_sessions.vault_id ?? stores.vault.vault?.id;
    const session = rag.active_id
      ? stores.assistant_sessions.get_loaded(rag.active_id)
      : null;
    if (!vault_id || !session) return;
    void services.assistant_sessions.save_session(vault_id, session);
  }

  function change_provider(id: string) {
    rag.set_provider(id);
    const config = providers.find((p) => p.id === id);
    if (
      rag.mode === "agent" &&
      !(config && agent_capability(config) !== null)
    ) {
      set_mode("ask");
    }
    persist_active_session();
  }

  const chat_model = $derived(
    rag.model_choice?.provider_id === provider_id
      ? rag.model_choice.model
      : null,
  );
  const agent_note_path = $derived(
    agent_open_note_path(stores.editor.open_note, stores.tab.active_tab),
  );

  function change_model(model: string | null) {
    rag.set_model(model === null ? null : { provider_id, model });
    persist_active_session();
  }

  function change_omit_open_note(omit: boolean) {
    rag.set_omit_open_note(omit);
    persist_active_session();
  }

  function change_scope(scope: AssistantScope) {
    rag.set_scope(scope);
    persist_active_session();
  }

  function new_chat() {
    show_sessions = false;
    void action_registry.execute(ACTION_IDS.rag_new_chat);
  }

  function switch_to(id: string) {
    show_sessions = false;
    void action_registry.execute(ACTION_IDS.rag_switch_session, id);
  }

  function remove_session(id: string) {
    void action_registry.execute(ACTION_IDS.rag_delete_session, id);
  }

  function read_session_text(id: string): Promise<string | null> {
    const loaded = stores.assistant_sessions.get_loaded(id);
    if (loaded) return Promise.resolve(searchable_text(loaded.messages));
    const { vault_id } = stores.assistant_sessions;
    if (!vault_id) return Promise.resolve(null);
    return services.assistant_sessions.read_text(vault_id, id);
  }

  function rename_session(id: string, title: string) {
    void action_registry.execute(ACTION_IDS.rag_rename_session, id, title);
  }
</script>

{#snippet sources_strip()}
  {#if rag.pending_sources}
    <CollapsibleSection
      title="Sources"
      count={rag.pending_sources.length}
      open={sources_open}
      on_toggle={() => (sources_open = !sources_open)}
    >
      <div class="flex flex-col gap-0.5 pb-2">
        {#each rag.pending_sources as source (source.note_path)}
          <button
            type="button"
            class="flex items-center gap-2 rounded px-1 py-1 text-left text-xs hover:bg-accent hover:text-accent-foreground"
            onclick={() => open_source(source.note_path)}
          >
            <FileText class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate">{source.title}</span>
            <span class="truncate text-muted-foreground"
              >{source.note_path}</span
            >
            {#if source.pinned}
              <span class="shrink-0 text-muted-foreground">pinned</span>
            {/if}
            {#if source.truncated}
              <span class="shrink-0 text-muted-foreground">truncated</span>
            {/if}
          </button>
        {/each}
      </div>
    </CollapsibleSection>
  {/if}
{/snippet}

<div class="flex h-full min-w-0 flex-col" data-assistant-panel-root>
  <div class="flex items-start justify-between gap-2 border-b px-3 py-1">
    <div
      class="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 whitespace-nowrap"
    >
      <span class="py-1 text-xs font-medium text-muted-foreground"
        >Vault Chat</span
      >
      <AssistantPresence
        runs={stores.assistant_runs.all}
        on_stop={stop_run}
        {pending_proposal_count}
        on_open_proposals={open_proposals}
        on_open_session={(id) =>
          void action_registry.execute(ACTION_IDS.assistant_open_session, id)}
        on_clear={clear_runs}
      />
      {#if rag.mode === "agent" && scope_copy !== null}
        <span
          class="rounded-full border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
          title={scope_copy.badge_title}
        >
          {scope_copy.badge}
        </span>
      {/if}
      {#if sessions.length > 0}
        <Button
          variant="ghost"
          size="xs"
          class={show_sessions ? "bg-accent" : ""}
          data-testid="chat-panel-history"
          onclick={() => (show_sessions = !show_sessions)}
        >
          <History class="size-3.5" />
          {sessions.length}
        </Button>
      {/if}
      {#if pending_proposal_count > 0}
        <Button
          variant="ghost"
          size="xs"
          title="Review proposals"
          data-testid="chat-panel-review-proposals"
          onclick={open_proposals}
        >
          <FileDiff class="size-3.5" />
          {pending_proposal_count}
        </Button>
      {/if}
    </div>
    <Button variant="ghost" size="xs" class="shrink-0" onclick={new_chat}>
      <SquarePen class="size-3.5" />
      New chat
    </Button>
  </div>

  {#if rag.readiness.state === "indexing"}
    <div
      class="flex items-center gap-2 border-b bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <Loader2 class="size-3.5 shrink-0 animate-spin" />
      Indexing your vault — answers may be incomplete ({rag.readiness.embedded}
      of {rag.readiness.total} notes)
    </div>
  {:else if rag.readiness.state === "partial"}
    <div
      class="flex items-center gap-2 border-b bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <AlertCircle class="size-3.5 shrink-0" />
      {partial_coverage}
    </div>
  {:else if rag.readiness.state === "unavailable"}
    <div
      class="flex items-center gap-2 border-b bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <AlertCircle class="size-3.5 shrink-0" />
      Couldn't check the vault index — answers may be incomplete ({rag.readiness
        .reason})
    </div>
  {/if}

  {#if show_sessions}
    <div class="flex-1 overflow-y-auto p-2">
      <AssistantSessionList
        {sessions}
        active_id={rag.active_id}
        on_open={switch_to}
        on_rename={rename_session}
        on_delete={remove_session}
        read_text={read_session_text}
        run_states={session_run_states(stores.assistant_runs.all)}
      />
    </div>
  {:else}
    <div
      class="flex-1 select-text overflow-y-auto p-2"
      data-testid="chat-transcript"
      bind:this={transcript_element}
      onscroll={on_transcript_scroll}
    >
      {#if is_empty && missing_provider !== null}
        <div class="flex h-full items-center justify-center">
          <EmptyMessage icon={MessagesSquare} text={missing_provider}>
            <div class="flex flex-wrap justify-center gap-1">
              <Button variant="outline" size="sm" onclick={open_ai_settings}>
                Open AI settings
              </Button>
              {#if ai_enabled}
                <Button variant="ghost" size="sm" onclick={check_provider}>
                  Check again
                </Button>
              {/if}
            </div>
          </EmptyMessage>
        </div>
      {:else if is_empty}
        <div class="flex h-full items-center justify-center">
          <EmptyMessage
            icon={MessagesSquare}
            {...provider_hint ? { hint: provider_hint } : {}}
            text={rag.mode === "agent"
              ? (scope_copy?.empty_state ??
                "Agent edits files in your vault. Safe mode limits it to note tools.")
              : "Ask anything about your vault"}
          >
            <div class="flex flex-wrap justify-center gap-1">
              {#each templates as template (template.id)}
                <button
                  type="button"
                  class="rounded-md border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  title={template.query}
                  onclick={() => ask(template.query)}
                >
                  {template.label}
                </button>
              {/each}
            </div>
          </EmptyMessage>
        </div>
      {:else}
        <div class="flex flex-col gap-2.5" bind:this={messages_element}>
          {#each visible_messages as message (message.id)}
            {#if show_pending_sources && message.id === rag.streaming_id}
              {@render sources_strip()}
            {/if}
            <AssistantMessage
              {message}
              is_streaming={message.id === rag.streaming_id}
              on_edit={(id) => void edit_message(id)}
              transcript={transcript_element}
              changed_files={message_changed_files(
                message,
                session_files,
                vault_path,
              )}
              standing_grants={rag.standing_grants}
              proposals={proposals_by_run.get(message.run_id ?? "") ?? []}
            />
          {/each}

          {#if show_pending_sources && rag.streaming_id === null}
            {@render sources_strip()}
          {/if}

          {#if rag.is_loading}
            <ChatWaitIndicator stage={rag.loading_stage} {provider_name} />
          {/if}

          {#if rag.error}
            <div
              class="flex flex-col gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm"
            >
              <div class="flex items-center gap-2 text-destructive">
                <AlertCircle class="size-4" />
                {rag.error}
              </div>
              {#if rag.error_detail}
                <ChatErrorDetail detail={rag.error_detail} />
              {/if}
              <div class="flex flex-wrap gap-1">
                {#if rag.last_question}
                  <Button variant="outline" size="sm" onclick={retry}>
                    Retry
                  </Button>
                {/if}
                {#if error_remedy === "settings"}
                  <Button variant="ghost" size="sm" onclick={open_ai_settings}>
                    Open AI settings
                  </Button>
                {:else if error_remedy === "terminal"}
                  <Button variant="ghost" size="sm" onclick={open_terminal}>
                    Open terminal
                  </Button>
                {/if}
              </div>
            </div>
          {/if}
        </div>
        {#if !is_following}
          <div class="pointer-events-none sticky bottom-0 flex justify-center">
            <Button
              variant="outline"
              size="xs"
              class="pointer-events-auto bg-background"
              data-testid="chat-jump-to-latest"
              onclick={go_to_end}
            >
              <ArrowDown class="size-3.5" />
              Jump to latest
            </Button>
          </div>
        {/if}
      {/if}
    </div>
  {/if}

  {#if is_waiting_for_approval}
    <button
      type="button"
      class="flex items-center gap-2 border-t px-3 py-1.5 text-left text-xs text-foreground hover:bg-accent hover:text-accent-foreground"
      data-testid="chat-waiting-for-approval"
      onclick={() => void show_permission_prompt()}
    >
      <AlertCircle class="size-3.5 shrink-0" />
      Waiting for your approval. Show the request
    </button>
  {/if}

  {#if rag.queued_prompts.length > 0}
    <ChatQueue
      prompts={rag.queued_prompts}
      is_running={stores.op.is_pending(chat_op_key(rag.active_id))}
      on_edit={(id) => void edit_queued_prompt(id)}
      on_remove={remove_queued_prompt}
      on_send={send_queued_prompts}
    />
  {/if}

  <ChatModeToggle
    mode={rag.mode}
    auto_approve={rag.auto_approve}
    {agent_supported}
    auto_approve_hint={scope_copy?.auto_approve_hint ?? ""}
    on_set_mode={set_mode}
    on_set_auto_approve={set_auto_approve}
  />

  {#if rag.mode === "agent"}
    <ChatFollowToggle
      enabled={rag.follow_edits}
      on_change={(enabled) => (rag.follow_edits = enabled)}
    />
  {/if}

  <ChatInput
    bind:this={composer}
    bind:draft={() => rag.draft, (text) => rag.set_draft(text)}
    is_stopping={rag.is_stopping}
    {providers}
    {provider_id}
    {suggest_notes}
    scope={rag.scope}
    folder_paths={stores.notes.folder_paths}
    tags={stores.tag.promoted_tags}
    saved_views={stores.bases.saved_views}
    {active_note_path}
    is_loading={rag.is_loading}
    is_streaming={rag.streaming_id !== null}
    readiness_state={rag.readiness.state}
    readiness_detail={partial_coverage}
    mode={rag.mode}
    on_submit={ask}
    on_stop={stop}
    on_provider_change={change_provider}
    on_scope_change={change_scope}
    {active_document}
    {attached_document}
    {attached_open}
    on_attach_document={attach_document}
    on_detach_document={detach_document}
    can_edit={rag.mode !== "agent" && can_edit}
    on_edit={edit_open_tab}
    restore_text={rag.composer_restore}
    on_restore_consumed={() => rag.clear_composer_restore()}
    {chat_model}
    agent_picks_model={rag.mode === "agent" && capability?.backend === "acp"}
    on_model_change={change_model}
    {agent_note_path}
    omit_open_note={rag.omit_open_note}
    on_omit_open_note_change={change_omit_open_note}
  />
</div>
