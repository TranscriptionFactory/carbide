import { tick } from "svelte";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_context } from "$lib/app/di/create_app_context";
import type { ExcalidrawScene } from "$lib/features/canvas";
import type { DocumentFileType } from "$lib/features/document";
import type { VaultFsEvent } from "$lib/features/watcher";
import type { MoveItem } from "$lib/shared/types/filetree";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { PathMove } from "$lib/shared/utils/path";
import { create_test_ports } from "../../adapters/test_ports";
import ActiveDrawingTab from "./active_drawing_tab.svelte";
import { note_meta } from "./open_note_rename_harness";
import { render_with_app_context } from "./render_with_app_context";
import { create_test_vault } from "./test_fixtures";

const AUTOSAVE_DELAY_MS = 20;

const parent_folders = (paths: string[]) => [
  ...new Set(
    paths.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  ),
];

function create_disk(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const read = (path: string) => {
    const text = disk.get(path);
    return text === undefined
      ? Promise.reject(new Error(`${path}: no such file`))
      : Promise.resolve(text);
  };
  const move = (from: string, to: string) => {
    for (const [path, text] of [...disk]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      disk.delete(path);
      disk.set(`${to}${path.slice(from.length)}`, text);
    }
  };
  return { disk, read, move };
}

function create_gate() {
  let open = () => {};
  let fail = (_error: Error) => {};
  let waits = false;
  const opened = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  opened.catch(() => undefined);
  return {
    open: () => {
      open();
    },
    fail: (error: Error) => {
      fail(error);
    },
    is_waiting: () => waits,
    pass: () => {
      waits = true;
      return opened;
    },
  };
}

