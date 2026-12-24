<script lang="ts">
  import { untrack } from "svelte";
  import { filter_folder_paths } from "$lib/shared/utils/filter_folder_paths";

  type Props = {
    value: string;
    folder_paths: string[];
    on_change: (path: string) => void;
    on_type?: (path: string) => void;
    disabled?: boolean;
    placeholder?: string;
  };

  let {
    value,
    folder_paths,
    on_change,
    on_type,
    disabled = false,
    placeholder = "Folder path...",
  }: Props = $props();

  let query = $state("");
  let show_dropdown = $state(false);
  const NO_HIGHLIGHT = -1;
  let selected_index = $state(NO_HIGHLIGHT);
  let skip_next_blur = $state(false);
  let dropdown_element = $state<HTMLElement>();

  $effect(() => {
    // Mirror parent value into query without stomping a trailing slash we just
    // set ourselves (drill-down sets `query = "Foo/"` while value="Foo"; the
    // raw mirror would erase the slash and collapse the drill-down).
    // untrack the query read so user keystrokes (which mutate query without
    // touching value) don't re-trigger this effect and overwrite typing.
    const trimmed = untrack(() => query).replace(/\/+$/, "");
    if (trimmed !== value) {
      query = value;
    }
  });

  const filtered = $derived(filter_folder_paths(query, folder_paths));

  $effect(() => {
    void selected_index;
    void filtered;
    dropdown_element
      ?.querySelector(".FolderSuggest__item--selected")
      ?.scrollIntoView({ block: "nearest" });
  });

  function commit(path: string) {
    const clean = path.replace(/\/+$/, "");
    const current_clean = query.replace(/\/+$/, "");
    const drill_down = has_children(clean) && clean !== current_clean;

    on_change(clean);

    query = drill_down ? clean + "/" : clean;
    show_dropdown = drill_down;
    skip_next_blur = drill_down;
    selected_index = NO_HIGHLIGHT;
  }

  const list_open = $derived(show_dropdown && filtered.length > 0);
  const highlighted = $derived(
    list_open ? filtered[selected_index] : undefined,
  );

  function has_children(path: string): boolean {
    const clean = path.replace(/\/+$/, "");
    return folder_paths.some((p) => p.startsWith(clean + "/"));
  }

  function flush_typed_path() {
    const clean = query.replace(/\/+$/, "");
    if (clean !== value) on_change(clean);
  }

  function move_highlight(delta: number) {
    const next = selected_index + delta;
    selected_index = Math.max(0, Math.min(next, filtered.length - 1));
  }

  function on_keydown(e: KeyboardEvent) {
    if (e.isComposing) return;

    if (e.key === "Enter") {
      if (e.shiftKey || e.altKey) return;
      if (highlighted !== undefined && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        commit(highlighted);
        return;
      }
      show_dropdown = false;
      flush_typed_path();
      return;
    }

    if (e.key === "Escape") {
      if (!list_open) return;
      e.preventDefault();
      e.stopPropagation();
      show_dropdown = false;
      return;
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (filtered.length === 0) return;
      e.preventDefault();
      show_dropdown = true;
      move_highlight(e.key === "ArrowDown" ? 1 : -1);
      return;
    }

    if (highlighted === undefined) return;

    if (e.key === "ArrowRight" && has_children(highlighted)) {
      e.preventDefault();
      commit(highlighted);
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      commit(highlighted);
    }
  }

  function on_input(e: Event) {
    query = (e.currentTarget as HTMLInputElement).value;
    show_dropdown = true;
    selected_index = 0;
    on_type?.(query.replace(/\/+$/, ""));
  }

  function on_focus() {
    show_dropdown = true;
    selected_index = NO_HIGHLIGHT;
  }

  function on_blur() {
    setTimeout(() => {
      if (skip_next_blur) {
        skip_next_blur = false;
        return;
      }
      show_dropdown = false;
      flush_typed_path();
    }, 150);
  }
</script>

<div class="FolderSuggest">
  <div class="FolderSuggest__input-wrapper">
    <input
      class="FolderSuggest__input"
      type="text"
      value={query}
      {placeholder}
      {disabled}
      oninput={on_input}
      onkeydown={on_keydown}
      onfocus={on_focus}
      onblur={on_blur}
    />
    <span class="FolderSuggest__suffix">/</span>
  </div>
  {#if list_open}
    <div bind:this={dropdown_element} class="FolderSuggest__dropdown">
      {#each filtered as folder, i (folder)}
        <button
          class="FolderSuggest__item"
          class:FolderSuggest__item--selected={i === selected_index}
          type="button"
          onmousedown={(e) => {
            e.preventDefault();
            commit(folder);
          }}
        >
          {folder || "(vault root)"}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .FolderSuggest {
    position: relative;
    width: 100%;
  }

  .FolderSuggest__input-wrapper {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
  }

  .FolderSuggest__input {
    border: 1px solid var(--border);
    background: var(--background);
    color: var(--foreground);
    height: 2.25rem;
    width: 100%;
    min-width: 0;
    border-radius: calc(var(--radius) - 2px);
    padding: 0.25rem 1.25rem 0.25rem 0.75rem;
    font-size: 0.875rem;
    outline: none;
    transition:
      color 0.15s,
      box-shadow 0.15s;
    box-shadow: var(--shadow-1);
  }

  .FolderSuggest__suffix {
    position: absolute;
    right: 0.5rem;
    color: var(--muted-foreground);
    font-size: 0.875rem;
    pointer-events: none;
    user-select: none;
  }

  .FolderSuggest__input::placeholder {
    color: var(--muted-foreground);
  }

  .FolderSuggest__input:focus-visible {
    border-color: var(--ring);
    box-shadow:
      0 0 0 3px color-mix(in srgb, var(--ring) 50%, transparent),
      var(--shadow-1);
  }

  .FolderSuggest__input:placeholder-shown ~ .FolderSuggest__suffix {
    display: none;
  }

  .FolderSuggest__input:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .FolderSuggest__dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: 50;
    background: var(--popover);
    color: var(--popover-foreground);
    border: 1px solid var(--border);
    border-radius: calc(var(--radius) - 2px);
    box-shadow:
      0 4px 6px -1px rgb(0 0 0 / 0.1),
      0 2px 4px -2px rgb(0 0 0 / 0.1);
    max-height: calc(10 * 2.25rem);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }

  .FolderSuggest__item {
    all: unset;
    flex-shrink: 0; /* rows keep their height; the dropdown scrolls instead */
    cursor: pointer; /* all:unset beats the global :where() cursor rule */
    padding: 0.375rem 0.75rem;
    font-size: 0.875rem;
    line-height: 1.5rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-radius: 0;
  }

  .FolderSuggest__item:hover {
    background: var(--accent);
    color: var(--accent-foreground);
  }

  .FolderSuggest__item--selected {
    background: var(--accent);
    color: var(--accent-foreground);
  }
</style>
