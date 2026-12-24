import { createRawSnippet } from "svelte";
import { vi } from "vitest";
import { flushSync, mount, unmount } from "./svelte_client_runtime";
import { set_mock_app_context } from "./mock_app_context";
import {
  ClipboardService,
  type RichClipboardPayload,
} from "$lib/features/clipboard";
import type { EditorSession } from "$lib/features/editor/ports";
import { DEFAULT_HOTKEYS, type HotkeyBinding } from "$lib/features/hotkey";
import { OpStore } from "$lib/app";
import EditorContextMenu from "$lib/features/editor/ui/editor_context_menu.svelte";

export type EditorContextMenuState = {
  block_selection: Set<number>;
  block_pos: number | null;
  payload: RichClipboardPayload | null;
  supports_block_id: boolean;
  editor_mode: "visual" | "read_only";
  hotkeys: HotkeyBinding[];
};

type HarnessServices = {
  session?: Partial<EditorSession>;
  write_rich?: (payload: RichClipboardPayload) => Promise<void>;
  read_rich?: () => Promise<RichClipboardPayload>;
};

export function render_editor_context_menu(
  initial: Partial<EditorContextMenuState> = {},
  services: HarnessServices = {},
) {
  const state: EditorContextMenuState = {
    block_selection: new Set<number>(),
    block_pos: null,
    payload: null,
    supports_block_id: true,
    editor_mode: "visual",
    hotkeys: DEFAULT_HOTKEYS,
    ...initial,
  };

  const editor = {
    get_block_selection: vi.fn(() => state.block_selection),
    block_pos_at_coords: vi.fn(() => state.block_pos),
    copy_blocks_payload: vi.fn(() => state.payload),
    delete_block_at: vi.fn(),
    duplicate_block_at: vi.fn(),
    insert_block_at: vi.fn(),
    block_supports_id_at: vi.fn(() => state.supports_block_id),
    batch_delete: vi.fn(),
    batch_duplicate: vi.fn(),
    batch_turn_into: vi.fn(),
    turn_into_at: vi.fn(),
    clear_block_selection: vi.fn(),
    selection_at_coords: vi.fn(() => false),
    copy_selection_payload: vi.fn(() => null),
    delete_selection: vi.fn(),
    paste_payload: vi.fn(),
    edit_link: vi.fn(() => false),
    ...services.session,
  };
  const op = new OpStore();
  const clipboard_service = new ClipboardService(
    {
      write_text: async () => {},
      write_rich: services.write_rich ?? (async () => {}),
      read_rich:
        services.read_rich ?? (() => Promise.resolve({ html: "", text: "" })),
    },
    {} as never,
    op,
    () => 0,
  );
  const clipboard = {
    copy_rich: vi.fn((payload: RichClipboardPayload) =>
      clipboard_service.copy_rich(payload),
    ),
    read_rich: () => clipboard_service.read_rich(),
  };
  const execute = vi.fn(async () => {});

  set_mock_app_context({
    stores: {
      op,
      ui: {
        editor_settings: { markdown_lsp_provider: "none" },
        hotkeys_config: { bindings: state.hotkeys },
      },
      editor: { editor_mode: state.editor_mode },
      markdown_lsp: { status: "idle", transform_actions: [] },
    },
    action_registry: { execute },
    services: { editor, clipboard },
  } as never);

  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(EditorContextMenu, {
    target,
    props: {
      children: createRawSnippet(() => ({ render: () => "<span></span>" })),
    },
  });
  flushSync();

  function right_click(
    coords: { x: number; y: number } = { x: 120, y: 240 },
    shiftKey = false,
  ) {
    const trigger = target.querySelector<HTMLElement>(
      '[data-testid="context-menu-trigger"]',
    );
    if (!trigger) throw new Error("context menu trigger was not rendered");
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        shiftKey,
        clientX: coords.x,
        clientY: coords.y,
      }),
    );
    flushSync();
  }

  function find_item(label: string): HTMLButtonElement | undefined {
    return Array.from(
      target.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.trim().startsWith(label));
  }

  function click_item(label: string) {
    const item = find_item(label);
    if (!item) throw new Error(`context menu item not found: ${label}`);
    item.click();
    flushSync();
  }

  return {
    state,
    editor,
    clipboard,
    execute,
    right_click,
    click_item,
    has_item: (label: string) => find_item(label) !== undefined,
    cleanup: () => {
      void unmount(app);
    },
  };
}
