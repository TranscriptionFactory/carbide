import { tick } from "svelte";
import { vi } from "vitest";
import VirtualFileTree from "$lib/features/folder/ui/virtual_file_tree.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { FlatTreeNode } from "$lib/shared/types/filetree";
import { note_meta } from "./open_note_rename_harness";
import { create_replaceable_props } from "./reactive_props.svelte";
import { render_with_app_context } from "./render_with_app_context";
import { flushSync } from "./svelte_client_runtime";

export function item_at<T>(items: ArrayLike<T> | undefined, index: number): T {
  const item = items?.[index];
  if (item === undefined) throw new Error(`no item at ${String(index)}`);
  return item;
}

export function make_tree_node(
  path: string,
  options: Partial<
    Pick<FlatTreeNode, "is_folder" | "is_expanded" | "is_load_more">
  > = {},
): FlatTreeNode {
  const segments = path.split("/");
  const name = segments.at(-1) ?? path;
  const is_note = name.endsWith(".md");
  const is_file = !is_note && !options.is_folder && !options.is_load_more;
  return {
    id: path,
    path,
    name,
    depth: segments.length - 1,
    is_folder: false,
    is_expanded: false,
    is_loading: false,
    has_error: false,
    error_message: null,
    note: is_note ? note_meta(path) : null,
    folder_note: null,
    file_meta: is_file
      ? { path, name, extension: "pdf", size_bytes: 1, mtime_ms: 1 }
      : null,
    parent_path: segments.slice(0, -1).join("/") || null,
    is_load_more: false,
    ...options,
  };
}

export function make_note_nodes(count: number): FlatTreeNode[] {
  return Array.from({ length: count }, (_, index) =>
    make_tree_node(`n-${String(index).padStart(3, "0")}.md`),
  );
}

const ROW_HEIGHT = 30;
const TREE_SELECTOR = "[role='tree']";

// jsdom has no layout: the virtualizer needs a viewport size, a content height
// and an element that scrolls.
export function mock_tree_viewport(height: number): () => void {
  const proto = HTMLElement.prototype;
  const content_height = (element: HTMLElement) => {
    const content = element.firstElementChild;
    return content instanceof HTMLElement
      ? Number.parseFloat(content.style.height) || 0
      : 0;
  };
  const sized = (read: (element: HTMLElement) => number) => ({
    configurable: true,
    get(this: HTMLElement) {
      return this.matches(TREE_SELECTOR) ? read(this) : 0;
    },
  });
  const mocked = {
    offsetHeight: sized(() => height),
    offsetWidth: sized(() => 240),
    clientHeight: sized(() => height),
    scrollHeight: sized(content_height),
    scrollTo: {
      configurable: true,
      value(this: HTMLElement, options: ScrollToOptions) {
        const max = Math.max(0, content_height(this) - height);
        this.scrollTop = Math.min(max, Math.max(0, options.top ?? 0));
        this.dispatchEvent(new Event("scroll"));
      },
    },
  };
  const originals = Object.keys(mocked).map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  Object.defineProperties(proto, mocked);
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else Reflect.deleteProperty(proto, name);
    }
  };
}

type SelectPayload = { path: string; shift_key: boolean };

function create_callbacks() {
  return {
    on_select_item: vi.fn<(payload: SelectPayload) => void>(),
    on_toggle_folder: vi.fn<(path: string) => void>(),
    on_select_note: vi.fn<(path: string) => void>(),
    on_select_folder: vi.fn<(path: string) => void>(),
    on_request_delete: vi.fn<(note: { path: string }) => void>(),
    on_request_rename: vi.fn(),
    on_request_delete_folder: vi.fn<(path: string) => void>(),
    on_request_rename_folder: vi.fn(),
    on_request_create_note: vi.fn<(folder_path: string) => void>(),
    on_retry_load: vi.fn(),
    on_load_more: vi.fn(),
    on_retry_load_more: vi.fn(),
    on_move_items: vi.fn(),
  };
}

export function render_tree(
  options: { nodes: FlatTreeNode[] } & Record<string, unknown>,
) {
  const execute = vi.fn().mockResolvedValue(undefined);
  const ui = new UIStore();
  const callbacks = create_callbacks();
  const tree_props = create_replaceable_props<Record<string, unknown>>({
    selected_path: "",
    revealed_note_path: "",
    open_note_path: "",
    ...callbacks,
    ...options,
  });
  const view = render_with_app_context(VirtualFileTree as never, {
    app_context: {
      action_registry: { execute } as never,
      stores: { ui, git: { enabled: false, changed_files: [] } } as never,
    },
    props: tree_props.props as never,
  });
  flushSync();

  const viewport = () => {
    const element = view.target.querySelector<HTMLElement>(TREE_SELECTOR);
    if (!element) throw new Error("the tree is not rendered");
    return element;
  };
  const rows = () => [
    ...view.target.querySelectorAll<HTMLElement>("[role='treeitem']"),
  ];
  const label_of = (row: Element | null) =>
    row?.querySelector(".TreeRow__label")?.textContent ?? null;
  const all_nodes = () => tree_props.props.nodes as FlatTreeNode[];
  const path_of = (row: Element | null) => {
    const label = label_of(row);
    return all_nodes().find((node) => node.name === label)?.path ?? null;
  };
  const row = (path: string) =>
    rows().find((element) => path_of(element) === path) ?? null;
  const settle = async () => {
    flushSync();
    await tick();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    flushSync();
  };
  const press_on = async (
    element: Element,
    key: string,
    init: KeyboardEventInit = {},
  ) => {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    element.dispatchEvent(event);
    await settle();
    return event;
  };

  return {
    ...view,
    execute,
    ui,
    props: callbacks,
    viewport,
    row,
    settle,
    press_on,
    tab_stops: () =>
      rows()
        .filter((element) => element.tabIndex === 0)
        .map(path_of),
    focused: () => path_of(document.activeElement),
    filter: () =>
      view.target.querySelector<HTMLInputElement>(".FileTreeFilter__input"),
    is_in_view: (path: string) => {
      const index = all_nodes().findIndex((node) => node.path === path);
      const top = index * ROW_HEIGHT;
      const { scrollTop, clientHeight } = viewport();
      return (
        row(path) !== null &&
        top >= scrollTop &&
        top + ROW_HEIGHT <= scrollTop + clientHeight
      );
    },
    focus: async (path: string) => {
      const element = row(path);
      if (!element) throw new Error(`no row for ${path}`);
      element.focus();
      await settle();
    },
    press: (key: string, init: KeyboardEventInit = {}) =>
      press_on(document.activeElement ?? viewport(), key, init),
    scroll_to: async (top: number) => {
      viewport().scrollTo({ top });
      await settle();
    },
    update: async (patch: Record<string, unknown>) => {
      tree_props.replace(patch);
      await settle();
    },
  };
}