// The real app context and reactors on a disk in memory. The link repair stops
// until the test lets it go on.
export async function open_moving_vault(files: Record<string, string>) {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  mockWindows("main");
  mockIPC(() => null, { shouldMockEvents: true });

  const { disk, read, move: move_on_disk } = create_disk(files);
  const ports = create_test_ports();
  const link_repair = create_gate();
  let on_file_move: () => unknown = () => undefined;
  let on_files_moved: () => unknown = () => undefined;
  let emit: (event: VaultFsEvent) => void = () => undefined;

  ports.watcher.subscribe_fs_events = (callback) => {
    emit = callback;
    return () => undefined;
  };
  ports.document.read_file = (_vault, path) => read(path);
  ports.document.write_file = (_vault, path, text) => {
    disk.set(path, text);
    return Promise.resolve();
  };
  ports.canvas.read_file = (_vault, path) => read(path);
  ports.canvas.write_file = async (_vault, path, text, _create, expected) => {
    if (expected !== undefined && (await read(path)) !== expected) {
      throw new Error("Board changed on disk");
    }
    disk.set(path, text);
  };
  ports.canvas.rewrite_refs_for_moves = (vault_id, moves) => {
    for (const [path, text] of [...disk]) {
      if (!path.endsWith(".canvas")) continue;
      const next = moves.reduce(
        (board, { from, to }: PathMove) =>
          board.replaceAll(`"${from}/`, `"${to}/`),
        text,
      );
      if (next === text) continue;
      disk.set(path, next);
      emit({ type: "asset_changed", vault_id, asset_path: path } as never);
    }
    return Promise.resolve(0);
  };
  ports.index.list_note_paths_by_prefix = (_vault, prefix) =>
    Promise.resolve(
      [...disk.keys()].filter(
        (path) => path.startsWith(prefix) && path.endsWith(".md"),
      ),
    );
  ports.search.rewrite_note_links = async (_vault, markdown) => {
    await link_repair.pass();
    return { markdown, changed: false };
  };
  ports.notes.read_note = async (_vault, path) => ({
    meta: note_meta(as_note_path(path)),
    markdown: as_markdown_text(await read(path)),
  });
  ports.notes.rename_folder = async (_vault, from, to) => {
    await on_file_move();
    move_on_disk(from, to);
    await on_files_moved();
  };
  ports.notes.move_items = async (_vault, items, target_folder) => {
    await on_file_move();
    const results = items.map(({ path }) => {
      const new_path = `${target_folder}/${path.split("/").at(-1) ?? path}`;
      move_on_disk(path, new_path);
      return {
        path,
        new_path,
        success: true,
        error: null,
        target_exists: false,
        replaced_trash_id: null,
      };
    });
    await on_files_moved();
    return results;
  };

  ports.notes.rename_note = async (_vault, from, to) => {
    await on_file_move();
    move_on_disk(from, to);
    await on_files_moved();
  };

  const app = create_app_context({
    ports,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  const { stores, services, action_registry } = app;
  const vault = create_test_vault();
  stores.vault.set_vault(vault);
  const paths = [...disk.keys()];
  stores.notes.set_notes(
    paths
      .filter((path) => path.endsWith(".md"))
      .map((path) => note_meta(as_note_path(path))),
  );
  stores.notes.set_folder_paths(parent_folders(paths));
  stores.ui.set_editor_settings({
    ...stores.ui.editor_settings,
    autosave_enabled: true,
    autosave_delay_ms: AUTOSAVE_DELAY_MS,
  });

  await tick();
  // Shows each active drawing, and so opens its file as the app does.
  const view = render_with_app_context(ActiveDrawingTab, { app_context: app });

  async function settle() {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
  }

  function open_tab(path: string, file_type: DocumentFileType) {
    const title = path.split("/").at(-1) ?? path;
    stores.tab.open_document_tab(path, title, file_type);
  }

  const canvas_state = (path: string) => stores.canvas.get_state(path);

  return {
    app,
    ports,
    stores,
    disk,
    settle,
    run: (id: string, ...args: unknown[]) =>
      action_registry.execute(id, ...args),
    async open_document(path: string, file_type: DocumentFileType) {
      open_tab(path, file_type);
      await services.document.open_document(path, path, file_type);
      await settle();
    },
    async open_board(path: string) {
      open_tab(path, "canvas");
      await vi.waitFor(() => {
        if (canvas_state(path)?.status !== "ready") throw new Error("no board");
      });
    },
    async open_drawing(path: string) {
      open_tab(path, "excalidraw");
      await vi.waitFor(() => {
        if (canvas_state(path)?.status !== "ready") throw new Error("no scene");
      });
    },
    draw(path: string, stroke: string) {
      const scene: ExcalidrawScene = { elements: [{ id: stroke }] };
      stores.canvas.set_excalidraw_scene(path, scene);
      stores.canvas.set_dirty(path, true);
    },
    add_card(path: string) {
      stores.canvas.add_node(path, {
        id: crypto.randomUUID(),
        type: "text",
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        text: "card",
      });
    },
    cards: (path: string) => canvas_state(path)?.canvas_data?.nodes ?? [],
    cards_on_disk: (path: string) =>
      (JSON.parse(disk.get(path) ?? '{"nodes":[]}') as { nodes: unknown[] })
        .nodes,
    during_file_move(run: () => unknown) {
      on_file_move = run;
    },
    // The files are moved, and the app does not know it yet.
    after_file_move(run: () => unknown) {
      on_files_moved = run;
    },
    move: (items: MoveItem[], target_folder: string) =>
      action_registry.execute(ACTION_IDS.filetree_move_items, {
        items,
        target_folder,
      }),
    async rename_folder(path: string, name: string) {
      await action_registry.execute(
        ACTION_IDS.file_start_inline_rename,
        "folder",
        path,
        path,
      );
      await action_registry.execute(ACTION_IDS.file_update_inline_rename, name);
      await action_registry.execute(ACTION_IDS.folder_commit_inline_rename);
    },
    async rename_file(path: string, name: string) {
      await action_registry.execute(ACTION_IDS.file_request_rename, path);
      await action_registry.execute(ACTION_IDS.file_update_name, name);
      await action_registry.execute(ACTION_IDS.file_confirm);
    },
    async agent_move(path: string, new_path: string) {
      const event = { vault_id: vault.id, path, is_folder: true };
      emit({ type: "move_started", ...event } as never);
      await on_file_move();
      move_on_disk(path, new_path);
      emit({ type: "move_ended", ...event, new_path } as never);
      await link_repair.pass();
    },
    async link_repair_waits() {
      await vi.waitFor(() => {
        if (!link_repair.is_waiting()) throw new Error("no link repair");
      });
      await settle();
    },
    finish_link_repair: link_repair.open,
    fail_link_repair: () => {
      link_repair.fail(new Error("repair failed"));
    },
    stop_autosave() {
      stores.ui.set_editor_settings({
        ...stores.ui.editor_settings,
        autosave_enabled: false,
      });
    },
    async autosave_passes() {
      await settle();
      await new Promise((resolve) =>
        setTimeout(resolve, AUTOSAVE_DELAY_MS * 3),
      );
      await settle();
    },
    close() {
      view.cleanup();
      app.destroy();
    },
  };
}

export type MovingVault = Awaited<ReturnType<typeof open_moving_vault>>;
