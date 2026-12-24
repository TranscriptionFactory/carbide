<script lang="ts">
  import { untrack } from "svelte";
  import { ChevronDown, ChevronRight, Loader2 } from "@lucide/svelte";
  import { Input } from "$lib/components/ui/input";
  import AssistantSessionKindFilter from "./assistant_session_kind_filter.svelte";
  import AssistantSessionRow from "./assistant_session_row.svelte";
  import { KIND_GLYPHS } from "$lib/features/assistant/domain/kind_glyphs";
  import {
    has_words,
    search_words,
  } from "$lib/features/assistant/domain/session_search";
  import type { SessionRunState } from "$lib/features/assistant/domain/session_run_state";
  import {
    SessionTextSearch,
    type SessionTextReader,
  } from "$lib/features/assistant/ui/session_text_search.svelte";
  import type {
    AssistantSessionKind,
    AssistantSessionSummary,
  } from "$lib/features/assistant/types/session";

  type KindFilter = AssistantSessionKind | "all";

  interface Props {
    sessions: AssistantSessionSummary[];
    active_id?: string | null;
    on_open: (id: string) => void;
    on_rename: (id: string, title: string) => void;
    on_delete: (id: string) => void;
    // The text of one chat, or null when it cannot be read.
    read_text: SessionTextReader;
    run_states?: Map<string, SessionRunState>;
    now?: () => number;
  }

  let {
    sessions,
    active_id = null,
    on_open,
    on_rename,
    on_delete,
    read_text,
    run_states = new Map(),
    now = () => Date.now(),
  }: Props = $props();

  const EMPTY_TEXT: Record<KindFilter, string> = {
    all: "No sessions yet",
    inline: "No inline sessions yet",
    note: "No note sessions yet",
    chat: "No chat sessions yet",
  };

  let filter = $state<KindFilter>("all");
  // Expanded by default: a collapsed group reads as "there are no inline
  // sessions" to anyone who has not found the disclosure, which is the whole
  // complaint the grouping was meant to answer.
  let inline_expanded = $state(true);
  let renaming_id = $state<string | null>(null);
  let rename_draft = $state("");

  const now_ms = $derived(now());

  const of_kind = $derived(
    sessions
      .filter((session) => filter === "all" || session.kind === filter)
      .sort((a, b) => b.updated_at - a.updated_at),
  );

  const search = new SessionTextSearch((id) => read_text(id));
  let query = $state("");
  const words = $derived(search_words(query));
  const matching = $derived(
    words.length === 0
      ? of_kind
      : of_kind.filter(
          ({ id, title }) => has_words(title, words) || search.excerpts.has(id),
        ),
  );

  // A turn that streams changes its summary all the time, so only another query
  // or another set of chats starts the search again.
  const searched_ids = $derived(
    of_kind
      .map(({ id }) => id)
      .sort()
      .join("|"),
  );
  $effect(() => {
    void searched_ids;
    const text = query;
    untrack(() => void search.run(text, of_kind));
    return () => {
      search.stop();
    };
  });

  const unread_text = $derived(
    search.unread_count === 1
      ? "The text of 1 chat could not be read."
      : `The text of ${String(search.unread_count)} chats could not be read.`,
  );
  const empty_text = $derived.by(() => {
    if (words.length === 0) return EMPTY_TEXT[filter];
    return search.is_running ? null : `No chat contains "${query.trim()}"`;
  });

  // Inline sessions are grouped only when they would otherwise be noise among
  // the other kinds (R3); under their own filter they are the whole list.
  const groups_inline = $derived(filter === "all");

  const rows = $derived(
    groups_inline
      ? matching.filter((session) => session.kind !== "inline")
      : matching,
  );

  const inline_rows = $derived(
    groups_inline
      ? matching.filter((session) => session.kind === "inline")
      : [],
  );

  function select_filter(kind: KindFilter) {
    filter = kind;
    renaming_id = null;
  }

  function begin_rename(id: string) {
    renaming_id = id;
    rename_draft = sessions.find((session) => session.id === id)?.title ?? "";
  }

  function commit_rename(id: string, title: string) {
    const next = title.trim();
    if (next === "") return;
    on_rename(id, next);
    renaming_id = null;
  }

  function cancel_rename() {
    renaming_id = null;
  }
</script>

{#snippet session_row(session: AssistantSessionSummary)}
  <AssistantSessionRow
    {session}
    active={session.id === active_id}
    renaming={renaming_id === session.id}
    draft={rename_draft}
    {now_ms}
    excerpt={words.length === 0 ? "" : (search.excerpts.get(session.id) ?? "")}
    run_state={run_states.get(session.id) ?? null}
    {on_open}
    {on_delete}
    on_begin_rename={begin_rename}
    on_draft_change={(title) => (rename_draft = title)}
    on_commit_rename={commit_rename}
    on_cancel_rename={cancel_rename}
  />
{/snippet}

<div class="flex flex-col" data-testid="assistant-session-list">
  <div class="px-3 pt-2">
    <Input
      type="search"
      bind:value={query}
      class="h-7 text-xs"
      placeholder="Search titles and text"
      aria-label="Search chat history"
      data-testid="assistant-session-search"
    />
  </div>
  <AssistantSessionKindFilter selected={filter} on_select={select_filter} />

  <div role="status" class="px-3 text-xs text-muted-foreground">
    {#if search.is_running}
      <span
        class="flex items-center gap-1.5 pb-2"
        data-testid="assistant-session-searching"
      >
        <Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
        Searching the text of your chats…
      </span>
    {:else if words.length > 0 && search.unread_count > 0}
      <span class="block pb-2" data-testid="assistant-session-unread"
        >{unread_text}</span
      >
    {/if}
  </div>

  {#if rows.length === 0 && inline_rows.length === 0}
    {#if empty_text !== null}
      <p
        class="px-3 py-2 text-xs text-muted-foreground"
        data-testid="assistant-session-empty"
      >
        {empty_text}
      </p>
    {/if}
  {:else}
    <div class="flex flex-col gap-0.5 px-2 pb-2">
      {#each rows as session (session.id)}
        {@render session_row(session)}
      {/each}
    </div>

    {#if inline_rows.length > 0}
      <div class="border-t" data-testid="assistant-inline-group">
        <button
          type="button"
          class="flex w-full items-center gap-1 px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          data-testid="assistant-inline-group-toggle"
          aria-expanded={inline_expanded}
          onclick={() => (inline_expanded = !inline_expanded)}
        >
          {#if inline_expanded}
            <ChevronDown class="size-3.5 shrink-0" />
          {:else}
            <ChevronRight class="size-3.5 shrink-0" />
          {/if}
          <span>{KIND_GLYPHS.inline} Inline · {inline_rows.length}</span>
        </button>

        {#if inline_expanded}
          <div class="flex flex-col gap-0.5 px-2 pb-2">
            {#each inline_rows as session (session.id)}
              {@render session_row(session)}
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</div>
