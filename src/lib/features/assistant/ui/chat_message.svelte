<script lang="ts">
  import {
    AlertCircle,
    Check,
    Copy,
    FileText,
    GitBranch,
    PenLine,
    Plus,
    RefreshCw,
  } from "@lucide/svelte";
  import { tick } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import CollapsibleSection from "$lib/components/ui/collapsible_section.svelte";
  import ToolCallCard from "$lib/features/assistant/ui/tool_call_card.svelte";
  import AssistantMarkdown from "$lib/features/assistant/ui/assistant_markdown.svelte";
  import { hold_text_below } from "$lib/features/assistant/ui/hold_text_below";
  import ChatErrorDetail from "$lib/features/assistant/ui/chat_error_detail.svelte";
  import type {
    AssistantCitation,
    AssistantMessage,
    AssistantToolEvent,
  } from "$lib/features/assistant/types/session";
  import ChatMessageProposals from "$lib/features/assistant/ui/chat_message_proposals.svelte";
  import type { Proposal } from "$lib/features/assistant/types/proposal";
  import { turn_end_line } from "$lib/features/assistant/domain/turn_end_line";
  import type { PermissionResponse } from "$lib/features/assistant/domain/permission_outcome";
  import { citations_from_tools } from "$lib/features/assistant/domain/agent_citations";
  import {
    has_open_permission,
    is_open_permission,
  } from "$lib/features/assistant/domain/open_permission";
  import { dropped_mentions_notice } from "$lib/features/assistant/domain/dropped_mentions_notice";
  import { keyword_only_notice } from "$lib/features/assistant/domain/keyword_only_causes";
  import { to_vault_relative_path } from "$lib/features/assistant/domain/agent_file_ops";

  type Props = {
    message: AssistantMessage;
    is_streaming?: boolean;
    changed_files?: string[] | undefined;
    proposals?: Proposal[];
    // The requests whose "Always allow" still stands.
    standing_grants?: Pick<ReadonlyMap<string, unknown>, "has">;
    transcript?: HTMLElement | undefined;
    on_edit?: ((message_id: string) => void) | undefined;
  };
  let {
    message,
    is_streaming = false,
    changed_files,
    proposals = [],
    standing_grants = new Map(),
    transcript = undefined,
    on_edit = undefined,
  }: Props = $props();

  const { stores, action_registry } = use_app_context();

  const current_title = $derived(
    stores.editor.open_note?.meta.title ||
      stores.editor.open_note?.meta.name ||
      "",
  );

  const vault_path = $derived(String(stores.vault.vault?.path ?? ""));

  const display_citations = $derived(
    message.citations.length > 0
      ? message.citations
      : citations_from_tools(message.tool_events ?? [], vault_path),
  );

  const citation_map = $derived(
    new Map(display_citations.map((c) => [c.index, c])),
  );

  const stats = $derived(message.context_stats);
  // statement form: the vite ssr transform drops the parens in
  // `a && (b || c)`, evaluating `c` even when the guard fails
  const show_stats = $derived.by(() => {
    if (stats === undefined) return false;
    return stats.used < stats.retrieved || stats.truncated > 0;
  });

  const keyword_only_line = $derived(
    stats?.keyword_only ? keyword_only_notice(stats.keyword_only) : null,
  );
  const dropped_mentions = $derived(stats?.dropped_mentions ?? []);

  // Ask-mode only: agent turns carry no assembled context, so they get no
  // meter rather than a token figure the transport never reports.
  const retrieval_budget = $derived.by(() => {
    const used = stats?.chars_used;
    const available = stats?.chars_available;
    if (used === undefined || available === undefined || available <= 0) {
      return null;
    }
    return {
      used,
      available,
      percent: Math.min(100, Math.round((used / available) * 100)),
    };
  });

  function open_citation(citation: AssistantCitation) {
    open_note(citation.note_path);
  }

  function insert_link(title: string) {
    if (!current_title) return;
    void action_registry.execute(ACTION_IDS.links_insert_suggested_link, title);
  }

  const is_last_reply = $derived(
    message.id === stores.assistant_chat.last_reply_id,
  );

  let copied = $state(false);

  function copy_message() {
    void action_registry.execute(
      ACTION_IDS.rag_copy_message,
      message.id,
      () => {
        copied = true;
        setTimeout(() => (copied = false), 2000);
      },
    );
  }

  function regenerate() {
    void action_registry.execute(ACTION_IDS.rag_regenerate, message.id);
  }

  function fork() {
    void action_registry.execute(ACTION_IDS.rag_fork, message.id);
  }

  let reasoning_user_open = $state<boolean | null>(null);
  const reasoning_auto_open = $derived(
    is_streaming && Boolean(message.reasoning) && message.content === "",
  );
  const reasoning_open = $derived(reasoning_user_open ?? reasoning_auto_open);

  const tool_events = $derived(message.tool_events ?? []);
  let tools_user_open = $state<boolean | null>(null);
  // A folded group hides its content, so a prompt that waits keeps it open.
  const tools_open = $derived.by(() => {
    if (is_streaming && has_open_permission(tool_events)) return true;
    return tools_user_open ?? is_streaming;
  });
  let tools_element = $state<HTMLElement>();

  $effect.pre(() => {
    void tools_open;
    if (!tools_element || !transcript) return;
    void tick().then(hold_text_below(tools_element, transcript));
  });

  // A prompt accepts one answer. An answer that never reached the agent mounts
  // the prompt again, so the user can give another.
  const failed_answers = new SvelteMap<string, number>();

  function reopen_prompt(request_id: string) {
    failed_answers.set(request_id, (failed_answers.get(request_id) ?? 0) + 1);
  }

  function manage_permissions() {
    void action_registry.execute(
      ACTION_IDS.settings_open,
      "ai_permission_grants",
    );
  }

  function undo_always_allow(event: AssistantToolEvent) {
    const request_id = event.permission?.request_id ?? "";
    if (!standing_grants.has(request_id)) {
      return undefined;
    }
    return () =>
      void action_registry.execute(
        ACTION_IDS.assistant_undo_always_allow,
        request_id,
      );
  }

  const end_line = $derived(is_streaming ? null : turn_end_line(message));

  function open_note(note_path: string) {
    void action_registry.execute(ACTION_IDS.rag_open_citation, note_path);
  }

  function open_tool_path(path: string) {
    open_note(to_vault_relative_path(vault_path, path));
  }

  function respond_permission(
    request_id: string,
    response: PermissionResponse,
  ) {
    void action_registry.execute(
      ACTION_IDS.assistant_permission_respond,
      request_id,
      response,
      () => reopen_prompt(request_id),
    );
  }

  // The same action the composer switch dispatches, so both entry points are
  // one state. It also answers this prompt: the backend decides everything
  // the session has parked when consent is switched on.
  function allow_everything(event: AssistantToolEvent) {
    const { permission } = event;
    void action_registry.execute(
      ACTION_IDS.assistant_set_auto_approve,
      true,
      () => {
        if (is_open_permission(permission))
          reopen_prompt(permission.request_id);
      },
    );
  }
