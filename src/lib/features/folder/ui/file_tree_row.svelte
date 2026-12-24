<script lang="ts">
  import InlineRenameField from "$lib/features/folder/ui/inline_rename_field.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import type { FlatTreeNode } from "$lib/shared/types/filetree";
  import type { NoteMeta } from "$lib/shared/types/note";
  import { is_linked_note_path } from "$lib/shared/types/note";
  import type { FileTreeBlurbPosition } from "$lib/shared/types/editor_settings";
  import { is_note_path } from "$lib/features/assistant";
  import { detect_file_type } from "$lib/features/document";
  import { file_icon_component } from "$lib/features/folder/ui/file_icons";
  import {
    NAMED_COLOR_OPTIONS,
    sanitize_note_color,
    sanitize_note_icon,
  } from "$lib/features/folder/domain/note_visuals";
  import * as ContextMenu from "$lib/components/ui/context-menu";
  import {
    ChevronRight,
    ChevronDown,
    Trash2,
    Pencil,
    LoaderCircle,
    CircleAlert,
    RefreshCw,
    FilePlus,
    FolderPlus,
    FolderInput,
    Star,
    StarOff,
    Copy,
    Columns2,
    AppWindow,
    FolderOpen,
    Bot,
    Palette,
    Smile,
    FileText,
  } from "@lucide/svelte";
  import { toast } from "$lib/shared/ui/toast";

  type Props = {
    node: FlatTreeNode;
    show_blurb?: boolean;
    blurb_position?: FileTreeBlurbPosition;
    is_selected: boolean;
    is_multi_selected?: boolean;
    is_starred?: boolean;
    drag_over_state?: "none" | "valid" | "invalid";
    is_drag_source?: boolean;
    is_tab_stop?: boolean;
    on_row_pointer?:
      | ((node: FlatTreeNode, event: MouseEvent) => void)
      | undefined;
    on_row_keydown?:
      | ((node: FlatTreeNode, event: KeyboardEvent) => void)
      | undefined;
    on_drag_start_row?:
      | ((node: FlatTreeNode, event: DragEvent) => void)
      | undefined;
    on_drag_over_row?:
      | ((node: FlatTreeNode, event: DragEvent) => void)
      | undefined;
    on_drag_leave_row?:
      | ((node: FlatTreeNode, event: DragEvent) => void)
      | undefined;
    on_drop_row?: ((node: FlatTreeNode, event: DragEvent) => void) | undefined;
    on_drag_end_row?:
      | ((node: FlatTreeNode, event: DragEvent) => void)
      | undefined;
    on_toggle_folder: (path: string) => void;
    on_toggle_folder_node?: ((node: FlatTreeNode) => void) | undefined;
    on_select_note: (path: string) => void;
    on_select_file?: ((path: string) => void) | undefined;
    on_select_folder: (path: string) => void;
    on_request_delete?: ((note: NoteMeta) => void) | undefined;
    git_status?: "modified" | "untracked" | undefined;
    on_request_rename?: ((note: NoteMeta) => void) | undefined;
    on_request_delete_folder?: ((folder_path: string) => void) | undefined;
    on_request_rename_folder?: ((folder_path: string) => void) | undefined;
    on_request_create_note?: ((folder_path: string) => void) | undefined;
    on_request_create_board?: ((folder: string) => void) | undefined;
    on_request_create_canvas?: (() => void) | undefined;
    on_request_create_spreadsheet?: ((folder_path: string) => void) | undefined;
    on_request_create_folder?: ((folder_path: string) => void) | undefined;
    on_request_folder_note?: ((folder_path: string) => void) | undefined;
    on_set_note_property?:
      | ((note_path: string, key: string, value: string) => void)
      | undefined;
    on_toggle_star?: ((path: string) => void) | undefined;
    on_request_move?: ((node: FlatTreeNode) => void) | undefined;
    on_request_delete_selection?: ((node: FlatTreeNode) => void) | undefined;
    manageable_count?: number;
    selection_count?: number;
    all_selected_starred?: boolean;
    on_open_to_side?: ((path: string) => void) | undefined;
    on_open_in_new_window?: ((file_path: string) => void) | undefined;
    on_reveal_in_finder?: ((path: string) => void) | undefined;
    on_generate_description?: ((path: string) => void) | undefined;
    on_retry_load: (path: string) => void;
    on_retry_load_more: (folder_path: string) => void;
  };

  let {
    node,
    show_blurb = false,
    blurb_position = "caption",
    is_selected,
    is_multi_selected = false,
    is_starred = false,
    drag_over_state = "none",
    is_drag_source = false,
    is_tab_stop = true,
    on_row_pointer,
    on_row_keydown,
    on_drag_start_row,
    on_drag_over_row,
    on_drag_leave_row,
    on_drop_row,
    on_drag_end_row,
    on_toggle_folder,
    on_toggle_folder_node,
    on_select_note,
    on_select_file,
    on_select_folder,
    on_request_delete,
    git_status,
    on_request_rename,
    on_request_delete_folder,
    on_request_rename_folder,
    on_request_create_note,
    on_request_create_board,
    on_request_create_canvas,
    on_request_create_spreadsheet,
    on_request_create_folder,
    on_request_folder_note,
    on_set_note_property,
    on_toggle_star,
    on_request_move,
    on_request_delete_selection,
    manageable_count = 0,
    selection_count = 1,
    all_selected_starred = false,
    on_open_to_side,
    on_open_in_new_window,
    on_reveal_in_finder,
    on_generate_description,
    on_retry_load,
    on_retry_load_more,
  }: Props = $props();

  const is_linked = $derived(is_linked_note_path(node.path));
  const is_in_selection = $derived(selection_count > 1 && is_multi_selected);
  const { action_registry, stores } = use_app_context();

  const inline_rename = $derived(
    stores.ui.inline_rename?.path === node.path &&
      stores.ui.inline_rename.kind === (node.is_folder ? "folder" : "note")
      ? stores.ui.inline_rename
      : null,
  );
  const git_badge = $derived(
    git_status === "modified"
      ? { letter: "M", label: "Modified" }
      : git_status === "untracked"
        ? { letter: "U", label: "Untracked" }
        : null,
  );

  function start_inline_rename() {
    void action_registry.execute(
      ACTION_IDS.file_start_inline_rename,
      node.is_folder ? "folder" : "note",
      node.path,
      node.name,
    );
  }

  function keep_inline_rename_focus(event: Event) {
    if (inline_rename) event.preventDefault();
  }

  function update_inline_rename(draft: string) {
    void action_registry.execute(ACTION_IDS.file_update_inline_rename, draft);
  }

  function cancel_inline_rename() {
    void action_registry.execute(ACTION_IDS.file_cancel_inline_rename);
  }

  function commit_inline_rename() {
    return action_registry.execute(
      node.is_folder
        ? ACTION_IDS.folder_commit_inline_rename
        : ACTION_IDS.note_commit_inline_rename,
    );
  }

  const visual_note = $derived(node.note ?? node.folder_note);
  const note_color = $derived(
    visual_note ? sanitize_note_color(visual_note.color) : null,
  );
  const note_icon = $derived(
    visual_note ? sanitize_note_icon(visual_note.icon) : null,
  );

  function activate_row() {
    if (node.is_folder) {
      if (on_toggle_folder_node) {
        on_toggle_folder_node(node);
      } else {
        on_toggle_folder(node.path);
      }
      on_select_folder(node.path);
    } else if (node.note) {
      on_select_note(node.path);
    } else if (node.file_meta) {
      on_select_file?.(node.path);
    }
  }

  function handle_click(event: MouseEvent) {
    if (on_row_pointer) {
      on_row_pointer(node, event);
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      return;
    }
    activate_row();
  }

  function handle_keydown(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    if (on_row_keydown) {
      on_row_keydown(node, e);
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        return;
      }
      activate_row();
    }
  }

  function handle_toggle(e: MouseEvent) {
    e.stopPropagation();
    if (node.is_folder) {
      if (on_toggle_folder_node) {
        on_toggle_folder_node(node);
      } else {
        on_toggle_folder(node.path);
      }
      on_select_folder(node.path);
    } else if (node.note) {
      on_select_note(node.path);
    }
  }

  function handle_retry(e: MouseEvent) {
    e.stopPropagation();
    on_retry_load(node.path);
  }

  function handle_retry_load_more() {
    on_retry_load_more(node.parent_path ?? "");
  }

  function handle_toggle_keydown(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (on_toggle_folder_node) {
        on_toggle_folder_node(node);
      } else {
        on_toggle_folder(node.path);
      }
      on_select_folder(node.path);
    }
  }

  const has_blurb = $derived(
    show_blurb && !node.is_folder && !node.is_load_more && !!node.note?.blurb,
  );
  const primary_text = $derived(
    has_blurb && blurb_position === "heading" ? node.note!.blurb : node.name,
  );
  const secondary_text = $derived(
    has_blurb
      ? blurb_position === "heading"
        ? node.name
        : node.note!.blurb
      : "",
  );
