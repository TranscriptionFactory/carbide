<script lang="ts">
  import { ChevronDown, ChevronRight, Hash } from "@lucide/svelte";
  import * as Popover from "$lib/components/ui/popover";
  import { Input } from "$lib/components/ui/input";
  import type { OutlineHeading } from "$lib/features/outline";

  interface Props {
    note_path: string | null;
    note_title: string | null;
    vault_name: string | null;
    headings: OutlineHeading[];
    heading_path: OutlineHeading[];
    on_select_folder: (folder_path: string) => void;
    on_reveal_note: (note_path: string) => void;
    on_select_heading: (heading_id: string) => void;
  }

  let {
    note_path,
    note_title,
    vault_name,
    headings,
    heading_path,
    on_select_folder,
    on_reveal_note,
    on_select_heading,
  }: Props = $props();

  let heading_menu_open = $state(false);
  let heading_filter = $state("");

  const current_heading = $derived(heading_path.at(-1) ?? null);
  const parent_headings = $derived(heading_path.slice(0, -1));
  const min_level = $derived(Math.min(...headings.map((h) => h.level)));
  const filtered_headings = $derived.by(() => {
    const query = heading_filter.trim().toLowerCase();
    if (!query) return headings;
    return headings.filter((h) => h.text.toLowerCase().includes(query));
  });

  type Segment = {
    key: string;
    label: string;
    kind: "root" | "folder" | "note";
    target: string;
  };

  const segments = $derived.by<Segment[]>(() => {
    const path = (note_path ?? "").trim();
    if (!path) return [];

    const parts = path.split("/").filter(Boolean);
    if (parts.length === 0) return [];

    const result: Segment[] = [
      {
        key: "__root__",
        label: vault_name?.trim() || "Vault",
        kind: "root",
        target: "",
      },
    ];

    for (let i = 0; i < parts.length - 1; i += 1) {
      const folder_path = parts.slice(0, i + 1).join("/");
      result.push({
        key: `folder:${folder_path}`,
        label: parts[i] ?? folder_path,
        kind: "folder",
        target: folder_path,
      });
    }

    const file_name = parts[parts.length - 1] ?? "";
    const stripped = file_name.replace(/\.md$/i, "");
    result.push({
      key: `note:${path}`,
      label: note_title?.trim() || stripped || file_name,
      kind: "note",
      target: path,
    });

    return result;
  });

  function choose_heading(heading_id: string) {
    heading_menu_open = false;
    heading_filter = "";
    on_select_heading(heading_id);
  }

  function handle_filter_keydown(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    const first = filtered_headings[0];
    if (!first) return;
    event.preventDefault();
    choose_heading(first.id);
  }

  function handle_click(segment: Segment) {
    if (segment.kind === "note") {
      on_reveal_note(segment.target);
    } else {
      on_select_folder(segment.target);
    }
  }
</script>

