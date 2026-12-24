/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { create_watcher_reactor } from "$lib/reactors/watcher.reactor.svelte";
import {
  mount as mount_component,
  unmount,
} from "../helpers/svelte_client_runtime";
import CanvasSurface from "$lib/features/canvas/ui/canvas_surface.svelte";
import { CanvasService, CanvasStore } from "$lib/features/canvas";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { DocumentService, DocumentStore } from "$lib/features/document";
import { WatcherService } from "$lib/features/watcher/application/watcher_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { create_mock_watcher_port } from "../helpers/mock_ports";
import { create_test_vault } from "../helpers/test_fixtures";
import { flush_effects } from "../helpers/tauri_event_mock";

const FILE_PATH = "data/sheet.csv";
const TAB_ID = "tab-1";

function asset_event(vault_id: string, asset_path: string) {
  return { type: "asset_changed", vault_id, asset_path } as const;
}

function mount() {
  const vault_store = new VaultStore();
  const vault = create_test_vault();
  vault_store.set_vault(vault);
  const document_store = new DocumentStore();
  const watcher_port = create_mock_watcher_port();
  const watcher_service = new WatcherService(watcher_port);
  const disk = { content: "a,b\n1,2\n" };
  const document_port = {
    open_buffer: vi.fn(),
    read_buffer_window: vi.fn(),
    close_buffer: vi.fn(),
    resolve_asset_url: vi.fn(),
    read_file: vi.fn(async () => disk.content),
    write_file: vi.fn(async (_: string, __: string, content: string) => {
      disk.content = content;
    }),
    delete_file: vi.fn(),
  };
  const document_service = new DocumentService(
    document_port,
    vault_store,
    document_store,
    () => 1,
    3,
    undefined,
    undefined,
    undefined,
    (path) => {
      watcher_service.suppress_next(path);
    },
  );

  const canvas_store = new CanvasStore();
  const board_path = "board.canvas";
  const canvas_service = new CanvasService(
    {
      ...document_port,
      watched_board_status: () =>
        Promise.resolve({
          vaultId: vault.id,
          path: board_path,
        }),
      watched_board_issue: vi.fn(),
      watched_board_revoke: vi.fn(),
      read_camera: () => Promise.resolve(null),
      write_camera: vi.fn(),
      rewrite_refs_for_rename: vi.fn(),
      read_svg_preview: vi.fn(),
      write_svg_preview: vi.fn(),
    },
    vault_store,
    canvas_store,
    new OpStore(),
  );

  const unmount = create_watcher_reactor(
    vault_store,
    new EditorStore(),
    new TabStore(),
    { mark_conflict: vi.fn(), invalidate_cache: vi.fn() } as never,
    {
      invalidate_asset_cache: vi.fn(),
      secondary_open_note: () => null,
    } as never,
    watcher_service,
    { execute: vi.fn() } as never,
    { invalidate_cache: vi.fn().mockResolvedValue(undefined) } as never,
    vi.fn().mockResolvedValue(undefined),
    document_service,
    { follow_move: vi.fn() },
    canvas_service,
  );

  return {
    vault_id: vault.id,
    document_store,
    document_service,
    document_port,
    canvas_service,
    canvas_store,
    board_path,
    watcher_port,
    disk,
    unmount,
  };
}

async function open_csv(t: ReturnType<typeof mount>, tab_id = TAB_ID) {
  await t.document_service.open_document(tab_id, FILE_PATH, "csv");
  t.document_port.read_file.mockClear();
}