</script>

{#snippet row_content()}
  <div
    class="TreeRow"
    class:TreeRow--selected={is_selected}
    class:TreeRow--multi-selected={is_multi_selected}
    class:TreeRow--folder={node.is_folder}
    class:TreeRow--has-blurb={has_blurb}
    class:TreeRow--drag-source={is_drag_source}
    class:TreeRow--drag-over={drag_over_state === "valid"}
    class:TreeRow--drag-invalid={drag_over_state === "invalid"}
    class:TreeRow--git-modified={git_status === "modified"}
    class:TreeRow--git-untracked={git_status === "untracked"}
    style="--tree-depth: {node.depth};{note_color
      ? ` --note-color: ${note_color};`
      : ''}"
    role="treeitem"
    aria-level={node.depth + 1}
    aria-expanded={node.is_folder ? node.is_expanded : undefined}
    tabindex={is_tab_stop ? 0 : -1}
    draggable={!node.is_load_more}
    aria-selected={is_selected}
    onclick={(event) => handle_click(event)}
    onkeydown={handle_keydown}
    ondragstart={(event) => on_drag_start_row?.(node, event)}
    ondragover={(event) => on_drag_over_row?.(node, event)}
    ondragleave={(event) => on_drag_leave_row?.(node, event)}
    ondrop={(event) => on_drop_row?.(node, event)}
    ondragend={(event) => on_drag_end_row?.(node, event)}
  >
    {#if note_color}
      <span class="TreeRow__color-stripe" aria-hidden="true"></span>
    {/if}
    {#if node.is_folder}
      {#if node.has_error}
        <button
          type="button"
          tabindex="-1"
          class="TreeRow__toggle"
          onclick={handle_retry}
          title={node.error_message ?? "Failed to load folder"}
          aria-label="Retry loading"
        >
          <CircleAlert class="TreeRow__icon TreeRow__icon--error" />
        </button>
      {:else}
        <button
          type="button"
          tabindex="-1"
          class="TreeRow__toggle"
          onclick={handle_toggle}
          onkeydown={handle_toggle_keydown}
          aria-label={node.is_expanded ? "Collapse" : "Expand"}
          disabled={node.is_loading}
        >
          {#if node.is_loading}
            <LoaderCircle class="TreeRow__icon TreeRow__icon--spin" />
          {:else if node.is_expanded}
            <ChevronDown class="TreeRow__icon" />
          {:else}
            <ChevronRight class="TreeRow__icon" />
          {/if}
        </button>
      {/if}
      {#if note_icon}
        <span
          class="TreeRow__type-icon TreeRow__type-icon--emoji"
          aria-hidden="true">{note_icon}</span
        >
      {/if}
      {#if inline_rename}
        {@render rename_field(inline_rename)}
      {:else}
        <span class="TreeRow__label">{node.name}</span>
      {/if}
      {#if is_starred}
        <Star class="TreeRow__star-icon" />
      {/if}
      {#if node.has_error}
        <button
          type="button"
          tabindex="-1"
          class="TreeRow__action"
          onclick={handle_retry}
          aria-label="Retry loading"
        >
          <RefreshCw />
        </button>
      {/if}
    {:else if node.file_meta}
      {@const IconComponent = file_icon_component(node.file_meta.extension)}
      <IconComponent class="TreeRow__type-icon" />
      <span class="TreeRow__label TreeRow__label--file">{node.name}</span>
    {:else}
      {#if note_icon}
        <span
          class="TreeRow__type-icon TreeRow__type-icon--emoji"
          aria-hidden="true">{note_icon}</span
        >
      {:else}
        <FileText class="TreeRow__type-icon" />
      {/if}
      {#if inline_rename}
        {@render rename_field(inline_rename)}
      {:else if has_blurb}
        <span class="TreeRow__label-group">
          <span class="TreeRow__label TreeRow__label--primary"
            >{primary_text}</span
          >
          <span class="TreeRow__label TreeRow__label--secondary"
            >{secondary_text}</span
          >
        </span>
      {:else}
        <span class="TreeRow__label">{node.name}</span>
      {/if}
      {#if is_starred}
        <Star class="TreeRow__star-icon" />
      {/if}
      {#if git_badge}
        <span
          class="TreeRow__git TreeRow__git--{git_status}"
          role="img"
          aria-label={git_badge.label}
          title={git_badge.label}>{git_badge.letter}</span
        >
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet rename_field(rename: NonNullable<typeof inline_rename>)}
  <InlineRenameField
    draft={rename.draft}
    original={node.name}
    error={rename.error}
    on_input={update_inline_rename}
    on_commit={commit_inline_rename}
    on_cancel={cancel_inline_rename}
  />
{/snippet}

{#snippet selection_menu()}
  <ContextMenu.Item onSelect={() => on_toggle_star?.(node.path)}>
    {#if all_selected_starred}
      <StarOff class="mr-2 h-4 w-4" />
      <span>Unstar {selection_count} items</span>
    {:else}
      <Star class="mr-2 h-4 w-4" />
      <span>Star {selection_count} items</span>
    {/if}
  </ContextMenu.Item>
  {#if manageable_count > 0 && on_request_move}
    <ContextMenu.Item onSelect={() => on_request_move(node)}>
      <FolderInput class="mr-2 h-4 w-4" />
      <span>Move {manageable_count} items…</span>
    </ContextMenu.Item>
  {/if}
  {#if manageable_count > 0 && on_request_delete_selection}
    <ContextMenu.Separator />
    <ContextMenu.Item onSelect={() => on_request_delete_selection(node)}>
      <Trash2 class="mr-2 h-4 w-4" />
      <span>Delete {manageable_count} items</span>
    </ContextMenu.Item>
  {/if}
{/snippet}

{#snippet move_item()}
  {#if on_request_move}
    <ContextMenu.Item onSelect={() => on_request_move(node)}>
      <FolderInput class="mr-2 h-4 w-4" />
      <span>Move to…</span>
    </ContextMenu.Item>
  {/if}
{/snippet}

{#snippet note_visual_menu(
  note_path: string,
  color_label: string,
  icon_label: string,
)}
  <ContextMenu.Sub>
    <ContextMenu.SubTrigger>
      <Palette class="mr-2 h-4 w-4" />
      <span>{color_label}</span>
    </ContextMenu.SubTrigger>
    <ContextMenu.SubContent>
      {#each NAMED_COLOR_OPTIONS as color (color)}
        <ContextMenu.Item
          onSelect={() => on_set_note_property?.(note_path, "color", color)}
        >
          <span
            class="mr-2 inline-block size-3 rounded-full border border-border"
            style="background-color: {color};"
            aria-hidden="true"
          ></span>
          <span class="capitalize">{color}</span>
        </ContextMenu.Item>
      {/each}
    </ContextMenu.SubContent>
  </ContextMenu.Sub>
  <ContextMenu.Sub>
    <ContextMenu.SubTrigger>
      <Smile class="mr-2 h-4 w-4" />
      <span>{icon_label}</span>
    </ContextMenu.SubTrigger>
    <ContextMenu.SubContent class="p-2">
      <input
        class="h-7 w-40 rounded border border-input bg-background px-2 text-xs"
        type="text"
        placeholder="Emoji or glyph"
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key !== "Enter") return;
          e.preventDefault();
          const icon = sanitize_note_icon(e.currentTarget.value);
          if (icon) {
            on_set_note_property?.(note_path, "icon", icon);
          }
        }}
      />
    </ContextMenu.SubContent>
  </ContextMenu.Sub>
{/snippet}

{#if node.is_load_more}
  <div
    class="TreeRow TreeRow--load-more"
    style="--tree-depth: {node.depth}"
    role="presentation"
  >
    {#if node.has_error}
      <button
        type="button"
        class="TreeRow__toggle"
        onclick={handle_retry_load_more}
        aria-label="Retry loading more"
      >
        <RefreshCw class="TreeRow__icon TreeRow__icon--error" />
      </button>
      <span class="TreeRow__label TreeRow__label--muted">
        {node.error_message ?? "Failed to load more. Retry."}
      </span>
    {:else}
      <span class="TreeRow__spacer"></span>
      <LoaderCircle class="TreeRow__icon TreeRow__icon--spin" />
      <span class="TreeRow__label TreeRow__label--muted">Loading more...</span>
    {/if}
  </div>
{:else if node.is_folder}
  <ContextMenu.Root>
    <ContextMenu.Trigger class="w-full">
      {@render row_content()}
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content onCloseAutoFocus={keep_inline_rename_focus}>
        {#if is_in_selection}
          {@render selection_menu()}
        {:else}
          {#if !is_linked}
            <ContextMenu.Item
              onSelect={() => {
                on_request_create_note?.(node.path);
              }}
            >
              <FilePlus class="mr-2 h-4 w-4" />
              <span>New Note</span>
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => {
                if (on_request_create_folder) {
                  on_request_create_folder(node.path);
                }
              }}
            >
              <FolderPlus class="mr-2 h-4 w-4" />
              <span>New Folder</span>
            </ContextMenu.Item>
            {#if on_request_create_board}
              <ContextMenu.Item
                onSelect={() => on_request_create_board(node.path)}
              >
                <FilePlus class="mr-2 h-4 w-4" />
                <span>New Board</span>
              </ContextMenu.Item>
            {/if}
            {#if on_request_create_canvas}
              <ContextMenu.Item onSelect={() => on_request_create_canvas()}>
                <FilePlus class="mr-2 h-4 w-4" />
                <span>New Drawing</span>
              </ContextMenu.Item>
            {/if}
            {#if on_request_create_spreadsheet}
              <ContextMenu.Item
                onSelect={() => on_request_create_spreadsheet(node.path)}
              >
                <FilePlus class="mr-2 h-4 w-4" />
                <span>New Spreadsheet</span>
              </ContextMenu.Item>
            {/if}
            {#if on_request_folder_note}
              <ContextMenu.Item
                onSelect={() => on_request_folder_note(node.path)}
              >
                <FileText class="mr-2 h-4 w-4" />
                <span
                  >{node.folder_note
                    ? "Open Folder Note"
                    : "Create Folder Note"}</span
                >
              </ContextMenu.Item>
            {/if}
            {#if on_set_note_property && node.folder_note}
              {@render note_visual_menu(
                node.folder_note.path,
                "Folder Color",
                "Folder Icon",
              )}
            {/if}
            <ContextMenu.Separator />
          {/if}
          <ContextMenu.Item onSelect={() => on_toggle_star?.(node.path)}>
            {#if is_starred}
              <StarOff class="mr-2 h-4 w-4" />
              <span>Unstar</span>
            {:else}
              <Star class="mr-2 h-4 w-4" />
              <span>Star</span>
            {/if}
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(node.path);
                toast.success("Path copied");
              } catch {
                toast.error("Failed to copy path");
              }
            }}
          >
            <Copy class="mr-2 h-4 w-4" />
            <span>Copy Folder Path</span>
          </ContextMenu.Item>
          {#if !is_linked && (on_request_rename_folder || on_request_delete_folder)}
            <ContextMenu.Separator />
            {#if on_request_rename_folder}
              <ContextMenu.Item onSelect={start_inline_rename}>
                <Pencil class="mr-2 h-4 w-4" />
                <span>Rename</span>
              </ContextMenu.Item>
            {/if}
            {@render move_item()}
            {#if on_request_delete_folder}
              <ContextMenu.Item
                onSelect={() => {
                  on_request_delete_folder(node.path);
                }}
              >
                <Trash2 class="mr-2 h-4 w-4" />
                <span>Delete</span>
              </ContextMenu.Item>
            {/if}
          {/if}
        {/if}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
{:else if node.file_meta}
  <ContextMenu.Root>
    <ContextMenu.Trigger class="w-full">
      {@render row_content()}
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content>
        {#if is_in_selection}
          {@render selection_menu()}
        {:else}
          <ContextMenu.Item
            data-testid="file-menu-save-as"
            onSelect={() =>
              void action_registry.execute(ACTION_IDS.file_save_as, node.path)}
            >Save As</ContextMenu.Item
          >
          <ContextMenu.Item
            data-testid="file-menu-rename"
            onSelect={() =>
              void action_registry.execute(
                ACTION_IDS.file_request_rename,
                node.path,
              )}>Rename</ContextMenu.Item
          >
          {@render move_item()}
          <ContextMenu.Item
            data-testid="file-menu-duplicate"
            onSelect={() =>
              void action_registry.execute(
                ACTION_IDS.file_duplicate,
                node.path,
              )}>Duplicate</ContextMenu.Item
          >
          <ContextMenu.Item
            data-testid="file-menu-delete"
            onSelect={() =>
              void action_registry.execute(
                ACTION_IDS.file_request_delete,
                node.path,
              )}>Delete</ContextMenu.Item
          >
          <ContextMenu.Separator />
          {#if on_open_to_side}
            <ContextMenu.Item onSelect={() => on_open_to_side(node.path)}>
              <Columns2 class="mr-2 h-4 w-4" />
              <span>Open to Side</span>
            </ContextMenu.Item>
          {/if}
          {#if on_open_in_new_window}
            <ContextMenu.Item onSelect={() => on_open_in_new_window(node.path)}>
              <AppWindow class="mr-2 h-4 w-4" />
              <span>Open in New Window</span>
            </ContextMenu.Item>
          {/if}
          {#if on_open_to_side || on_open_in_new_window}
            <ContextMenu.Separator />
          {/if}
          <ContextMenu.Item
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(node.path);
                toast.success("Path copied");
              } catch {
                toast.error("Failed to copy path");
              }
            }}
          >
            <Copy class="mr-2 h-4 w-4" />
            <span>Copy File Path</span>
          </ContextMenu.Item>
          {#if on_reveal_in_finder}
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => on_reveal_in_finder(node.path)}>
              <FolderOpen class="mr-2 h-4 w-4" />
              <span>Reveal in File Manager</span>
            </ContextMenu.Item>
          {/if}
        {/if}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
{:else if node.note}
  <ContextMenu.Root>
    <ContextMenu.Trigger class="w-full">
      {@render row_content()}
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content onCloseAutoFocus={keep_inline_rename_focus}>
        {#if is_in_selection}
          {@render selection_menu()}
        {:else}
          <ContextMenu.Item
            data-testid="note-menu-save-as"
            onSelect={() =>
              void action_registry.execute(ACTION_IDS.file_save_as, node.path)}
            >Save As</ContextMenu.Item
          >
          <ContextMenu.Item onSelect={() => on_toggle_star?.(node.path)}>
            {#if is_starred}
              <StarOff class="mr-2 h-4 w-4" />
              <span>Unstar</span>
            {:else}
              <Star class="mr-2 h-4 w-4" />
              <span>Star</span>
            {/if}
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(node.path);
                toast.success("Path copied");
              } catch {
                toast.error("Failed to copy path");
              }
            }}
          >
            <Copy class="mr-2 h-4 w-4" />
            <span>Copy File Path</span>
          </ContextMenu.Item>
          {#if node.note && on_set_note_property && !is_linked && is_note_path(node.path)}
            {@render note_visual_menu(node.note.path, "Color", "Icon")}
          {/if}
          {#if is_linked && on_reveal_in_finder}
            <ContextMenu.Separator />
            <ContextMenu.Item
              onSelect={() =>
                on_reveal_in_finder(node.note?.external_file_path ?? node.path)}
            >
              <FolderOpen class="mr-2 h-4 w-4" />
              <span>Reveal in File Manager</span>
            </ContextMenu.Item>
          {/if}
          {#if !is_linked && on_open_to_side}
            <ContextMenu.Item
              onSelect={() => {
                on_open_to_side(node.path);
              }}
            >
              <Columns2 class="mr-2 h-4 w-4" />
              <span>Open to Side</span>
            </ContextMenu.Item>
          {/if}
          {#if !is_linked && on_open_in_new_window}
            <ContextMenu.Item onSelect={() => on_open_in_new_window(node.path)}>
              <AppWindow class="mr-2 h-4 w-4" />
              <span>Open in New Window</span>
            </ContextMenu.Item>
          {/if}
          {#if !is_linked && on_generate_description && is_note_path(node.path)}
            <ContextMenu.Separator />
            <ContextMenu.Item
              onSelect={() => on_generate_description(node.path)}
            >
              <Bot class="mr-2 h-4 w-4" />
              <span>Generate Description</span>
            </ContextMenu.Item>
          {/if}
          {#if !is_linked && (on_request_rename || on_request_delete)}
            <ContextMenu.Separator />
            {#if on_request_rename}
              <ContextMenu.Item onSelect={start_inline_rename}>
                <Pencil class="mr-2 h-4 w-4" />
                <span>Rename</span>
              </ContextMenu.Item>
            {/if}
            {@render move_item()}
            {#if on_request_delete}
              <ContextMenu.Item
                onSelect={() => {
                  if (node.note) {
                    on_request_delete(node.note);
                  }
                }}
              >
                <Trash2 class="mr-2 h-4 w-4" />
                <span>Delete</span>
              </ContextMenu.Item>
            {/if}
          {/if}
        {/if}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
{/if}

<style>
  /* ── Base (shared across all variants) ── */

  .TreeRow {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    width: 100%;
    height: var(--size-tree-row);
    padding-inline-start: calc(
      var(--size-tree-base-padding) + var(--tree-depth) *
        var(--size-tree-indent)
    );
    padding-inline-end: var(--space-2);
    font-size: var(--text-sm);
  }

  .TreeRow--has-blurb {
    height: calc(var(--size-tree-row) + var(--size-tree-blurb-extra));
  }

  .TreeRow:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }

  .TreeRow--drag-source {
    opacity: 0.65;
  }

  .TreeRow--drag-over {
    background-color: var(--sidebar-accent);
    outline: 1px solid var(--ring);
    outline-offset: -1px;
  }

  .TreeRow--drag-invalid {
    outline: 1px solid var(--destructive);
    outline-offset: -1px;
  }

  .TreeRow--load-more {
    cursor: default;
    color: var(--muted-foreground);
  }

  .TreeRow__toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--size-icon-md);
    height: var(--size-icon-md);
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
  }

  .TreeRow__toggle:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .TreeRow__spacer {
    width: var(--size-icon-md);
    flex-shrink: 0;
  }

  .TreeRow__label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .TreeRow__git {
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .TreeRow--git-modified .TreeRow__label,
  .TreeRow__git--modified {
    color: var(--warning, var(--foreground));
  }

  .TreeRow--git-untracked .TreeRow__label,
  .TreeRow__git--untracked {
    color: var(--success, var(--foreground));
  }

  .TreeRow__label--muted {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .TreeRow__label-group {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--size-tree-blurb-gap);
  }

  .TreeRow__label--primary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1.3;
    font-weight: 500;
    color: var(--sidebar-foreground);
  }

  .TreeRow__label--secondary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    line-height: 1.2;
    opacity: 0.7;
  }

  .TreeRow__action {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--size-icon-md);
    height: var(--size-icon-md);
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    transition: color var(--duration-fast) var(--ease-default);
  }

  .TreeRow__action:hover {
    color: var(--foreground);
  }

  :global(.TreeRow__icon) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
  }

  :global(.TreeRow__icon--spin) {
    animation: spin 1s linear infinite;
  }

  :global(.TreeRow__icon--error) {
    color: var(--destructive);
  }

  :global(.TreeRow__type-icon) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
    flex-shrink: 0;
    opacity: 0.5;
    --_offset: calc((var(--size-icon-md) - var(--size-icon-sm)) / 2);
    margin-inline-start: var(--_offset);
    margin-inline-end: var(--_offset);
  }

  :global(.TreeRow__type-icon--emoji) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--size-icon-md);
    height: var(--size-icon-sm);
    flex-shrink: 0;
    opacity: 1;
    font-size: var(--text-sm);
    line-height: 1;
    margin-inline-start: 0;
    margin-inline-end: 0;
  }

  .TreeRow__color-stripe {
    position: absolute;
    inset-block: 4px;
    inset-inline-start: calc(
      var(--size-tree-base-padding) + var(--tree-depth) *
        var(--size-tree-indent) - 4px
    );
    width: 2px;
    border-radius: 1px;
    background: var(--note-color);
    pointer-events: none;
  }

  :global(.TreeRow__star-icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
    flex-shrink: 0;
    color: var(--warning);
    fill: currentColor;
    margin-inline-start: var(--space-1);
    opacity: 0.8;
  }

  :global(.TreeRow__action svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  /* ── Variant: default ── */

  :global([data-tree-style="default"]) .TreeRow {
    border-radius: var(--radius-sm);
    color: var(--sidebar-foreground);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  :global([data-tree-style="default"]) .TreeRow::before {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: calc(
      var(--size-tree-base-padding) + var(--size-icon-md) / 2
    );
    width: calc(var(--tree-depth) * var(--size-tree-indent));
    pointer-events: none;
    background-image: linear-gradient(
      to right,
      var(--border-subtle) 0,
      var(--border-subtle) 1px,
      transparent 1px
    );
    background-size: var(--size-tree-indent) 100%;
  }

  :global([data-tree-style="default"]) .TreeRow:hover {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 50%,
      transparent
    );
  }

  :global([data-tree-style="default"]) .TreeRow--selected {
    background-color: var(--sidebar-accent);
    color: var(--sidebar-accent-foreground);
  }

  :global([data-tree-style="default"]) .TreeRow--selected:hover {
    background-color: var(--sidebar-accent);
  }

  :global([data-tree-style="default"])
    .TreeRow--multi-selected:not(.TreeRow--selected) {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  :global([data-tree-style="default"]) .TreeRow--load-more:hover {
    background-color: transparent;
  }

  :global([data-tree-style="default"]) .TreeRow--folder .TreeRow__label {
    font-weight: 500;
  }

  :global([data-tree-style="default"]) .TreeRow__label--file {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="default"]) .TreeRow__toggle {
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  :global([data-tree-style="default"]) .TreeRow__toggle:hover:not(:disabled) {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent-foreground) 10%,
      transparent
    );
  }

  /* ── Variant: airy_minimal ── */

  :global([data-tree-style="airy_minimal"]) .TreeRow {
    border-radius: 0;
    height: 1.75rem;
    color: var(--muted-foreground);
    transition: color var(--duration-fast) var(--ease-default);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow:hover {
    color: var(--sidebar-foreground);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow--selected {
    color: var(--sidebar-foreground);
    box-shadow: inset 2px 0 0 0 var(--sidebar-active-bar);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow--selected:hover {
    color: var(--sidebar-foreground);
  }

  :global([data-tree-style="airy_minimal"])
    .TreeRow--multi-selected:not(.TreeRow--selected) {
    color: var(--interactive);
    box-shadow: inset 2px 0 0 0 var(--interactive-muted);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow--load-more:hover {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow--folder .TreeRow__label {
    font-weight: 400;
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow__label--file {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="airy_minimal"]) .TreeRow__toggle {
    transition: color var(--duration-fast) var(--ease-default);
  }

  :global([data-tree-style="airy_minimal"])
    .TreeRow__toggle:hover:not(:disabled) {
    color: var(--sidebar-foreground);
  }

  /* ── Variant: compact ── */

  :global([data-tree-style="compact"]) .TreeRow {
    border-radius: 0;
    color: var(--sidebar-foreground);
    font-size: var(--text-xs);
    transition: none;
  }

  :global([data-tree-style="compact"]) .TreeRow:hover {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 70%,
      transparent
    );
  }

  :global([data-tree-style="compact"]) .TreeRow--selected {
    background-color: var(--sidebar-accent);
  }

  :global([data-tree-style="compact"]) .TreeRow--selected:hover {
    background-color: var(--sidebar-accent);
  }

  :global([data-tree-style="compact"])
    .TreeRow--multi-selected:not(.TreeRow--selected) {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  :global([data-tree-style="compact"]) .TreeRow--load-more:hover {
    background-color: transparent;
  }

  :global([data-tree-style="compact"]) .TreeRow--folder .TreeRow__label {
    font-weight: 400;
  }

  :global([data-tree-style="compact"]) .TreeRow__label--file {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="compact"]) .TreeRow__toggle {
    transition: none;
  }

  :global([data-tree-style="compact"]) .TreeRow__toggle:hover:not(:disabled) {
    color: var(--sidebar-foreground);
  }

  /* ── Variant: macos_finder ── */

  :global([data-tree-style="macos_finder"]) .TreeRow {
    border-radius: 9999px;
    margin-inline: var(--space-1);
    width: calc(100% - var(--space-1) * 2);
    color: var(--sidebar-foreground);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  :global([data-tree-style="macos_finder"]) .TreeRow:hover {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 65%,
      transparent
    );
  }

  :global([data-tree-style="macos_finder"]) .TreeRow--selected {
    background-color: var(--interactive);
    color: var(--primary-foreground);
  }

  :global([data-tree-style="macos_finder"]) .TreeRow--selected:hover {
    background-color: var(--interactive-hover);
    color: var(--primary-foreground);
  }

  :global([data-tree-style="macos_finder"])
    .TreeRow--multi-selected:not(.TreeRow--selected) {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  :global([data-tree-style="macos_finder"]) .TreeRow--load-more:hover {
    background-color: transparent;
  }

  :global([data-tree-style="macos_finder"]) .TreeRow--folder .TreeRow__label {
    font-weight: 500;
  }

  :global([data-tree-style="macos_finder"]) .TreeRow__label--file {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="macos_finder"])
    .TreeRow--selected
    .TreeRow__label--file {
    color: var(--primary-foreground);
  }

  :global([data-tree-style="macos_finder"]) .TreeRow__toggle {
    transition: none;
  }

  :global([data-tree-style="macos_finder"])
    .TreeRow__toggle:hover:not(:disabled) {
    color: var(--sidebar-foreground);
  }

  :global([data-tree-style="macos_finder"])
    .TreeRow--selected
    .TreeRow__toggle {
    color: var(--primary-foreground);
  }

  /* ── Variant: refined ── */

  :global([data-tree-style="refined"]) .TreeRow {
    border-radius: var(--radius-sm);
    color: var(--sidebar-foreground);
    transition:
      background-color 80ms var(--ease-default),
      color 80ms var(--ease-default);
  }

  :global([data-tree-style="refined"]) .TreeRow::before {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: calc(
      var(--size-tree-base-padding) + var(--size-icon-md) / 2
    );
    width: calc(var(--tree-depth) * var(--size-tree-indent));
    pointer-events: none;
    background-image: linear-gradient(
      to right,
      color-mix(in oklch, var(--border-subtle) 50%, transparent) 0,
      color-mix(in oklch, var(--border-subtle) 50%, transparent) 1px,
      transparent 1px
    );
    background-size: var(--size-tree-indent) 100%;
  }

  :global([data-tree-style="refined"]) .TreeRow:hover {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 55%,
      transparent
    );
  }

  :global([data-tree-style="refined"]) .TreeRow--selected {
    background-color: color-mix(in oklch, var(--muted) 70%, transparent);
  }

  :global([data-tree-style="refined"]) .TreeRow--selected:hover {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 60%,
      transparent
    );
  }

  :global([data-tree-style="refined"])
    .TreeRow--multi-selected:not(.TreeRow--selected) {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  :global([data-tree-style="refined"]) .TreeRow--load-more:hover {
    background-color: transparent;
  }

  :global([data-tree-style="refined"]) .TreeRow--folder .TreeRow__label {
    font-weight: 500;
  }

  :global([data-tree-style="refined"]) .TreeRow__label--file {
    color: var(--muted-foreground);
  }

  :global([data-tree-style="refined"]) .TreeRow__toggle {
    transition: background-color 80ms var(--ease-default);
  }

  :global([data-tree-style="refined"]) .TreeRow__toggle:hover:not(:disabled) {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent-foreground) 8%,
      transparent
    );
  }

  /* ── Folder highlight when blurbs are shown ── */

  :global([data-show-blurb]) .TreeRow--folder {
    height: calc(var(--size-tree-row) - 8px);
  }

  :global([data-show-blurb][data-tree-style="default"])
    .TreeRow--folder.TreeRow--selected {
    background-color: var(--sidebar-accent);
  }

  :global([data-show-blurb][data-tree-style="airy_minimal"])
    .TreeRow--folder.TreeRow--selected {
    box-shadow: inset 2px 0 0 0
      color-mix(in oklch, var(--interactive) 65%, transparent);
  }

  :global([data-show-blurb][data-tree-style="compact"])
    .TreeRow--folder.TreeRow--selected {
    background-color: color-mix(
      in oklch,
      var(--sidebar-accent) 55%,
      transparent
    );
  }

  :global([data-show-blurb][data-tree-style="macos_finder"])
    .TreeRow--folder.TreeRow--selected {
    background-color: color-mix(in oklch, var(--interactive) 70%, transparent);
  }

  :global([data-show-blurb][data-tree-style="macos_finder"])
    .TreeRow--has-blurb {
    border-radius: var(--radius-lg);
  }

  :global([data-show-blurb][data-tree-style="refined"])
    .TreeRow--folder.TreeRow--selected {
    background-color: color-mix(in oklch, var(--muted) 50%, transparent);
  }

  /* ----- Sidebar active-shape contract (tree rows) ----- */
  :global([data-sidebar-active="ribbon"]) .TreeRow--selected::after {
    content: "";
    position: absolute;
    inset-block: 25%;
    inset-inline-start: 0;
    width: 2px;
    background: var(--sidebar-active-bar);
    border-radius: 1px;
  }

  :global([data-sidebar-active="weight"]) .TreeRow--selected {
    font-weight: var(--weight-semibold);
  }
  :global([data-sidebar-active="weight"]) .TreeRow--selected::after {
    content: "";
    position: absolute;
    inset-block: 25%;
    inset-inline-start: 0;
    width: 2px;
    background: var(--foreground);
    border-radius: 1px;
  }

  :global([data-sidebar-active="invert"]) .TreeRow--selected {
    background-color: var(--interactive);
    color: var(--background);
  }
</style>