{#if segments.length > 0}
  <nav class="Breadcrumb" aria-label="Note location" data-testid="breadcrumb">
    <ol class="Breadcrumb__list">
      {#each segments as segment, i (segment.key)}
        {#if i > 0}
          <li class="Breadcrumb__sep" aria-hidden="true">
            <ChevronRight />
          </li>
        {/if}
        <li
          class="Breadcrumb__item"
          class:Breadcrumb__item--current={segment.kind === "note"}
        >
          <button
            type="button"
            class="Breadcrumb__segment"
            class:Breadcrumb__segment--root={segment.kind === "root"}
            class:Breadcrumb__segment--current={segment.kind === "note"}
            data-testid="breadcrumb-segment"
            data-segment-kind={segment.kind}
            onclick={() => handle_click(segment)}
            aria-current={segment.kind === "note" ? "page" : undefined}
            title={segment.kind === "note"
              ? "Reveal in file tree"
              : `Open ${segment.label || "root"}`}
          >
            {segment.label}
          </button>
        </li>
      {/each}
      {#each parent_headings as heading (heading.id)}
        <li class="Breadcrumb__sep" aria-hidden="true">
          <ChevronRight />
        </li>
        <li class="Breadcrumb__item">
          <button
            type="button"
            class="Breadcrumb__segment"
            data-testid="breadcrumb-heading"
            title={heading.text}
            onclick={() => on_select_heading(heading.id)}
          >
            {heading.text || "(empty heading)"}
          </button>
        </li>
      {/each}
      {#if current_heading}
        <li class="Breadcrumb__sep" aria-hidden="true">
          <ChevronRight />
        </li>
        <li class="Breadcrumb__item Breadcrumb__item--current">
          <Popover.Root bind:open={heading_menu_open}>
            <Popover.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  class="Breadcrumb__segment Breadcrumb__heading-trigger"
                  data-testid="breadcrumb-heading-menu"
                  title="Go to heading"
                >
                  <Hash />
                  <span class="Breadcrumb__heading-label">
                    {current_heading.text || "(empty heading)"}
                  </span>
                  <ChevronDown />
                </button>
              {/snippet}
            </Popover.Trigger>
            <Popover.Content class="w-72 p-1" align="start">
              <Input
                bind:value={heading_filter}
                placeholder="Filter headings"
                aria-label="Filter headings"
                class="mb-1 h-7 text-xs"
                data-testid="breadcrumb-heading-filter"
                onkeydown={handle_filter_keydown}
              />
              <div class="max-h-72 overflow-y-auto" role="listbox">
                {#each filtered_headings as heading (heading.id)}
                  <button
                    type="button"
                    role="option"
                    aria-selected={heading.id === current_heading.id}
                    class="block w-full truncate rounded-sm py-1 pr-2 text-left text-xs hover:bg-accent hover:text-accent-foreground aria-selected:text-primary"
                    style:padding-inline-start="{(heading.level - min_level) *
                      12 +
                      8}px"
                    data-testid="breadcrumb-heading-option"
                    data-level={heading.level}
                    title={heading.text}
                    onclick={() => choose_heading(heading.id)}
                  >
                    {heading.text || "(empty heading)"}
                  </button>
                {:else}
                  <p class="px-2 py-1 text-xs text-muted-foreground">
                    No matching headings
                  </p>
                {/each}
              </div>
            </Popover.Content>
          </Popover.Root>
        </li>
      {/if}
    </ol>
  </nav>
{/if}

<style>
  .Breadcrumb {
    display: flex;
    align-items: center;
    height: var(--size-touch-sm);
    padding-inline: var(--space-3);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    background-color: var(--background);
    flex-shrink: 0;
    overflow: hidden;
  }

  .Breadcrumb__list {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin: 0;
    padding: 0;
    list-style: none;
    flex-wrap: nowrap;
    min-width: 0;
    overflow: hidden;
  }

  .Breadcrumb__item {
    display: inline-flex;
    align-items: center;
    min-width: 0;
  }

  .Breadcrumb__item--current {
    flex-shrink: 1;
    min-width: 0;
  }

  .Breadcrumb__sep {
    display: inline-flex;
    align-items: center;
    opacity: 0.5;
    flex-shrink: 0;
  }

  .Breadcrumb__segment {
    appearance: none;
    background: none;
    border: none;
    padding: 0 var(--space-1);
    color: inherit;
    font: inherit;
    line-height: 1;
    border-radius: var(--radius-sm);
    max-width: 16rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition:
      color var(--duration-normal) var(--ease-default),
      background-color var(--duration-normal) var(--ease-default);
  }

  .Breadcrumb__segment:hover:not(:disabled) {
    color: var(--foreground);
    background-color: var(--accent);
  }

  .Breadcrumb__segment:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .Breadcrumb__segment--current {
    color: var(--foreground);
    font-weight: 500;
  }

  .Breadcrumb__heading-trigger {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--foreground);
  }

  .Breadcrumb__heading-label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  :global(.Breadcrumb__heading-trigger svg),
  :global(.Breadcrumb__sep svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }
</style>