describe("watcher_reactor document tabs", () => {
  let current: ReturnType<typeof mount> | null = null;

  afterEach(() => {
    current?.unmount();
    current = null;
  });

  it("refreshes the watched canvas from asset events and renders the same data on reopen", async () => {
    const t = (current = mount());
    await flush_effects();
    const { board_path, canvas_store, canvas_service } = t;
    t.disk.content = '{"nodes":[],"edges":[]}';
    await canvas_service.open_canvas(board_path, board_path);
    const camera = { x: 41, y: -10, zoom: 1.5 };
    canvas_store.set_camera(board_path, camera);
    const target = document.createElement("div");
    const surface = mount_component(CanvasSurface, {
      target,
      props: {
        camera,
        on_camera_change: (value: typeof camera) => {
          canvas_store.set_camera(board_path, value);
        },
        get canvas_data() {
          return (
            canvas_store.get_state(board_path)?.canvas_data ?? {
              nodes: [],
              edges: [],
            }
          );
        },
      },
    });
    const node = {
      id: "a",
      type: "text",
      text: "first",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
    };
    const board = {
      nodes: [node, { ...node, id: "b", text: "second", x: 250 }],
      edges: [{ id: "e1", fromNode: "a", toNode: "b" }],
    };
    for (const text of ["first", "updated"]) {
      node.text = text;
      t.disk.content = JSON.stringify(board);
      t.watcher_port._emit(asset_event(t.vault_id, board_path));
      await flush_effects();
      const state = canvas_store.get_state(board_path);
      expect(
        [...target.querySelectorAll(".CanvasNode--text")].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual([text, "second"]);
      expect(target.querySelectorAll(".CanvasEdges__path")).toHaveLength(1);
      expect(state?.canvas_data).toEqual(board);
      expect(state?.camera).toEqual(camera);
      expect(state?.is_dirty).toBe(false);
    }
    await unmount(surface);
    canvas_service.close_canvas(board_path);
    await canvas_service.open_canvas(board_path, board_path);
    expect(canvas_store.get_state(board_path)?.canvas_data).toEqual(
      JSON.parse(t.disk.content),
    );
    expect(t.document_port.write_file).not.toHaveBeenCalled();
  });

  it("reloads a clean document tab and bumps its revision", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);

    t.disk.content = "a,b\n9,9\n";
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    await flush_effects();

    const state = t.document_store.get_content_state(TAB_ID);
    expect(state?.content).toBe("a,b\n9,9\n");
    expect(state?.is_dirty).toBe(false);
    expect(state?.revision).toBe(1);
  });

  it("reloads a background tab as well", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t, "tab-bg");
    await open_csv(t, "tab-fg");

    t.disk.content = "x\n";
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH.toUpperCase()));
    await flush_effects();

    expect(t.document_store.get_content_state("tab-bg")?.content).toBe("x\n");
  });

  it("raises a conflict instead of reloading a dirty tab", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);
    t.document_store.set_edited_content(TAB_ID, "mine\n");

    t.disk.content = "theirs\n";
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    await flush_effects();

    const state = t.document_store.get_content_state(TAB_ID);
    expect(t.document_store.has_conflict(TAB_ID)).toBe(true);
    expect(state?.edited_content).toBe("mine\n");
    expect(state?.revision).toBe(0);
  });

  it("swallows the echo of its own save", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);
    t.document_store.set_edited_content(TAB_ID, "saved\n");

    await t.document_service.save(TAB_ID);
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    await flush_effects();

    expect(t.document_store.has_conflict(TAB_ID)).toBe(false);
    expect(t.document_port.read_file).not.toHaveBeenCalled();
    expect(t.document_store.get_content_state(TAB_ID)?.revision).toBe(0);
  });

  it("does not remount when a later echo carries identical content", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);
    t.document_store.set_edited_content(TAB_ID, "saved\n");

    await t.document_service.save(TAB_ID);
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    await flush_effects();

    expect(t.document_store.get_content_state(TAB_ID)?.revision).toBe(0);
    expect(t.document_store.has_conflict(TAB_ID)).toBe(false);
  });

  it("ignores an echo of persisted content on a dirty tab, however many arrive", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);
    t.document_store.set_edited_content(TAB_ID, "saved\n");
    await t.document_service.save(TAB_ID);
    t.document_store.set_edited_content(TAB_ID, "saved\nmore typing\n");

    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    t.watcher_port._emit(asset_event(t.vault_id, FILE_PATH));
    await flush_effects();

    expect(t.document_store.has_conflict(TAB_ID)).toBe(false);
    expect(t.document_store.get_current_content(TAB_ID)).toBe(
      "saved\nmore typing\n",
    );
  });

  it("ignores changes to unrelated paths", async () => {
    const t = (current = mount());
    await flush_effects();
    await open_csv(t);

    t.watcher_port._emit(asset_event(t.vault_id, "data/other.csv"));
    await flush_effects();

    expect(t.document_port.read_file).not.toHaveBeenCalled();
  });
});