</script>

{#snippet copy_button(label: string)}
  <button
    type="button"
    class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
    onclick={copy_message}
    title={copied ? "Copied" : "Copy"}
    aria-label={label}
  >
    {#if copied}
      <Check class="size-3.5" />
    {:else}
      <Copy class="size-3.5" />
    {/if}
  </button>
{/snippet}

{#if message.role === "user"}
  <div class="group/message flex flex-col gap-0.5">
    <div
      class="select-text whitespace-pre-wrap break-words rounded-md bg-muted px-2.5 py-1.5 text-sm text-foreground"
      data-testid="chat-message-user"
    >
      {message.content}
    </div>
    <div
      class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100"
    >
      {@render copy_button("Copy question")}
      <button
        type="button"
        class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        onclick={() => on_edit?.(message.id)}
        title="Edit and send again"
        aria-label="Edit question"
      >
        <PenLine class="size-3.5" />
      </button>
    </div>
  </div>
{:else}
  <div class="group/message flex flex-col gap-1.5">
    {#if message.reasoning}
      <div class="rounded-md border bg-muted/20">
        <CollapsibleSection
          title="Reasoning"
          open={reasoning_open}
          on_toggle={() => (reasoning_user_open = !reasoning_open)}
        >
          <div
            class="select-text whitespace-pre-wrap px-3 pb-2 text-xs text-muted-foreground"
          >
            {message.reasoning}
          </div>
        </CollapsibleSection>
      </div>
    {/if}
    {#if tool_events.length > 0}
      <div
        class="rounded-md border bg-muted/20"
        data-testid="chat-message-tools"
        bind:this={tools_element}
      >
        <CollapsibleSection
          title="Tool calls"
          count={tool_events.length}
          open={tools_open}
          on_toggle={() => (tools_user_open = !tools_open)}
        >
          <div class="flex select-text flex-col gap-1 px-3 pb-2">
            {#each tool_events as event, index (event.id ?? index)}
              {#key failed_answers.get(event.permission?.request_id ?? "")}
                <ToolCallCard
                  {event}
                  open_vault_id={String(stores.vault.vault?.id ?? "")}
                  on_open_path={open_tool_path}
                  live={is_streaming}
                  on_permission_respond={respond_permission}
                  on_allow_everything={() => allow_everything(event)}
                  on_manage_permissions={manage_permissions}
                  on_undo_always_allow={undo_always_allow(event)}
                />
              {/key}
            {/each}
          </div>
        </CollapsibleSection>
      </div>
    {/if}
    <AssistantMarkdown
      content={message.content}
      citations={citation_map}
      streaming={is_streaming}
      on_citation={open_citation}
      on_open_url={(href) =>
        void action_registry.execute(ACTION_IDS.shell_open_url, href)}
      on_open_path={(path) =>
        open_note(to_vault_relative_path(vault_path, path))}
    />

    {#if message.error}
      <div class="flex select-text items-start gap-2 text-xs text-destructive">
        <AlertCircle class="mt-px size-3.5 shrink-0" aria-hidden="true" />
        <span>Failed: {message.error}</span>
      </div>
      {#if message.error_detail}
        <ChatErrorDetail detail={message.error_detail} />
      {/if}
    {/if}

    {#if end_line}
      <span
        class="text-xs text-muted-foreground"
        data-testid="chat-message-turn-end">{end_line}</span
      >
    {/if}

    {#if !is_streaming}
      <div
        class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100"
      >
        {@render copy_button("Copy message")}
        {#if is_last_reply}
          <button
            type="button"
            class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            onclick={regenerate}
            title="Regenerate"
            aria-label="Regenerate reply"
          >
            <RefreshCw class="size-3.5" />
          </button>
        {/if}
        <button
          type="button"
          class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={fork}
          title="Fork chat from here"
          aria-label="Fork chat from here"
        >
          <GitBranch class="size-3.5" />
        </button>
      </div>
    {/if}

    {#if display_citations.length > 0 || show_stats || retrieval_budget || dropped_mentions.length > 0 || keyword_only_line}
      <div class="flex flex-col gap-1 border-t pt-2">
        <span class="text-xs font-medium text-muted-foreground">Sources</span>
        {#if show_stats && stats}
          <span class="text-xs text-muted-foreground"
            >Using {stats.used} of {stats.retrieved} retrieved notes{stats.truncated >
            0
              ? ` (${stats.truncated} truncated to fit)`
              : ""}</span
          >
        {/if}
        {#if dropped_mentions.length > 0}
          <span class="text-xs text-muted-foreground"
            >{dropped_mentions_notice(dropped_mentions)}</span
          >
        {/if}
        {#if retrieval_budget}
          <div
            class="flex flex-col gap-1"
            title="Characters of retrieved vault notes sent this turn, against the Ask retrieval budget. Not the model's token window."
          >
            <span class="text-xs text-muted-foreground"
              >Retrieval budget {retrieval_budget.percent}% used ({retrieval_budget.used}
              of {retrieval_budget.available} characters)</span
            >
            <div
              class="h-1 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label="Ask retrieval budget used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={retrieval_budget.percent}
            >
              <div
                class="h-full rounded-full bg-primary"
                style:width="{retrieval_budget.percent}%"
              ></div>
            </div>
          </div>
        {/if}
        {#each display_citations as citation (citation.index)}
          <div class="group flex min-w-0 items-center gap-1">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left text-xs hover:bg-accent hover:text-accent-foreground"
              onclick={() => open_citation(citation)}
            >
              <span class="text-muted-foreground">[{citation.index}]</span>
              <FileText class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate">{citation.title}</span>
              <span class="truncate text-muted-foreground"
                >{citation.note_path}</span
              >
            </button>
            <button
              type="button"
              class="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-default disabled:opacity-0"
              onclick={() => insert_link(citation.title)}
              disabled={!current_title}
              title="Insert link"
              aria-label="Insert link"
            >
              <Plus class="size-3.5" />
            </button>
          </div>
        {/each}
        {#if keyword_only_line}
          <span class="text-xs text-muted-foreground">{keyword_only_line}</span>
        {/if}
      </div>
    {/if}

    {#if changed_files && changed_files.length > 0}
      <div
        class="flex flex-col gap-1 border-t pt-2"
        data-testid="chat-message-changed-files"
      >
        <span class="text-xs font-medium text-muted-foreground"
          >Changed files</span
        >
        {#each changed_files as path (path)}
          <button
            type="button"
            class="flex items-center gap-2 rounded px-1 py-1 text-left text-xs hover:bg-accent hover:text-accent-foreground"
            data-testid="changed-file"
            onclick={() => open_note(path)}
          >
            <FileText class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate">{path}</span>
          </button>
        {/each}
      </div>
    {/if}

    {#if proposals.length > 0}
      <ChatMessageProposals {proposals} on_open_path={open_note} />
    {/if}
  </div>
{/if}
