<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import {
    createVirtualizer,
    defaultRangeExtractor,
    type Range,
  } from "@tanstack/svelte-virtual";
  import { ACTION_IDS } from "$lib/app";
  import { get_invalid_drop_reason } from "$lib/features/folder/domain/filetree";
  import {
    is_external_file_drag,
    resolve_external_drop_folder,
  } from "$lib/features/folder/domain/external_import";
  import type { FlatTreeNode, MoveItem } from "$lib/shared/types/filetree";
  import { is_linked_note_path, type NoteMeta } from "$lib/shared/types/note";
  import { is_path_same_or_descendant } from "$lib/shared/utils/path";
  import type {
    FileTreeStyle,
    FileTreeBlurbPosition,
  } from "$lib/shared/types/editor_settings";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import FileTreeRow from "$lib/features/folder/ui/file_tree_row.svelte";
  import { fuzzy_score } from "$lib/shared/utils/fuzzy_score";

  type Props = {
    tree_style?: FileTreeStyle;
    show_blurb?: boolean;
    blurb_position?: FileTreeBlurbPosition;
    nodes: FlatTreeNode[];
    // Gives the rows for a filter from more files than `nodes` has.
    filter_nodes?:
      | ((
          query: string,
          collapsed_paths: ReadonlySet<string>,
        ) => FlatTreeNode[])
      | undefined;
    on_start_filter?: (() => void) | undefined;
    selected_path: string;
    revealed_note_path: string;
    open_note_path: string;
    selected_items?: string[];
    starred_paths?: string[];
    on_select_item?:
      | ((payload: {
          path: string;
          ordered_paths: string[];
          range_excluded_paths: string[];
          shift_key: boolean;
          additive_key: boolean;
        }) => void)
      | undefined;
    on_toggle_folder: (path: string) => void;
    on_toggle_folder_node?: ((node: FlatTreeNode) => void) | undefined;
    on_select_note: (path: string) => void;
    on_select_file?: ((path: string) => void) | undefined;
    on_select_folder: (path: string) => void;
    on_request_delete?: ((note: NoteMeta) => void) | undefined;
    on_request_rename?: ((note: NoteMeta) => void) | undefined;
    on_request_delete_folder?: ((folder_path: string) => void) | undefined;
    on_request_rename_folder?: ((folder_path: string) => void) | undefined;
    on_request_move_items?: ((items: MoveItem[]) => void) | undefined;
    on_request_delete_items?: ((items: MoveItem[]) => void) | undefined;
    on_request_create_note?: ((folder_path: string) => void) | undefined;
    on_request_create_board?: ((folder: string) => void) | undefined;
    on_request_create_canvas?: (() => void) | undefined;
    on_request_create_spreadsheet?: ((folder_path: string) => void) | undefined;
    on_request_create_folder?: ((folder_path: string) => void) | undefined;
    on_request_folder_note?: ((folder_path: string) => void) | undefined;
    on_set_note_property?:
      | ((note_path: string, key: string, value: string) => void)
      | undefined;
    on_toggle_star?:
      | ((payload: { paths: string[]; all_starred: boolean }) => void)
      | undefined;
    on_open_to_side?: ((path: string) => void) | undefined;
    on_open_in_new_window?: ((file_path: string) => void) | undefined;
    on_reveal_in_finder?: ((path: string) => void) | undefined;
    on_generate_description?: ((path: string) => void) | undefined;
    on_retry_load: (path: string) => void;
    on_load_more: (folder_path: string) => void;
    on_retry_load_more: (folder_path: string) => void;
    on_move_items: (
      items: MoveItem[],
      target_folder: string,
      overwrite: boolean,
    ) => void;
    on_import_external_files?:
      | ((files: File[], target_folder: string) => void)
      | undefined;
  };

  let {
    tree_style = "default",
    show_blurb = false,
    blurb_position = "caption",
    nodes,
    filter_nodes,
    on_start_filter,
    selected_path,
    revealed_note_path,
    open_note_path,
    selected_items = [],
    starred_paths = [],
    on_select_item,
    on_toggle_folder,
    on_toggle_folder_node,
    on_select_note,
    on_select_file,
    on_select_folder,
    on_request_delete,
    on_request_rename,
    on_request_delete_folder,
    on_request_rename_folder,
    on_request_move_items,
    on_request_delete_items,
    on_request_create_note,
    on_request_create_board,
    on_request_create_canvas,
    on_request_create_spreadsheet,
    on_request_create_folder,
    on_request_folder_note,
    on_set_note_property,
    on_toggle_star,
    on_open_to_side,
    on_open_in_new_window,
    on_reveal_in_finder,
    on_generate_description,
    on_retry_load,
    on_load_more,
    on_retry_load_more,
    on_move_items,
    on_import_external_files,
  }: Props = $props();

  const { stores, action_registry } = use_app_context();

  const git_status_by_path = $derived.by(() => {
    const statuses = new Map<string, "modified" | "untracked">();
    if (!stores.git.enabled) return statuses;
    for (const file of stores.git.changed_files) {
      if (file.status === "modified" || file.status === "untracked") {
        statuses.set(file.path, file.status);
      }
    }
    return statuses;
  });

  const TREE_STYLE_ROW_HEIGHTS: Record<FileTreeStyle, number> = {
    default: 30,
    airy_minimal: 28,
    compact: 22,
    macos_finder: 24,
    refined: 26,
  };
  const BLURB_ROW_EXTRA = 20;
  const BASE_ROW_HEIGHT = $derived(TREE_STYLE_ROW_HEIGHTS[tree_style] ?? 30);
  const ROW_HEIGHT = $derived(
    show_blurb ? BASE_ROW_HEIGHT + BLURB_ROW_EXTRA : BASE_ROW_HEIGHT,
  );
  const OVERSCAN = 5;

  let scroll_container: HTMLDivElement | null = $state(null);
  let pending_load_more_scroll_top: number | null = $state(null);
  let previous_nodes_count = -1;
  let dragging_items = $state<MoveItem[]>([]);
  let drag_source_paths = $state(new Set<string>());
  let drag_over_target = $state<string | null>(null);
  let drag_over_invalid = $state(false);
  let drag_ghost_el: HTMLDivElement | null = $state(null);
  let drag_ghost_text = $state("");

  function restore_scroll_top(min_scroll_top: number) {
    if (min_scroll_top <= 0) {
      return;
    }

    const apply = () => {
      if (!scroll_container) {
        return;
      }
      if (scroll_container.scrollTop < min_scroll_top) {
        scroll_container.scrollTop = min_scroll_top;
      }
    };

    queueMicrotask(apply);
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(apply);
    });
  }

  function estimate_row_size(index: number): number {
    if (!show_blurb) return BASE_ROW_HEIGHT;
    const node = filtered_nodes[index];
    if (!node || node.is_folder || node.is_load_more || !node.note?.blurb) {
      return BASE_ROW_HEIGHT;
    }
    return BASE_ROW_HEIGHT + BLURB_ROW_EXTRA;
  }

  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: 0,
    getScrollElement: () => scroll_container,
    estimateSize: estimate_row_size,
    overscan: OVERSCAN,
  });

  $effect(() => {
    const v = $virtualizer;
    if (!v) return;

    const next_count = filtered_nodes.length;
    const count_changed = next_count !== previous_nodes_count;
    const has_loading_load_more = filtered_nodes.some(
      (node) => node.is_load_more && node.is_loading,
    );

    if (!count_changed) {
      if (pending_load_more_scroll_top !== null && !has_loading_load_more) {
        pending_load_more_scroll_top = null;
      }
      return;
    }

    v.setOptions({ count: next_count });
    if (pending_load_more_scroll_top === null) {
      v.measure();
    }

    if (pending_load_more_scroll_top !== null) {
      if (next_count > previous_nodes_count) {
        restore_scroll_top(pending_load_more_scroll_top);
      }
      pending_load_more_scroll_top = null;
    }

    previous_nodes_count = next_count;
  });

  $effect(() => {
    const _height = ROW_HEIGHT;
    const v = untrack(() => $virtualizer);
    if (!v) return;
    v.measure();
  });

  const virtual_items = $derived.by(() => {
    const current_nodes = filtered_nodes;
    void current_nodes;

    const v = $virtualizer;
    if (!v) return [];
    return v.getVirtualItems();
  });

  const total_size = $derived.by(() => {
    const current_nodes = filtered_nodes;
    void current_nodes;

    const v = $virtualizer;
    if (!v) return filtered_nodes.length * ROW_HEIGHT;
    return v.getTotalSize();
  });

  const ordered_paths = $derived.by(() =>
    filtered_nodes
      .filter((node) => !node.is_load_more)
      .map((node) => node.path),
  );

  const all_selected_starred = $derived(
    selected_items.length > 1 &&
      selected_items.every((path) =>
        starred_paths.some((sp) => sp.toLowerCase() === path.toLowerCase()),
      ),
  );

  const node_by_path = $derived.by(() => {
    const lookup = new Map<string, FlatTreeNode>();
    for (const node of filtered_nodes) {
      if (!node.is_load_more) {
        lookup.set(node.path, node);
      }
    }
    return lookup;
  });

  // The rows of the selection that the tree shows. A move or a delete takes no
  // item that the user cannot see.
  const selected_rows = $derived.by((): MoveItem[] => {
    if (selected_items.some(is_linked_note_path)) return [];
    return selected_items.flatMap((path) => {
      const node = node_by_path.get(path);
      return node ? [{ path, is_folder: node.is_folder }] : [];
    });
  });

  $effect(() => {
    const v = $virtualizer;
    if (!v) return;

    const items = v.getVirtualItems();
    for (const item of items) {
      const node = filtered_nodes[item.index];
      if (!node?.is_load_more || node.is_loading || node.has_error) {
        continue;
      }
      if (scroll_container) {
        pending_load_more_scroll_top = Number(scroll_container.scrollTop);
      }
      on_load_more(node.parent_path ?? "");
      break;
    }
  });

  let active_id = $state<string | null>(null);

  function is_current(node: FlatTreeNode): boolean {
    if (node.is_folder) return selected_path === node.path;
    return revealed_note_path === node.path || open_note_path === node.path;
  }

  const active_index = $derived.by(() => {
    const find = (matches: (node: FlatTreeNode) => boolean) =>
      filtered_nodes.findIndex((node) => !node.is_load_more && matches(node));
    const candidates = [
      find((node) => node.id === active_id),
      find((node) => !node.is_folder && is_current(node)),
      find(is_current),
      find(() => true),
    ];
    return candidates.find((index) => index >= 0) ?? -1;
  });

  // The active row stays in the page when it scrolls out of view. Without its
  // element the tree has no tab stop and the keyboard focus goes to the body.
  $effect(() => {
    const index = active_index;
    const v = untrack(() => $virtualizer);
    v.setOptions({
      rangeExtractor: (range: Range) => {
        const visible = defaultRangeExtractor(range);
        if (index < 0 || index >= range.count || visible.includes(index)) {
          return visible;
        }
        return [...visible, index].sort((a, b) => a - b);
      },
    });
  });

  let is_focus_moving = false;

  async function focus_row(index: number) {
    const node = filtered_nodes[index];
    if (!node) return;
    active_id = node.id;
    is_focus_moving = true;
    $virtualizer.scrollToIndex(index);
    await tick();
    is_focus_moving = false;
    scroll_container
      ?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
      ?.focus({ preventScroll: true });
  }

  function move_focus(index: number, extend_selection = false) {
    const node = filtered_nodes[index];
    if (!node) return;
    on_select_item?.({
      path: node.path,
      ordered_paths,
      range_excluded_paths,
      shift_key: extend_selection,
      additive_key: false,
    });
    void focus_row(index);
  }

  let handled_reveal_path = "";

  $effect(() => {
    const path = revealed_note_path;
    if (!path) {
      handled_reveal_path = "";
      return;
    }
    if (path === handled_reveal_path) return;
    if (!nodes.some((node) => node.path === path)) return;
    const index = filtered_nodes.findIndex((node) => node.path === path);
    if (index < 0) {
      clear_filter();
      return;
    }
    handled_reveal_path = path;
    active_id = filtered_nodes[index]?.id ?? null;
    void tick().then(() => $virtualizer.scrollToIndex(index));
  });

  onDestroy(() => {
    if (
      handled_reveal_path &&
      stores.ui.filetree_revealed_note_path === handled_reveal_path
    ) {
      stores.ui.set_filetree_revealed_note_path("");
    }
  });

  let was_renaming = false;

  $effect(() => {
    const is_renaming = stores.ui.inline_rename !== null;
    const has_ended = was_renaming && !is_renaming;
    was_renaming = is_renaming;
    if (!has_ended || document.activeElement !== document.body) return;
    untrack(() => {
      if (filtered_nodes[active_index]?.id === active_id) {
        void focus_row(active_index);
      }
    });
  });

  function row_step(from: number, step: 1 | -1): number {
    let index = from + step;
    while (filtered_nodes[index]?.is_load_more) index += step;
    return filtered_nodes[index] ? index : from;
  }

  function parent_index(index: number): number {
    const depth = filtered_nodes[index]?.depth ?? 0;
    const parent = filtered_nodes.findLastIndex(
      (node, i) => i < index && node.depth < depth,
    );
    return parent < 0 ? index : parent;
  }

  function toggle_folder(node: FlatTreeNode) {
    if (is_vault_filter) {
      if (!collapsed_paths.delete(node.path)) collapsed_paths.add(node.path);
      return;
    }
    if (on_toggle_folder_node) on_toggle_folder_node(node);
    else on_toggle_folder(node.path);
  }

  function expand_or_enter(node: FlatTreeNode, index: number) {
    if (!node.is_folder) return;
    if (!node.is_expanded) {
      toggle_folder(node);
      return;
    }
    const child = row_step(index, 1);
    if ((filtered_nodes[child]?.depth ?? 0) > node.depth) move_focus(child);
  }

  function collapse_or_leave(node: FlatTreeNode, index: number) {
    if (node.is_folder && node.is_expanded) toggle_folder(node);
    else move_focus(parent_index(index));
  }

  function can_manage(node: FlatTreeNode): boolean {
    return !is_in_selection(node) && !is_linked_note_path(node.path);
  }

  function rename_row(node: FlatTreeNode) {
    if (!can_manage(node)) return;
    if (node.file_meta) {
      void action_registry.execute(ACTION_IDS.file_request_rename, node.path);
      return;
    }
    if (!(node.is_folder ? on_request_rename_folder : on_request_rename)) {
      return;
    }
    void action_registry.execute(
      ACTION_IDS.file_start_inline_rename,
      node.is_folder ? "folder" : "note",
      node.path,
      node.name,
    );
  }

  function is_in_selection(node: FlatTreeNode): boolean {
    return selected_items.length > 1 && selected_items.includes(node.path);
  }

  function items_of(node: FlatTreeNode): MoveItem[] {
    return is_in_selection(node)
      ? selected_rows
      : [{ path: node.path, is_folder: node.is_folder }];
  }

  // A range that ends on a folder of the filter result leaves the focus there.
  function is_left_out_of_range(node: FlatTreeNode): boolean {
    return (
      range_excluded_paths.includes(node.path) &&
      selected_items.length > 0 &&
      !selected_items.includes(node.path)
    );
  }

  function delete_selection(node: FlatTreeNode) {
    if (selected_rows.length === 0 || !on_request_delete_items) return;
    const deleted = (path: string) =>
      selected_rows.some((item) => is_path_same_or_descendant(path, item.path));
    const index = filtered_nodes.indexOf(node);
    const is_kept = (entry: FlatTreeNode) =>
      !entry.is_load_more && !deleted(entry.path);
    const next = filtered_nodes.findIndex(
      (entry, i) => i > index && is_kept(entry),
    );
    const neighbor = next < 0 ? filtered_nodes.findLastIndex(is_kept) : next;
    on_request_delete_items(selected_rows);
    if (neighbor >= 0) void focus_row(neighbor);
  }

  function delete_row(node: FlatTreeNode, index: number) {
    if (is_left_out_of_range(node) || is_in_selection(node)) {
      delete_selection(node);
      return;
    }
    if (!can_manage(node)) return;
    if (node.file_meta) {
      void action_registry.execute(ACTION_IDS.file_request_delete, node.path);
      return;
    }
    const next = filtered_nodes.findIndex(
      (entry, i) =>
        i > index && !entry.is_load_more && entry.depth <= node.depth,
    );
    const neighbor = next < 0 ? row_step(index, -1) : next;
    if (node.is_folder && on_request_delete_folder) {
      on_request_delete_folder(node.path);
    } else if (node.note && on_request_delete) {
      on_request_delete(node.note);
    } else {
      return;
    }
    move_focus(neighbor);
  }

  function handle_row_command(event: KeyboardEvent): boolean {
    const index = active_index;
    const node = filtered_nodes[index];
    if (!node) return false;
    switch (event.key) {
      case "ArrowDown":
        move_focus(row_step(index, 1), event.shiftKey);
        return true;
      case "ArrowUp":
        move_focus(row_step(index, -1), event.shiftKey);
        return true;
      case "Home":
        move_focus(row_step(-1, 1), event.shiftKey);
        return true;
      case "End":
        move_focus(row_step(filtered_nodes.length, -1), event.shiftKey);
        return true;
      case "ArrowRight":
        expand_or_enter(node, index);
        return true;
      case "ArrowLeft":
        collapse_or_leave(node, index);
        return true;
      case "F2":
        if (!event.repeat) rename_row(node);
        return true;
      case "Delete":
        if (!event.repeat) delete_row(node, index);
        return true;
      default:
        return false;
    }
  }

  function reset_drag_state() {
    dragging_items = [];
    drag_source_paths = new Set<string>();
    drag_over_target = null;
    drag_over_invalid = false;
  }

  function handle_toggle_star(path: string) {
    const is_multi = selected_items.length > 1 && selected_items.includes(path);
    const paths = is_multi ? [...selected_items] : [path];
    const is_all_starred = is_multi
      ? all_selected_starred
      : starred_paths.some((sp) => sp.toLowerCase() === path.toLowerCase());
    on_toggle_star?.({ paths, all_starred: is_all_starred });
  }

  function handle_row_pointer(node: FlatTreeNode, event: MouseEvent) {
    on_select_item?.({
      path: node.path,
      ordered_paths,
      range_excluded_paths,
      shift_key: event.shiftKey,
      additive_key: event.metaKey || event.ctrlKey,
    });
  }

  function handle_row_keydown(node: FlatTreeNode, event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    on_select_item?.({
      path: node.path,
      ordered_paths,
      range_excluded_paths,
      shift_key: event.shiftKey,
      additive_key: event.metaKey || event.ctrlKey,
    });
  }

  function handle_drag_start_row(node: FlatTreeNode, event: DragEvent) {
    if (node.is_load_more) {
      event.preventDefault();
      return;
    }
    const selected_set = new Set(selected_items);
    const source_paths =
      selected_set.has(node.path) && selected_items.length > 0
        ? selected_items.filter((path) => node_by_path.has(path))
        : [node.path];

    const items: MoveItem[] = source_paths
      .map((path) => node_by_path.get(path))
      .filter((entry): entry is FlatTreeNode => !!entry)
      .map((entry) => ({
        path: entry.path,
        is_folder: entry.is_folder,
      }));
    if (items.length === 0) {
      event.preventDefault();
      return;
    }

    dragging_items = items;
    drag_source_paths = new Set(items.map((item) => item.path));
    drag_over_target = null;
    drag_over_invalid = false;

    event.dataTransfer?.setData(
      "text/plain",
      items.map((item) => item.path).join("\n"),
    );
    event.dataTransfer?.setData(
      "application/x-carbide-filetree-count",
      String(items.length),
    );
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      drag_ghost_text =
        items.length === 1 ? node.name : `${items.length} items`;
      if (drag_ghost_el) {
        event.dataTransfer.setDragImage(drag_ghost_el, -24, 12);
      }
    }
  }

  function accepts_external_drop(event: DragEvent): boolean {
    return (
      dragging_items.length === 0 &&
      !!on_import_external_files &&
      is_external_file_drag(event.dataTransfer?.types)
    );
  }

  function handle_drag_over_target(target_folder: string, event: DragEvent) {
    if (accepts_external_drop(event)) {
      event.preventDefault();
      event.stopPropagation();
      drag_over_target = target_folder;
      drag_over_invalid = false;
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      return;
    }
    if (dragging_items.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    drag_over_target = target_folder;
    drag_over_invalid =
      get_invalid_drop_reason(dragging_items, target_folder) !== null;
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = drag_over_invalid ? "none" : "move";
    }
  }

  function handle_drop_target(target_folder: string, event: DragEvent) {
    if (accepts_external_drop(event)) {
      event.preventDefault();
      event.stopPropagation();
      const files = Array.from(event.dataTransfer?.files ?? []).filter(
        (file) => file.name,
      );
      if (files.length > 0) {
        on_import_external_files?.(files, target_folder);
      }
      reset_drag_state();
      return;
    }
    if (dragging_items.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const invalid = get_invalid_drop_reason(dragging_items, target_folder);
    if (!invalid) {
      on_move_items(dragging_items, target_folder, false);
    }
    reset_drag_state();
  }

  function handle_drag_over_row(node: FlatTreeNode, event: DragEvent) {
    if (accepts_external_drop(event)) {
      handle_drag_over_target(resolve_external_drop_folder(node), event);
      return;
    }
    if (!node.is_folder) {
      if (dragging_items.length > 0) {
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = "none";
        }
      }
      return;
    }
    handle_drag_over_target(node.path, event);
  }

  function handle_drag_leave_row(node: FlatTreeNode, _event: DragEvent) {
    if (drag_over_target === node.path) {
      drag_over_target = null;
      drag_over_invalid = false;
    }
  }

  function handle_drop_row(node: FlatTreeNode, event: DragEvent) {
    if (accepts_external_drop(event)) {
      handle_drop_target(resolve_external_drop_folder(node), event);
      return;
    }
    if (!node.is_folder) {
      return;
    }
    handle_drop_target(node.path, event);
  }

  function handle_drag_end(_node: FlatTreeNode, _event: DragEvent) {
    reset_drag_state();
  }

  function handle_container_drag_over(event: DragEvent) {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest(".TreeRow")) {
      return;
    }
    handle_drag_over_target("", event);
  }

  function handle_container_drop(event: DragEvent) {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest(".TreeRow")) {
      return;
    }
    handle_drop_target("", event);
  }

  let filter_query = $state("");
  let debounced_filter = $state("");
  let filter_debounce_timer: ReturnType<typeof setTimeout> | null = null;
  let filter_input_el: HTMLInputElement | null = $state(null);

  const FILTER_DEBOUNCE_MS = 100;

  // The folders of a filter result are open. The user can close them there with
  // no change to the open folders of the tree.
  const collapsed_paths = new SvelteSet<string>();
  const is_vault_filter = $derived(
    filter_nodes !== undefined && debounced_filter.trim() !== "",
  );
  const has_filter_query = $derived(filter_query.trim() !== "");

  $effect(() => {
    if (has_filter_query) untrack(() => on_start_filter?.());
  });

  $effect(() => {
    const q = filter_query;
    if (!q.trim()) {
      if (filter_debounce_timer) clearTimeout(filter_debounce_timer);
      filter_debounce_timer = null;
      debounced_filter = "";
      return;
    }
    if (filter_debounce_timer) clearTimeout(filter_debounce_timer);
    filter_debounce_timer = setTimeout(() => {
      filter_debounce_timer = null;
      collapsed_paths.clear();
      debounced_filter = q;
    }, FILTER_DEBOUNCE_MS);
  });

  const filtered_nodes = $derived.by(() => {
    const q = debounced_filter.trim();
    if (!q) return nodes;
    if (filter_nodes) return filter_nodes(q, collapsed_paths);
    return nodes.filter((node) => {
      if (node.is_load_more) return false;
      if (node.is_folder) return true;
      return fuzzy_score(q, node.name) !== null;
    });
  });

  // A folder of the filter result can hold files that the filter hides.
  const range_excluded_paths = $derived(
    debounced_filter.trim()
      ? filtered_nodes.filter((node) => node.is_folder).map(({ path }) => path)
      : [],
  );

  const match_count = $derived(
    filtered_nodes.filter((node) => !node.is_folder && !node.is_load_more)
      .length,
  );

  function clear_filter() {
    filter_query = "";
    debounced_filter = "";
  }

  // The row that has the focus in place of a node that is not in the tree.
  let stand_in_id: string | null = null;

  // The element of the focused row goes away with its node. The focus then goes
  // to the row that takes its place, before the browser moves it to the body.
  // A rename changes the nodes before it changes the focused path, so the focus
  // goes from that row to the renamed node when the path arrives.
  $effect.pre(() => {
    const next_nodes = filtered_nodes;
    const focused_path = stores.ui.filetree_focused_path;
    untrack(() => {
      const focused = document.activeElement;
      const row = scroll_container?.contains(focused)
        ? focused?.closest<HTMLElement>("[data-tree-index]")
        : null;
      if (!row && !is_focus_moving) return;

      const has_active_node = next_nodes.some((node) => node.id === active_id);
      if (has_active_node && stand_in_id === null) {
        void restore_dropped_focus();
        return;
      }

      const wanted = next_nodes.findIndex((node) => node.path === focused_path);
      if (wanted >= 0) {
        stand_in_id = null;
        void focus_row(wanted);
        return;
      }
      if (has_active_node || !row) return;
      const index = Math.min(Number(row.dataset.treeIndex), next_nodes.length);
      const stand_in = row_step(index - 1, 1);
      stand_in_id = next_nodes[stand_in]?.id ?? null;
      void focus_row(stand_in);
    });
  });

  // The virtualizer learns the new row count after the rows change, so a row
  // past the old count leaves the page for one render and drops the focus.
  async function restore_dropped_focus() {
    await tick();
    if (document.activeElement === document.body) await focus_row(active_index);
  }

  function accept_stand_in() {
    if (stand_in_id === null) return;
    stand_in_id = null;
    stores.ui.filetree_focused_path = filtered_nodes[active_index]?.path ?? "";
  }

  function handle_tree_keydown(event: KeyboardEvent) {
    accept_stand_in();
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && filter_query) {
      event.preventDefault();
      clear_filter();
      void focus_row(active_index);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (handle_row_command(event)) {
      event.preventDefault();
      return;
    }
    if (event.isComposing) return;
    // WebKit types into the note while its text selection stays there.
    if (event.key === "Backspace") event.preventDefault();
    if (event.key.length === 1 && (event.key !== " " || filter_query)) {
      event.preventDefault();
      filter_query += event.key;
      requestAnimationFrame(() => filter_input_el?.focus());
    }
  }

  function handle_tree_focus(event: FocusEvent) {
    const row =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-tree-index]")
        : null;
    const node = filtered_nodes.find(
      (entry) => entry.id === row?.dataset.treeId,
    );
    if (!node || node.is_load_more) return;
    active_id = node.id;
    if (node.id === stand_in_id) return;
    stand_in_id = null;
    stores.ui.filetree_focused_path = node.path;
  }

  function handle_filter_keydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      clear_filter();
      void focus_row(active_index);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      debounced_filter = filter_query;
      const match = filtered_nodes.findIndex((node) => !node.is_folder);
      move_focus(match < 0 ? active_index : match);
    }
  }
