<script lang="ts">
  import MessagesSquare from "@lucide/svelte/icons/messages-square";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";
  import AssistantMarkdown from "$lib/features/assistant/ui/assistant_markdown.svelte";
  import ToolCallCard from "$lib/features/assistant/ui/tool_call_card.svelte";
  import { message_changed_files } from "$lib/features/assistant/domain/message_changed_files";
  import { turn_end_line } from "$lib/features/assistant/domain/turn_end_line";
  import type { AssistantSession } from "$lib/features/assistant/types/session";

  interface Props {
    session: AssistantSession | null;
    vault?: { id: string; path: string } | null;
    is_live?: boolean;
    on_open_path?: ((path: string) => void) | undefined;
    on_open_url?: ((href: string) => void) | undefined;
  }

  let {
    session,
    vault = null,
    is_live = false,
    on_open_path,
    on_open_url,
  }: Props = $props();

  // tool-call replay messages are persisted for the agent loop, not shown
  const visible_messages = $derived(
    (session?.messages ?? [])
      .filter((message) => message.role !== "tool")
      .map((message) => ({
        message,
        citations: new Map(
          message.citations.map((citation) => [citation.index, citation]),
        ),
        files: message_changed_files(
          message,
          session?.changed_files ?? [],
          vault?.path ?? "",
        ),
        end_line: turn_end_line(message),
      })),
  );
  const live_message_id = $derived(
    is_live ? visible_messages.at(-1)?.message.id : undefined,
  );
</script>

<div class="AssistantSessionTabView" data-testid="assistant-session-tab">
  {#if !session}
    <EmptyMessage
      icon={MessagesSquare}
      text="This conversation is no longer available"
      hint="Older sessions are cleared automatically. Start a new conversation to pick the thread back up."
    />
  {:else}
    <header class="AssistantSessionTabView__header">
      <h1
        class="AssistantSessionTabView__title"
        data-testid="assistant-session-title"
      >
        {session.title}
      </h1>
      <p class="AssistantSessionTabView__meta">
        <span data-testid="assistant-session-kind">{session.kind}</span>
        <span aria-hidden="true">·</span>
        <span>{session.provider_id}</span>
      </p>
    </header>

    {#if visible_messages.length === 0}
      <EmptyMessage
        icon={MessagesSquare}
        text="No messages yet"
        hint="This conversation has not started."
      />
    {:else}
      <ol class="AssistantSessionTabView__transcript">
        {#each visible_messages as { message, citations, files, end_line } (message.id)}
          <li
            class="AssistantSessionTabView__message"
            data-testid="assistant-session-message"
            data-role={message.role}
          >
            <span class="AssistantSessionTabView__role">{message.role}</span>
            {#if message.role === "user"}
              <!-- verbatim, like the chat composer's own bubble: what was typed
                   is the record, not markdown the assistant authored -->
              <div class="AssistantSessionTabView__content">
                {message.content}
              </div>
            {:else}
              {#each message.tool_events ?? [] as event, index (index)}
                <ToolCallCard
                  {event}
                  open_vault_id={vault?.id ?? ""}
                  live={message.id === live_message_id}
                  on_open_path={(path) => on_open_path?.(path)}
                />
              {/each}
              <AssistantMarkdown
                content={message.content}
                {citations}
                on_citation={(citation) => on_open_path?.(citation.note_path)}
                {on_open_path}
                {on_open_url}
              />
              {#if message.error}
                <span class="select-text text-xs text-destructive"
                  >Failed: {message.error}</span
                >
                {#if message.error_detail}
                  <pre
                    class="max-h-48 select-text overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono text-xs text-muted-foreground">{message.error_detail}</pre>
                {/if}
              {/if}
              {#if end_line && message.id !== live_message_id}
                <span
                  class="text-xs text-muted-foreground"
                  data-testid="chat-message-turn-end">{end_line}</span
                >
              {/if}
              {#if files.length > 0}
                <span class="text-xs font-medium text-muted-foreground"
                  >Changed files</span
                >
                {#each files as path (path)}
                  <button
                    type="button"
                    class="self-start truncate rounded px-1 py-1 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                    data-testid="changed-file"
                    onclick={() => on_open_path?.(path)}
                  >
                    {path}
                  </button>
                {/each}
              {/if}
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  {/if}
</div>

<style>
  .AssistantSessionTabView {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-4);
    gap: var(--space-4);
  }

  .AssistantSessionTabView__header {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding-bottom: var(--space-3);
    border-bottom: 1px solid var(--border);
  }

  .AssistantSessionTabView__title {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--foreground);
  }

  .AssistantSessionTabView__meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .AssistantSessionTabView__transcript {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    list-style: none;
  }

  .AssistantSessionTabView__message {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .AssistantSessionTabView__role {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--muted-foreground);
    text-transform: capitalize;
  }

  .AssistantSessionTabView__content {
    font-size: var(--text-sm);
    color: var(--foreground);
    white-space: pre-wrap;
  }
</style>
