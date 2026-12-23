<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import SearchIcon from "@lucide/svelte/icons/search";
  import SearchSnippet from "$lib/features/search/ui/search_snippet.svelte";
  import FileIcon from "@lucide/svelte/icons/file-text";
  import FileCodeIcon from "@lucide/svelte/icons/file-code-2";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import CommandIcon from "@lucide/svelte/icons/terminal";
  import SettingsIcon from "@lucide/svelte/icons/settings";
  import FilePlusIcon from "@lucide/svelte/icons/file-plus";
  import FolderOpenIcon from "@lucide/svelte/icons/folder-open";
  import LibraryIcon from "@lucide/svelte/icons/library";
  import GitBranchIcon from "@lucide/svelte/icons/git-branch";
  import HistoryIcon from "@lucide/svelte/icons/history";
  import BookmarkIcon from "@lucide/svelte/icons/bookmark";
  import KeyboardIcon from "@lucide/svelte/icons/keyboard";
  import LinkIcon from "@lucide/svelte/icons/link";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import ListTreeIcon from "@lucide/svelte/icons/list-tree";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import BotIcon from "@lucide/svelte/icons/bot";
  import BlocksIcon from "@lucide/svelte/icons/blocks";
  import MaximizeIcon from "@lucide/svelte/icons/maximize";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import NetworkIcon from "@lucide/svelte/icons/network";
  import FilesIcon from "@lucide/svelte/icons/files";
  import StarIcon from "@lucide/svelte/icons/star";
  import LayoutDashboardIcon from "@lucide/svelte/icons/layout-dashboard";
  import ListChecksIcon from "@lucide/svelte/icons/list-checks";
  import CalendarDaysIcon from "@lucide/svelte/icons/calendar-days";
  import TagsIcon from "@lucide/svelte/icons/tags";
  import ArrowUpAZIcon from "@lucide/svelte/icons/arrow-up-a-z";
  import ArrowDownAZIcon from "@lucide/svelte/icons/arrow-down-a-z";
  import ListFilterIcon from "@lucide/svelte/icons/list-filter";
  import {
    OMNIBAR_FILTERS_KEY,
    OMNIBAR_MODE_KEY,
    is_omnibar_key,
  } from "$lib/features/search/ui/omnibar_keys";
  import type {
    OmnibarItem,
    OmnibarScope,
    OmnibarFileTypeFilter,
    OmnibarKindFilter,
    OmnibarSortMode,
  } from "$lib/shared/types/search";
  import {
    mru_comparator,
    sort_omnibar_items,
  } from "$lib/features/search/domain/omnibar_view";
  import OmnibarLegend from "$lib/features/search/ui/omnibar_legend.svelte";
  import OmnibarPrefixRow from "$lib/features/search/ui/omnibar_prefix_row.svelte";
  import { build_omnibar_rows } from "$lib/features/search/domain/omnibar_rows";
  import {
    detect_intentional_mouse_movement,
    type MouseMovementSnapshot,
  } from "$lib/shared/utils/mouse_movement";
  import type {
    OmnibarRow,
    OmnibarVaultGroup,
  } from "$lib/features/search/domain/omnibar_rows";
  import XIcon from "@lucide/svelte/icons/x";
  import type { NoteMeta } from "$lib/shared/types/note";
  import type { CommandIcon as CommandIconType } from "$lib/features/search/types/command_palette";
  import { COMMAND_TO_ACTION_ID } from "$lib/features/search/application/omnibar_actions";
  import { HotkeyKey, format_hotkey_for_display } from "$lib/features/hotkey";
  import type { HotkeyConfig } from "$lib/features/hotkey";
  import type { Component } from "svelte";
  import OmnibarAsk from "$lib/features/search/ui/omnibar_ask.svelte";
  import OmnibarModeSegment from "$lib/features/search/ui/omnibar_mode_segment.svelte";
  import type { OmnibarAskView } from "$lib/features/search/types/omnibar_ask";

  const COMMAND_ICONS: Record<CommandIconType, Component> = {
    "file-plus": FilePlusIcon,
    "folder-open": FolderOpenIcon,
    settings: SettingsIcon,
    keyboard: KeyboardIcon,
    "git-branch": GitBranchIcon,
    history: HistoryIcon,
    bookmark: BookmarkIcon,
    link: LinkIcon,
    "list-tree": ListTreeIcon,
    "refresh-cw": RefreshCwIcon,
    "file-down": FileDownIcon,
    sparkles: SparklesIcon,
    bot: BotIcon,
    terminal: CommandIcon,
    blocks: BlocksIcon,
    maximize: MaximizeIcon,
    search: SearchIcon,
    files: FilesIcon,
    star: StarIcon,
    "layout-dashboard": LayoutDashboardIcon,
    "list-checks": ListChecksIcon,
    "calendar-days": CalendarDaysIcon,
    tags: TagsIcon,
    network: NetworkIcon,
  };

  function note_icon(file_type: string | null): Component {
    switch (file_type) {
      case "pdf":
        return FileDownIcon;
      case "code":
        return FileCodeIcon;
      default:
        return FileIcon;
    }
  }

  function file_type_label(file_type: string | null): string | null {
    switch (file_type) {
      case "pdf":
        return "PDF";
      case "code":
        return "Code";
      case "text":
        return "Text";
      default:
        return null;
    }
  }

  const LIST_ID = "omnibar-results";
  const SCOPES: OmnibarScope[] = ["current_vault", "all_vaults"];

  type Props = {
    open: boolean;
    query: string;
    selected_index: number;
    is_searching: boolean;
    search_failed: boolean;
    scope: OmnibarScope;
    file_type_filters: OmnibarFileTypeFilter[];
    kind_filters: OmnibarKindFilter[];
    sort_mode: OmnibarSortMode;
    sort_ascending: boolean;
    items: OmnibarItem[];
    recent_notes: NoteMeta[];
    recent_command_ids: string[];
    hotkeys_config: HotkeyConfig;
    has_multiple_vaults: boolean;
    on_open_change: (open: boolean) => void;
    on_query_change: (query: string) => void;
    on_selected_index_change: (index: number) => void;
    on_scope_change: (scope: OmnibarScope) => void;
    on_toggle_file_type_filter: (filter: OmnibarFileTypeFilter) => void;
    on_toggle_kind_filter: (filter: OmnibarKindFilter) => void;
    on_sort_mode_change: (mode: OmnibarSortMode) => void;
    on_toggle_sort_order: () => void;
    on_clear_filters: () => void;
    folder_scope?: string | null;
    on_clear_folder_scope?: () => void;
    on_confirm: (item: OmnibarItem) => void;
    on_view_as_graph: (query: string) => void;
    ask?: OmnibarAskView;
  };

  let {
    open,
    query,
    selected_index,
    is_searching,
    search_failed,
    scope,
    file_type_filters,
    kind_filters,
    sort_mode,
    sort_ascending,
    items,
    recent_notes,
    recent_command_ids,
    hotkeys_config,
    has_multiple_vaults,
    on_open_change,
    on_query_change,
    on_selected_index_change,
    on_scope_change,
    on_toggle_file_type_filter,
    on_toggle_kind_filter,
    on_sort_mode_change,
    on_toggle_sort_order,
    on_clear_filters,
    folder_scope = null,
    on_clear_folder_scope = () => {},
    on_confirm,
    on_view_as_graph,
    ask,
  }: Props = $props();

  const TYPE_FILTERS: {
    filter: OmnibarFileTypeFilter;
    mnemonic: string;
    label: string;
  }[] = [
    { filter: "markdown", mnemonic: "m", label: "Markdown" },
    { filter: "pdf", mnemonic: "p", label: "PDF" },
    { filter: "html", mnemonic: "h", label: "HTML" },
    { filter: "epub", mnemonic: "e", label: "EPUB" },
    { filter: "code", mnemonic: "c", label: "Code" },
    { filter: "canvas", mnemonic: "d", label: "Drawing" },
    { filter: "image", mnemonic: "i", label: "Images" },
  ];
  const SOURCE_SCOPES: {
    scope: OmnibarScope;
    mnemonic: string;
    label: string;
  }[] = [
    { scope: "current_vault", mnemonic: "v", label: "Vault" },
    { scope: "all_vaults", mnemonic: "a", label: "All" },
  ];
  const KIND_FILTERS: {
    filter: OmnibarKindFilter;
    mnemonic: string;
    label: string;
  }[] = [
    { filter: "notes", mnemonic: "n", label: "Notes" },
    { filter: "commands", mnemonic: "o", label: "Commands" },
    { filter: "settings", mnemonic: "s", label: "Settings" },
    { filter: "folders", mnemonic: "f", label: "Folders" },
  ];
  const SORT_MODES: {
    mode: OmnibarSortMode;
    mnemonic: string;
    label: string;
  }[] = [
    { mode: "relevance", mnemonic: "1", label: "Relevance" },
    { mode: "name", mnemonic: "2", label: "Name" },
    { mode: "recency", mnemonic: "3", label: "Recency" },
  ];
  type FilterMnemonicEntry =
    | { kind: "type"; filter: OmnibarFileTypeFilter }
    | { kind: "scope"; scope: OmnibarScope }
    | { kind: "item_kind"; filter: OmnibarKindFilter }
    | { kind: "sort"; mode: OmnibarSortMode };
  const FILTER_MNEMONICS = new Map<string, FilterMnemonicEntry>([
    ...TYPE_FILTERS.map(
      ({ mnemonic, filter }): [string, FilterMnemonicEntry] => [
        mnemonic,
        { kind: "type", filter },
      ],
    ),
    ...SOURCE_SCOPES.map(
      ({ mnemonic, scope: s }): [string, FilterMnemonicEntry] => [
        mnemonic,
        { kind: "scope", scope: s },
      ],
    ),
    ...KIND_FILTERS.map(
      ({ mnemonic, filter }): [string, FilterMnemonicEntry] => [
        mnemonic,
        { kind: "item_kind", filter },
      ],
    ),
    ...SORT_MODES.map(({ mnemonic, mode }): [string, FilterMnemonicEntry] => [
      mnemonic,
      { kind: "sort", mode },
    ]),
  ]);

  let input_ref: HTMLInputElement | null = $state(null);
  let list_element = $state<HTMLElement>();
  let collapsed_vaults = $state(new SvelteSet<string>());
  let prev_items_ref: OmnibarItem[] = $state([]);
  let last_mouse_snapshot: MouseMovementSnapshot | null = null;
  let collapsed_for_query = $state("");
  let filter_mode = $state(false);
  let ask_mode = $state(false);
  let was_open = $state(false);

  $effect(() => {
    if (open) {
      last_mouse_snapshot = null;
    } else {
      filter_mode = false;
      ask_mode = false;
    }
  });

  function handle_hover(index: number, event: MouseEvent) {
    const decision = detect_intentional_mouse_movement(
      event,
      last_mouse_snapshot,
    );
    last_mouse_snapshot = decision.snapshot;
    if (decision.moved && index !== selected_index) {
      on_selected_index_change(index);
    }
  }

  const is_command_mode = $derived(query.startsWith(">"));
  const filters_key_label = format_hotkey_for_display(OMNIBAR_FILTERS_KEY);
  const has_query = $derived(
    query.trim().length > 0 && (!is_command_mode || query.trim().length > 1),
  );
  const is_all_vaults = $derived(scope === "all_vaults");
  const show_scope_toggle = $derived(has_multiple_vaults && !is_command_mode);
  const structured_hint = $derived.by(() => {
    const q = query.trimStart().toLowerCase();
    if (q.startsWith("notes ") || q.startsWith("note "))
      return 'notes with #tag | named /regex/ | in "folder"';
    if (q.startsWith("with ") || q === "with")
      return 'with #tag | with "text" | with property = value';
    if (q.startsWith("named ") || q === "named")
      return 'named "title" | named /regex/';
    if (q.startsWith("in ") || q === "in") return 'in "folder"';
    if (q.startsWith("linked ")) return "linked from [[note]]";
    return null;
  });

  function format_relative_time(timestamp_ms: number): string {
    const delta = Date.now() - timestamp_ms;
    const seconds = Math.floor(delta / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    const months = Math.floor(days / 30);
    const years = Math.floor(days / 365);

    if (years > 0) return `${years}y ago`;
    if (months > 0) return `${months}mo ago`;
    if (days > 0) return `${days}d ago`;
    if (hours > 0) return `${hours}h ago`;
    if (minutes > 0) return `${minutes}m ago`;
    return "just now";
  }

  const vault_groups: OmnibarVaultGroup[] = $derived.by(() => {
    if (!is_all_vaults || !has_query) return [];

    const groups = new Map<string, OmnibarVaultGroup>();
    for (const item of items) {
      if (item.kind !== "cross_vault_note") continue;
      let group = groups.get(item.vault_id);
      if (!group) {
        group = {
          vault_name: item.vault_name,
          vault_id: item.vault_id,
          items: [],
          vault_note_count: item.vault_note_count ?? null,
          vault_last_opened_at: item.vault_last_opened_at ?? null,
          vault_is_available: item.vault_is_available !== false,
        };
        groups.set(item.vault_id, group);
      }
      group.items.push(item);
    }
    return Array.from(groups.values());
  });

  $effect(() => {
    if (!is_all_vaults || !has_query) return;
    if (items !== prev_items_ref && items.length > 0) {
      prev_items_ref = items;
      if (query !== collapsed_for_query) {
        collapsed_for_query = query;
        collapsed_vaults = new SvelteSet(vault_groups.map((g) => g.vault_id));
      }
    }
  });

  // Without a query, `items` holds the commands that are available now.
  const sorted_commands = $derived.by(() => {
    const by_mru = mru_comparator(recent_command_ids);
    return items
      .filter((item) => item.kind === "command")
      .sort((a, b) => by_mru(a.command.id, b.command.id));
  });

  const mru_notes_visible = $derived(
    kind_filters.length === 0 || kind_filters.includes("notes"),
  );
  const mru_commands_visible = $derived(
    kind_filters.length === 0 || kind_filters.includes("commands"),
  );

  const display_items: OmnibarItem[] = $derived.by(() => {
    if (has_query) return items;

    if (is_command_mode) return sorted_commands;

    if (is_all_vaults) return [];

    const recent: OmnibarItem[] = mru_notes_visible
      ? recent_notes.map((note) => ({
          kind: "recent_note" as const,
          note,
        }))
      : [];
    const commands: OmnibarItem[] = mru_commands_visible ? sorted_commands : [];
    if (kind_filters.includes("folders")) return items;
    return sort_omnibar_items(
      [...recent, ...commands],
      sort_mode,
      { recent_command_ids },
      sort_ascending,
    );
  });

  const visible_items: OmnibarRow[] = $derived.by(() => {
    if (!is_all_vaults || !has_query) return display_items;

    return build_omnibar_rows(vault_groups, collapsed_vaults);
  });

  $effect(() => {
    void selected_index;
    void visible_items;
    list_element
      ?.querySelector(".Omnibar__item--selected")
      ?.scrollIntoView({ block: "nearest" });
  });

  const action_id_to_key = $derived.by(() => {
    const map = new Map<string, string>();
    for (const b of hotkeys_config.bindings) {
      if (b.key !== null) map.set(b.action_id, b.key);
    }
    return map;
  });

  const can_view_as_graph = $derived(
    has_query &&
      !is_command_mode &&
      !is_all_vaults &&
      items.some((item) => item.kind !== "create_note"),
  );

  const visible_recent_count = $derived(
    mru_notes_visible ? recent_notes.length : 0,
  );
  const show_recent_header = $derived(
    !has_query &&
      !is_command_mode &&
      !is_all_vaults &&
      visible_recent_count > 0,
  );
  // statement form: the vite ssr transform drops the parens in
  // `a && (b || c)`, evaluating `c` even when the guard fails
  const show_commands_header = $derived.by(() => {
    if (has_query || is_command_mode || is_all_vaults) return false;
    if (!mru_commands_visible) return false;
    return sorted_commands.length > 0;
  });
  const commands_start_index = $derived(
    !has_query && !is_command_mode && !is_all_vaults
      ? visible_recent_count
      : -1,
  );

  function get_item_id(item: OmnibarItem): string {
    switch (item.kind) {
      case "note":
        return `omni-note-${encodeURIComponent(item.note.id)}`;
      case "cross_vault_note":
        return `omni-xv-${encodeURIComponent(`${item.vault_id}/${item.note.id}`)}`;
      case "planned_note":
        return `omni-planned-${encodeURIComponent(item.target_path)}`;
      case "recent_note":
        return `omni-recent-${encodeURIComponent(item.note.id)}`;
      case "command":
        return `omni-cmd-${encodeURIComponent(item.command.id)}`;
      case "setting":
        return `omni-setting-${item.setting.key}`;
      case "folder":
        return `omni-folder-${encodeURIComponent(item.path)}`;
      case "heading":
        return `omni-heading-${encodeURIComponent(item.heading_id)}`;
      case "tag":
        return `omni-tag-${encodeURIComponent(item.tag)}`;
      case "line":
        return `omni-line-${item.line}`;
      case "hint":
        return "omni-hint";
      case "create_note":
        return "omni-create-note";
    }
  }

  function get_row_id(row: OmnibarRow): string {
    if (row.kind === "vault_group_header") {
      return `omni-vault-${encodeURIComponent(row.group.vault_id)}`;
    }
    return get_item_id(row);
  }

  const active_row_id = $derived.by(() => {
    const row = visible_items[selected_index];
    return row ? get_row_id(row) : undefined;
  });

  const empty_message = $derived.by(() => {
    if (search_failed) return null;
    if (is_all_vaults && !has_query) {
      return is_searching ? null : "Type to search across all vaults";
    }
    if (visible_items.length > 0) return null;
    if (is_all_vaults) return is_searching ? null : "No results across vaults";
    return has_query ? "No results found" : "No recent notes";
  });

  function search_again() {
    on_query_change(query);
    input_ref?.focus();
  }

  function toggle_vault_group(vault_id: string) {
    if (collapsed_vaults.has(vault_id)) {
      collapsed_vaults.delete(vault_id);
    } else {
      collapsed_vaults.add(vault_id);
    }
    const clamped =
      visible_items.length > 0
        ? Math.min(selected_index, visible_items.length - 1)
        : 0;
    on_selected_index_change(clamped);
  }

  function cycle_scope(direction: 1 | -1) {
    const current_idx = SCOPES.indexOf(scope);
    const next_idx = (current_idx + direction + SCOPES.length) % SCOPES.length;
    const next_scope = SCOPES[next_idx] ?? "current_vault";
    on_scope_change(next_scope);
    setTimeout(() => input_ref?.focus(), 0);
  }

  // Search and Ask are two readings of the same thing the user typed, so the
  // text moves with the mode in either direction. A command query (`>…`) has
  // no meaning as a question and is left behind. An empty source never
  // clobbers a non-empty destination.
  function set_ask_mode(next: boolean) {
    if (next === ask_mode) return;
    if (next) {
      if (!is_command_mode && query.trim() !== "") ask?.on_draft_change(query);
    } else if ((ask?.draft ?? "").trim() !== "") {
      on_query_change(ask?.draft ?? "");
    }
    ask_mode = next;
  }

  function close_filter_mode() {
    filter_mode = false;
    setTimeout(() => input_ref?.focus(), 0);
  }

  function activates_focused_button(event: KeyboardEvent): boolean {
    return (
      event.target instanceof HTMLButtonElement &&
      (event.key === "Enter" || event.key === " ")
    );
  }

  function confirm_without_row() {
    on_confirm(null as unknown as OmnibarItem);
  }

  function handle_keydown(event: KeyboardEvent) {
    if (!open) return;

    // Alt chords rather than ⌘ chords: capture-phase global hotkeys (e.g.
    // editor_toggle_mode on CmdOrCtrl+/) win any bound combo before this
    // bubble-phase listener ever sees it, and no default binding is Alt-only.
    if (ask && !filter_mode && is_omnibar_key(event, OMNIBAR_MODE_KEY)) {
      event.preventDefault();
      event.stopPropagation();
      set_ask_mode(!ask_mode);
      return;
    }

    // Ask owns its own input and its own esc/↵/⌘↵ handling; the search
    // keymap must not also fire while it is up.
    if (ask_mode) return;

    if (filter_mode) {
      if (event.key === "Tab" || activates_focused_button(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (
        event.key === "Escape" ||
        is_omnibar_key(event, OMNIBAR_FILTERS_KEY)
      ) {
        close_filter_mode();
        return;
      }
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key === "x") {
        on_clear_filters();
        close_filter_mode();
        return;
      }
      const entry = FILTER_MNEMONICS.get(key);
      if (entry) {
        if (entry.kind === "type") {
          on_toggle_file_type_filter(entry.filter);
        } else if (entry.kind === "scope") {
          on_scope_change(entry.scope);
        } else if (entry.kind === "item_kind") {
          on_toggle_kind_filter(entry.filter);
        } else {
          on_sort_mode_change(entry.mode);
        }
        return;
      }
      close_filter_mode();
      return;
    }

    if (is_omnibar_key(event, OMNIBAR_FILTERS_KEY)) {
      event.preventDefault();
      event.stopPropagation();
      if (!is_command_mode) filter_mode = true;
      return;
    }

    if (event.isComposing) return;

    switch (event.key) {
      case "Escape":
        event.preventDefault();
        on_open_change(false);
        break;
      case "ArrowDown":
        event.preventDefault();
        if (visible_items.length > 0) {
          on_selected_index_change((selected_index + 1) % visible_items.length);
        }
        break;
      case "ArrowUp":
        event.preventDefault();
        if (visible_items.length > 0) {
          on_selected_index_change(
            (selected_index - 1 + visible_items.length) % visible_items.length,
          );
        }
        break;
      case "Enter": {
        if (activates_focused_button(event)) break;
        event.preventDefault();
        if (is_searching) {
          if (!is_all_vaults) confirm_without_row();
          break;
        }
        const row = visible_items[selected_index];
        if (row && row.kind === "vault_group_header") {
          toggle_vault_group(row.group.vault_id);
          break;
        }
        if (row) {
          on_confirm(row);
        } else if (query.trim().startsWith("?")) {
          confirm_without_row();
        }
        break;
      }
    }
  }

  $effect(() => {
    if (!open) {
      was_open = false;
      return;
    }
    const ref = input_ref;
    if (!ref) return;
    const should_select = !was_open;
    was_open = true;
    setTimeout(() => {
      ref.focus();
      if (should_select) {
        const end = ref.value.length;
        ref.setSelectionRange(ref.value === ">" ? end : 0, end);
      }
    }, 0);
  });
</script>

<Dialog.Root {open} onOpenChange={on_open_change}>
  <Dialog.Content class="Omnibar" showCloseButton={false}>
    <Dialog.Title class="sr-only">Search</Dialog.Title>
    {#if ask_mode && ask}
      <OmnibarAsk {...ask} on_mode_change={set_ask_mode} />
    {:else}
      <div class="Omnibar__search">
        <SearchIcon />
        <Input
          bind:ref={input_ref}
          type="text"
          role="combobox"
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded={visible_items.length > 0}
          aria-controls={LIST_ID}
          aria-activedescendant={active_row_id}
          placeholder={is_all_vaults
            ? "Search across all vaults..."
            : "Search notes, commands, settings..."}
          value={query}
          oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
            on_query_change(e.currentTarget.value);
          }}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          class="border-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
        />
        {#if !is_command_mode}
          <button
            type="button"
            class="Omnibar__filters-toggle"
            class:Omnibar__filters-toggle--on={filter_mode}
            aria-pressed={filter_mode}
            title="Filters ({filters_key_label})"
            data-testid="omnibar-filters-toggle"
            onclick={() => {
              if (filter_mode) close_filter_mode();
              else filter_mode = true;
            }}
          >
            <ListFilterIcon />
            Filters
          </button>
        {/if}
        {#if ask}
          <OmnibarModeSegment ask_mode={false} on_mode_change={set_ask_mode} />
        {/if}
        {#each file_type_filters as f}
          {@const def = TYPE_FILTERS.find((t) => t.filter === f)}
          {#if def}
            <button
              class="Omnibar__active-chip"
              onclick={() => on_toggle_file_type_filter(f)}
            >
              {def.label}
              <XIcon />
            </button>
          {/if}
        {/each}
        {#each kind_filters as kf}
          {@const def = KIND_FILTERS.find((k) => k.filter === kf)}
          {#if def && !is_command_mode}
            <button
              class="Omnibar__active-chip"
              onclick={() => on_toggle_kind_filter(kf)}
            >
              {def.label}
              <XIcon />
            </button>
          {/if}
        {/each}
        {#if sort_mode !== "relevance"}
          {@const def = SORT_MODES.find((s) => s.mode === sort_mode)}
          <button
            class="Omnibar__active-chip"
            onclick={() => on_sort_mode_change("relevance")}
          >
            Sort: {def?.label}
            <XIcon />
          </button>
        {/if}
        {#if folder_scope}
          <button
            class="Omnibar__active-chip"
            onclick={on_clear_folder_scope}
            title={folder_scope}
          >
            <FolderOpenIcon />
            {folder_scope}
            <XIcon />
          </button>
        {/if}
        {#if is_searching}
          <div class="Omnibar__spinner"></div>
        {/if}
      </div>

      {#if filter_mode}
        <div class="Omnibar__filter-overlay">
          <div class="Omnibar__filter-row">
            <span class="Omnibar__filter-label">Type</span>
            {#each TYPE_FILTERS as tf}
              <button
                class="Omnibar__filter-chip"
                class:Omnibar__filter-chip--active={file_type_filters.includes(
                  tf.filter,
                )}
                onclick={() => on_toggle_file_type_filter(tf.filter)}
              >
                <kbd>{tf.mnemonic.toUpperCase()}</kbd>
                {tf.label}
              </button>
            {/each}
          </div>
          <div class="Omnibar__filter-row">
            <span class="Omnibar__filter-label">Kind</span>
            {#each KIND_FILTERS as kf}
              <button
                class="Omnibar__filter-chip"
                class:Omnibar__filter-chip--active={kind_filters.includes(
                  kf.filter,
                )}
                onclick={() => on_toggle_kind_filter(kf.filter)}
              >
                <kbd>{kf.mnemonic.toUpperCase()}</kbd>
                {kf.label}
              </button>
            {/each}
          </div>
          {#if has_multiple_vaults}
            <div class="Omnibar__filter-row">
              <span class="Omnibar__filter-label">Source</span>
              {#each SOURCE_SCOPES as ss}
                <button
                  class="Omnibar__filter-chip"
                  class:Omnibar__filter-chip--active={scope === ss.scope}
                  onclick={() => on_scope_change(ss.scope)}
                >
                  <kbd>{ss.mnemonic.toUpperCase()}</kbd>
                  {ss.label}
                </button>
              {/each}
            </div>
          {/if}
          <div class="Omnibar__filter-row">
            <span class="Omnibar__filter-label">Sort</span>
            {#each SORT_MODES as sm}
              <button
                class="Omnibar__filter-chip"
                class:Omnibar__filter-chip--active={sort_mode === sm.mode}
                onclick={() => on_sort_mode_change(sm.mode)}
              >
                <kbd>{sm.mnemonic}</kbd>
                {sm.label}
              </button>
            {/each}
            {#if sort_mode !== "relevance"}
              <button
                class="Omnibar__filter-chip"
                onclick={on_toggle_sort_order}
                aria-label={sort_ascending
                  ? "Sort descending"
                  : "Sort ascending"}
                title={sort_ascending ? "Sort descending" : "Sort ascending"}
              >
                {#if sort_ascending}
                  <ArrowUpAZIcon />
                {:else}
                  <ArrowDownAZIcon />
                {/if}
              </button>
            {/if}
          </div>
          <span class="Omnibar__filter-hint"
            >press letter to toggle · X clear all · <kbd>esc</kbd> or
            <kbd>{filters_key_label}</kbd> to close</span
          >
        </div>
      {/if}

      {#if show_scope_toggle && !filter_mode}
        <div class="Omnibar__scope">
          <button
            class="Omnibar__scope-btn"
            class:Omnibar__scope-btn--active={!is_all_vaults}
            onclick={() => on_scope_change("current_vault")}
          >
            Current Vault
          </button>
          <button
            class="Omnibar__scope-btn"
            class:Omnibar__scope-btn--active={is_all_vaults}
            onclick={() => on_scope_change("all_vaults")}
          >
            <LibraryIcon />
            All Vaults
          </button>
        </div>
      {/if}

      {#if search_failed}
        <div
          role="alert"
          class="Omnibar__error"
          data-testid="omnibar-search-error"
        >
          <span>Search failed</span>
          <Button variant="outline" size="sm" onclick={search_again}
            >Retry</Button
          >
        </div>
      {/if}

      <div
        bind:this={list_element}
        id={LIST_ID}
        role="listbox"
        aria-label="Results"
        class="Omnibar__list"
      >
        {#if is_all_vaults && has_query}
          {#if vault_groups.length > 0}
            {#each visible_items as row, row_idx (get_row_id(row))}
              {#if row.kind === "vault_group_header"}
                {@const group = row.group}
                {@const is_collapsed = collapsed_vaults.has(group.vault_id)}
                <button
                  id={get_row_id(row)}
                  role="option"
                  tabindex="-1"
                  aria-selected={row_idx === selected_index}
                  class="Omnibar__vault-facet"
                  class:Omnibar__vault-facet--bordered={row_idx > 0}
                  class:Omnibar__vault-facet--unavailable={!group.vault_is_available}
                  class:Omnibar__item--selected={row_idx === selected_index}
                  onmousemove={(e) => handle_hover(row_idx, e)}
                  onclick={() => toggle_vault_group(group.vault_id)}
                >
                  <div class="Omnibar__vault-facet-header">
                    <span
                      class="Omnibar__vault-facet-chevron"
                      class:Omnibar__vault-facet-chevron--open={!is_collapsed}
                    >
                      <ChevronRightIcon />
                    </span>
                    <LibraryIcon />
                    <span class="Omnibar__vault-facet-name"
                      >{group.vault_name}</span
                    >
                    {#if !group.vault_is_available}
                      <span class="Omnibar__vault-facet-unavailable"
                        >Unavailable</span
                      >
                    {/if}
                    <span class="Omnibar__vault-facet-count"
                      >{group.items.length}</span
                    >
                  </div>
                  <div class="Omnibar__vault-facet-meta">
                    <span class="Omnibar__vault-facet-chip"
                      >{group.vault_note_count != null
                        ? `${group.vault_note_count} notes`
                        : "-- notes"}</span
                    >
                    <span class="Omnibar__vault-facet-sep">·</span>
                    <span class="Omnibar__vault-facet-chip"
                      >{group.vault_last_opened_at != null
                        ? `Opened ${format_relative_time(group.vault_last_opened_at)}`
                        : "Opened --"}</span
                    >
                  </div>
                </button>
              {:else}
                {@const item = row}
                <button
                  id={get_item_id(item)}
                  role="option"
                  tabindex="-1"
                  aria-selected={row_idx === selected_index}
                  class="Omnibar__item"
                  class:Omnibar__item--selected={row_idx === selected_index}
                  onmousemove={(e) => handle_hover(row_idx, e)}
                  onclick={() => {
                    on_confirm(item);
                  }}
                >
                  {#if item.kind === "cross_vault_note"}
                    {@const CrossIcon = note_icon(item.note.file_type)}
                    {@const cross_badge = file_type_label(item.note.file_type)}
                    <div class="Omnibar__item-row">
                      <CrossIcon />
                      <div class="Omnibar__item-content">
                        <span class="Omnibar__item-title"
                          >{item.note.title}</span
                        >
                        <span class="Omnibar__item-path">{item.note.path}</span>
                        {#if item.snippet}
                          <span class="Omnibar__item-snippet">
                            {#if item.snippet_page}
                              <span class="Omnibar__page-ref"
                                >p.{item.snippet_page}</span
                              >
                            {/if}
                            <SearchSnippet snippet={item.snippet} />
                          </span>
                        {/if}
                      </div>
                      {#if cross_badge}
                        <span class="Omnibar__badge">{cross_badge}</span>
                      {/if}
                      <span class="Omnibar__vault-badge">{item.vault_name}</span
                      >
                    </div>
                  {/if}
                </button>
              {/if}
            {/each}
          {/if}
        {:else}
          {#if show_recent_header && recent_notes.length > 0}
            <div role="presentation" class="Omnibar__header">
              <ClockIcon />
              <span>Recent</span>
            </div>
          {/if}

          {#if show_commands_header && commands_start_index === 0}
            <div role="presentation" class="Omnibar__header">
              <CommandIcon />
              <span>Commands</span>
            </div>
          {/if}

          {#each display_items as item, index (get_item_id(item))}
            {#if show_commands_header && index === commands_start_index && commands_start_index > 0}
              <div
                role="presentation"
                class="Omnibar__header Omnibar__header--bordered"
              >
                <CommandIcon />
                <span>Commands</span>
              </div>
            {/if}

            <button
              id={get_item_id(item)}
              role="option"
              tabindex="-1"
              aria-selected={index === selected_index}
              class="Omnibar__item"
              class:Omnibar__item--selected={index === selected_index}
              onmousemove={(e) => handle_hover(index, e)}
              onclick={() => {
                on_confirm(item);
              }}
            >
              {#if item.kind === "note"}
                {@const NoteItemIcon = note_icon(item.note.file_type)}
                {@const badge = file_type_label(item.note.file_type)}
                <div class="Omnibar__item-row">
                  <NoteItemIcon />
                  <div class="Omnibar__item-content">
                    <span class="Omnibar__item-title">{item.note.title}</span>
                    <span class="Omnibar__item-path">{item.note.path}</span>
                    {#if item.snippet}
                      <span class="Omnibar__item-snippet">
                        {#if item.snippet_page}
                          <span class="Omnibar__page-ref"
                            >p.{item.snippet_page}</span
                          >
                        {/if}
                        <SearchSnippet snippet={item.snippet} />
                      </span>
                    {/if}
                  </div>
                  {#if badge}
                    <span class="Omnibar__badge">{badge}</span>
                  {/if}
                  {#if item.source === "vector" || item.source === "both"}
                    <span class="Omnibar__badge Omnibar__badge--semantic"
                      >Semantic</span
                    >
                  {/if}
                </div>
              {:else if item.kind === "recent_note"}
                <div class="Omnibar__item-row">
                  <ClockIcon />
                  <div class="Omnibar__item-content">
                    <span class="Omnibar__item-title">{item.note.name}</span>
                    <span class="Omnibar__item-path">{item.note.path}</span>
                  </div>
                </div>
              {:else if item.kind === "folder"}
                <div class="Omnibar__item-row">
                  <FolderOpenIcon />
                  <div class="Omnibar__item-content">
                    <span class="Omnibar__item-title"
                      >{item.path || "Vault root"}</span
                    >
                    <span class="Omnibar__item-path">Folder</span>
                  </div>
                </div>
              {:else if item.kind === "command"}
                {@const IconComponent =
                  COMMAND_ICONS[item.command.icon] || CommandIcon}
                {@const action_id = COMMAND_TO_ACTION_ID[item.command.id]}
                {@const command_key = action_id
                  ? action_id_to_key.get(action_id)
                  : undefined}
                {@const is_plugin = item.command.id.includes(":")}
                <div class="Omnibar__item-row">
                  <span class="Omnibar__item-icon"><IconComponent /></span>
                  <span class="Omnibar__item-title">{item.command.label}</span>
                  {#if is_plugin}
                    <span class="Omnibar__badge">Plugin</span>
                  {/if}
                  {#if command_key}
                    <span class="Omnibar__item-shortcut"
                      ><HotkeyKey hotkey={command_key} /></span
                    >
                  {/if}
                </div>
                <div class="Omnibar__item-desc">{item.command.description}</div>
              {:else if item.kind === "setting"}
                <div class="Omnibar__item-row">
                  <SettingsIcon />
                  <span class="Omnibar__item-title">{item.setting.label}</span>
                  <span class="Omnibar__badge">{item.setting.category}</span>
                </div>
                <div class="Omnibar__item-desc">{item.setting.description}</div>
              {:else if item.kind === "heading" || item.kind === "tag" || item.kind === "line" || item.kind === "hint"}
                <OmnibarPrefixRow {item} />
              {:else if item.kind === "create_note"}
                <div class="Omnibar__item-row">
                  <FilePlusIcon />
                  <span class="Omnibar__item-title"
                    >Create note "{item.title}"</span
                  >
                </div>
              {:else if item.kind === "planned_note"}
                <div class="Omnibar__item-row">
                  <LinkIcon />
                  <div class="Omnibar__item-content">
                    <span class="Omnibar__item-title">{item.target_path}</span>
                    <span class="Omnibar__item-path">{item.ref_count} refs</span
                    >
                  </div>
                  <span class="Omnibar__badge">Planned</span>
                </div>
              {/if}
            </button>
          {/each}
        {/if}
      </div>

      {#if empty_message}
        <div class="Omnibar__empty" role="status">{empty_message}</div>
      {/if}

      {#if !is_all_vaults && query.trim() === ""}
        <OmnibarLegend />
      {/if}

      <div class="Omnibar__footer">
        {#if structured_hint}
          <span class="Omnibar__hint Omnibar__hint--structured"
            >{structured_hint}</span
          >
        {:else if is_all_vaults}
          <span class="Omnibar__hint"><kbd>↑</kbd> <kbd>↓</kbd> navigate</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>↵</kbd> open vault</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>esc</kbd> close</span>
        {:else}
          <span class="Omnibar__hint"><kbd>↑</kbd> <kbd>↓</kbd> navigate</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>↵</kbd> open</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>esc</kbd> close</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>&gt;</kbd> commands</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"><kbd>?</kbd> query</span>
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"
            ><kbd>{filters_key_label}</kbd> filters</span
          >
          <span class="Omnibar__hint-sep">·</span>
          <span class="Omnibar__hint"
            ><kbd>title:</kbd> <kbd>path:</kbd> <kbd>content:</kbd></span
          >
        {/if}
        {#if can_view_as_graph}
          <button
            class="Omnibar__graph-action"
            onclick={() => on_view_as_graph(query)}
          >
            <NetworkIcon />
            <span>View as graph</span>
          </button>
        {/if}
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<svelte:window onkeydown={handle_keydown} />

<style>
  :global(.Omnibar) {
    max-width: var(--size-dialog-xl);
    padding: 0 !important;
    overflow: hidden;
  }

  .Omnibar__search {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-inline: var(--space-3);
    border-bottom: 1px solid var(--border);
  }

  :global(.Omnibar__search svg) {
    width: var(--size-icon);
    height: var(--size-icon);
    flex-shrink: 0;
    color: var(--muted-foreground);
  }

  .Omnibar__spinner {
    width: var(--size-icon);
    height: var(--size-icon);
    border: 2px solid var(--muted-foreground);
    border-top-color: transparent;
    border-radius: 50%;
    flex-shrink: 0;
    animation: spin 1s linear infinite;
  }

  .Omnibar__scope {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1-5) var(--space-3);
    border-bottom: 1px solid var(--border);
  }

  .Omnibar__scope-btn {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    font-size: var(--text-xs);
    font-weight: 500;
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__scope-btn:hover {
    background-color: var(--muted);
    color: var(--foreground);
  }

  .Omnibar__scope-btn--active {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  .Omnibar__scope-btn--active:hover {
    background-color: var(--interactive-bg-hover);
  }

  :global(.Omnibar__scope-btn svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .Omnibar__list {
    max-height: var(--size-dialog-list-height-lg);
    overflow-y: auto;
    padding-block: var(--space-2);
  }

  .Omnibar__error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-sm);
    color: var(--destructive);
    border-bottom: 1px solid var(--border);
  }

  .Omnibar__header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1-5) var(--space-3);
    font-size: var(--text-xs);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted-foreground);
  }

  .Omnibar__header--bordered {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--border);
  }

  :global(.Omnibar__header svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .Omnibar__vault-facet {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    width: 100%;
    padding: var(--space-1-5) var(--space-3);
    text-align: left;
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__vault-facet:hover {
    background-color: var(--muted);
  }

  .Omnibar__vault-facet--bordered {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--border);
  }

  .Omnibar__vault-facet--unavailable {
    opacity: 0.6;
  }

  .Omnibar__vault-facet-header {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    font-size: var(--text-xs);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--interactive);
  }

  .Omnibar__vault-facet--unavailable .Omnibar__vault-facet-header {
    color: var(--muted-foreground);
  }

  :global(.Omnibar__vault-facet-header svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
    flex-shrink: 0;
  }

  .Omnibar__vault-facet-chevron {
    display: flex;
    align-items: center;
    transition: transform var(--duration-fast) var(--ease-default);
    transform: rotate(0deg);
  }

  .Omnibar__vault-facet-chevron--open {
    transform: rotate(90deg);
  }

  :global(.Omnibar__vault-facet-chevron svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .Omnibar__vault-facet-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .Omnibar__vault-facet-count {
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-weight: 500;
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: var(--radius-sm);
    background-color: var(--interactive-bg);
    color: var(--interactive);
    text-transform: none;
    letter-spacing: normal;
  }

  .Omnibar__vault-facet--unavailable .Omnibar__vault-facet-count {
    background-color: var(--muted);
    color: var(--muted-foreground);
  }

  .Omnibar__vault-facet-unavailable {
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-weight: 500;
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: var(--radius-sm);
    background-color: var(--destructive);
    color: var(--destructive-foreground);
    text-transform: none;
    letter-spacing: normal;
  }

  .Omnibar__vault-facet-meta {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    padding-left: calc(
      var(--size-icon-xs) + var(--size-icon-xs) + var(--space-1-5) * 2
    );
  }

  .Omnibar__vault-facet-chip {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    letter-spacing: normal;
    text-transform: none;
    font-weight: 400;
  }

  .Omnibar__vault-facet-sep {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .Omnibar__vault-badge {
    flex-shrink: 0;
    font-size: var(--text-xs);
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: var(--radius-sm);
    background-color: var(--interactive-bg);
    color: var(--interactive);
    font-weight: 500;
  }

  .Omnibar__item--selected .Omnibar__vault-badge {
    background-color: var(--interactive-bg-hover);
  }

  .Omnibar__item {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    text-align: left;
    border-radius: 0;
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__item:focus {
    outline: none;
  }

  .Omnibar__item--selected {
    background-color: var(--interactive-bg);
  }

  .Omnibar__item--selected .Omnibar__item-title {
    color: var(--interactive);
  }

  .Omnibar__item-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .Omnibar__item-shortcut {
    margin-left: auto;
    flex-shrink: 0;
  }

  :global(.Omnibar__item-row svg) {
    width: var(--size-icon);
    height: var(--size-icon);
    flex-shrink: 0;
    color: var(--muted-foreground);
  }

  .Omnibar__item--selected :global(.Omnibar__item-row svg) {
    color: var(--interactive);
  }

  .Omnibar__item-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--muted-foreground);
    transition: color var(--duration-fast) var(--ease-default);
  }

  :global(.Omnibar__item-icon svg) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
  }

  .Omnibar__item--selected .Omnibar__item-icon {
    color: var(--interactive);
  }

  .Omnibar__item-content {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }

  .Omnibar__item-title {
    font-weight: 500;
    color: var(--foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .Omnibar__item-path,
  .Omnibar__item-snippet {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .Omnibar__item-desc {
    font-size: var(--text-sm);
    color: var(--muted-foreground);
  }

  .Omnibar__badge {
    font-size: var(--text-xs);
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: var(--radius-sm);
    background-color: var(--muted);
    color: var(--muted-foreground);
  }

  .Omnibar__page-ref {
    font-weight: 600;
    color: var(--foreground);
    margin-right: var(--space-1);
  }

  .Omnibar__badge--semantic {
    background-color: var(--interactive-bg);
    color: var(--interactive);
    flex-shrink: 0;
  }

  .Omnibar__empty {
    padding: var(--space-8) var(--space-3);
    text-align: center;
    font-size: var(--text-sm);
    color: var(--muted-foreground);
  }

  .Omnibar__filters-toggle {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-0-5) var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .Omnibar__filters-toggle:hover,
  .Omnibar__filters-toggle--on {
    background: var(--accent);
    color: var(--accent-foreground);
  }

  .Omnibar__filters-toggle :global(svg) {
    width: 0.75rem;
    height: 0.75rem;
  }

  .Omnibar__footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-1-5);
    padding: var(--space-1-5) var(--space-3);
    border-top: 1px solid var(--border);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .Omnibar__hint {
    white-space: nowrap;
  }

  .Omnibar__hint kbd {
    font-family: inherit;
    font-size: var(--text-xs);
    color: var(--foreground);
  }

  .Omnibar__hint-sep {
    color: var(--muted-foreground);
  }

  .Omnibar__graph-action {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin-left: auto;
    padding: var(--space-0-5) var(--space-2);
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--muted-foreground);
    border-radius: var(--radius-sm);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__graph-action:hover {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  :global(.Omnibar__graph-action svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .Omnibar__active-chip {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
    padding: var(--space-0-5) var(--space-1-5);
    font-size: var(--text-xs);
    font-weight: 500;
    border-radius: var(--radius-sm);
    background-color: var(--interactive-bg);
    color: var(--interactive);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__active-chip:hover {
    background-color: var(--interactive-bg-hover);
  }

  :global(.Omnibar__active-chip svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .Omnibar__filter-overlay {
    display: flex;
    flex-direction: column;
    gap: var(--space-1-5);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border);
    background-color: var(--card);
  }

  .Omnibar__filter-row {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex-wrap: wrap;
  }

  .Omnibar__filter-label {
    font-size: var(--text-xs);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted-foreground);
    min-width: 3rem;
  }

  .Omnibar__filter-chip {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    font-size: var(--text-xs);
    font-weight: 500;
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    background-color: var(--muted);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .Omnibar__filter-chip:hover {
    background-color: var(--accent);
    color: var(--foreground);
  }

  .Omnibar__filter-chip--active {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  .Omnibar__filter-chip--active:hover {
    background-color: var(--interactive-bg-hover);
  }

  .Omnibar__filter-chip kbd {
    font-family: inherit;
    font-size: var(--text-xs);
    font-weight: 600;
    padding: 0 var(--space-0-5);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background-color: var(--background);
    color: var(--foreground);
  }

  .Omnibar__filter-hint {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }
</style>