</script>

{#if filter_query}
  <div class="FileTreeFilter">
    <input
      bind:this={filter_input_el}
      bind:value={filter_query}
      class="FileTreeFilter__input"
      type="text"
      placeholder="Filter files…"
      onkeydown={handle_filter_keydown}
    />
    <span class="FileTreeFilter__count">{match_count}</span>
  </div>
  {#if debounced_filter && match_count === 0}
    <p class="px-2 py-1 text-xs text-muted-foreground" role="status">
      No file matches this name
    </p>
  {/if}
{/if}
<div
  bind:this={scroll_container}
  class="virtual-file-tree h-full w-full overflow-auto"
  data-tree-style={tree_style}
  data-show-blurb={show_blurb || undefined}
  role="tree"
  tabindex={active_index < 0 ? 0 : -1}
  aria-label="File tree"
  onkeydown={handle_tree_keydown}
  onfocusin={handle_tree_focus}
  onpointerdown={accept_stand_in}
  ondragover={handle_container_drag_over}
  ondrop={handle_container_drop}
  ondragleave={() => {
    if (drag_over_target === "") {
      drag_over_target = null;
      drag_over_invalid = false;
    }
  }}
>
  <div class="relative w-full" style="height: {total_size}px">
    {#each virtual_items as virtual_row (filtered_nodes[virtual_row.index]?.id ?? virtual_row.key)}
      {@const node = filtered_nodes[virtual_row.index]}
      {#if node}
        <div
          class="absolute left-0 top-0 w-full"
          data-tree-index={virtual_row.index}
          data-tree-id={node.id}
          style="height: {virtual_row.size}px; transform: translateY({virtual_row.start}px)"
        >
          <FileTreeRow
            {node}
            {show_blurb}
            {blurb_position}
            is_tab_stop={virtual_row.index === active_index}
            is_selected={selected_items.length <= 1 && is_current(node)}
            is_multi_selected={selected_items.includes(node.path)}
            is_starred={starred_paths.includes(node.path)}
            drag_over_state={drag_over_target === node.path
              ? drag_over_invalid
                ? "invalid"
                : "valid"
              : "none"}
            is_drag_source={drag_source_paths.has(node.path)}
            git_status={node.is_folder
              ? undefined
              : git_status_by_path.get(node.path)}
            on_row_pointer={handle_row_pointer}
            on_row_keydown={handle_row_keydown}
            on_drag_start_row={handle_drag_start_row}
            on_drag_over_row={handle_drag_over_row}
            on_drag_leave_row={handle_drag_leave_row}
            on_drop_row={handle_drop_row}
            on_drag_end_row={handle_drag_end}
            {on_toggle_folder}
            on_toggle_folder_node={is_vault_filter
              ? toggle_folder
              : on_toggle_folder_node}
            {on_select_note}
            {on_select_file}
            {on_select_folder}
            {on_request_delete}
            {on_request_rename}
            {on_request_delete_folder}
            {on_request_rename_folder}
            on_request_move={on_request_move_items
              ? (entry) => on_request_move_items(items_of(entry))
              : undefined}
            on_request_delete_selection={on_request_delete_items
              ? delete_selection
              : undefined}
            manageable_count={selected_rows.length}
            {on_request_create_note}
            {on_request_create_board}
            {on_request_create_canvas}
            {on_request_create_spreadsheet}
            {on_request_create_folder}
            {on_request_folder_note}
            {on_set_note_property}
            {on_open_to_side}
            {on_open_in_new_window}
            {on_reveal_in_finder}
            {on_generate_description}
            on_toggle_star={on_toggle_star ? handle_toggle_star : undefined}
            selection_count={selected_items.length}
            {all_selected_starred}
            {on_retry_load}
            {on_retry_load_more}
          />
        </div>
      {/if}
    {/each}
  </div>
  <div bind:this={drag_ghost_el} class="DragGhost" aria-hidden="true">
    {drag_ghost_text}
  </div>
</div>

<style>
  .FileTreeFilter {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--sidebar-border);
    background-color: var(--sidebar-background);
  }

  .FileTreeFilter__input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--sidebar-foreground);
    font-size: var(--text-xs);
    font-family: inherit;
  }

  .FileTreeFilter__count {
    font-size: var(--text-xs);
    color: var(--sidebar-foreground);
    opacity: 0.5;
  }

  :global(.virtual-file-tree[data-tree-style="compact"]) {
    --size-tree-row: 1.375rem;
    --size-tree-indent: 0.75rem;
  }

  :global(.virtual-file-tree[data-tree-style="macos_finder"]) {
    --size-tree-row: 1.5rem;
    --size-tree-indent: 1rem;
  }

  :global(.virtual-file-tree[data-tree-style="refined"]) {
    --size-tree-row: 1.625rem;
    --size-tree-indent: 0.875rem;
  }

  .DragGhost {
    position: fixed;
    top: -1000px;
    left: -1000px;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    background-color: var(--sidebar-accent);
    color: var(--sidebar-foreground);
    font-size: var(--text-xs);
    white-space: nowrap;
    pointer-events: none;
    z-index: 9999;
  }
</style>
