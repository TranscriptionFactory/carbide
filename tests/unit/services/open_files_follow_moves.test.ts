import { describe, expect, it, vi } from "vitest";
import { CanvasService } from "$lib/features/canvas/application/canvas_service";
import { CanvasStore } from "$lib/features/canvas/state/canvas_store.svelte";
import type { CanvasPort } from "$lib/features/canvas/ports";
import { DocumentService, DocumentStore } from "$lib/features/document";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

const NONE_STORED = () => false;
const EMPTY_BOARD = '{"nodes":[],"edges":[]}';

function open_vault() {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  return vault_store;
}

function setup_boards(read_file = vi.fn().mockResolvedValue(EMPTY_BOARD)) {
  const vault_store = open_vault();
  const store = new CanvasStore();
  const port = {
    read_file,
    write_file: vi.fn().mockResolvedValue(undefined),
    read_camera: vi.fn().mockResolvedValue(null),
    write_svg_preview: vi.fn().mockResolvedValue(undefined),
    watched_board_status: vi.fn().mockResolvedValue(null),
    rewrite_refs_for_moves: vi.fn().mockResolvedValue(0),
  };
  const service = new CanvasService(
    port as unknown as CanvasPort,
    vault_store,
    store,
    new OpStore(),
  );
  return { service, store, port, vault_store };
}

function setup_documents() {
  const vault_store = open_vault();
  const store = new DocumentStore();
  const port = {
    open_buffer: vi.fn().mockResolvedValue("buffer"),
    read_buffer_window: vi.fn().mockResolvedValue(""),
    close_buffer: vi.fn().mockResolvedValue(undefined),
    resolve_asset_url: (_vault: string, path: string) => `asset://${path}`,
    read_file: vi.fn().mockResolvedValue("a,b"),
    write_file: vi.fn().mockResolvedValue(undefined),
    delete_file: vi.fn(),
  };
  return {
    service: new DocumentService(port as never, vault_store, store),
    store,
    port,
  };
}

describe("document tabs of a moved folder", () => {
  function open_tabs(...paths: string[]) {
    const tabs = new TabStore();
    for (const path of paths) {
      tabs.open_document_tab(path, path.split("/").pop() ?? path, "pdf");
    }
    return tabs;
  }

  it("get the new path, and the other tabs stay", () => {
    const tabs = open_tabs("docs/a.pdf", "docs/deep/b.pdf", "docs-2/c.pdf");
    tabs.open_tab(as_note_path("docs/n.md"), "n");
    tabs.activate_tab("docs/a.pdf");

    tabs.update_tab_path_prefix("docs/", "archive/docs/");

    expect(tabs.tabs.map((tab) => tab.id)).toEqual([
      "archive/docs/a.pdf",
      "archive/docs/deep/b.pdf",
      "docs-2/c.pdf",
      "archive/docs/n.md",
    ]);
    expect(tabs.active_tab).toMatchObject({
      kind: "document",
      file_path: "archive/docs/a.pdf",
      title: "a.pdf",
      file_type: "pdf",
    });
    expect(tabs.mru_order).not.toContain("docs/a.pdf");
  });

  it("keep the pin and the unsaved mark", () => {
    const tabs = open_tabs("docs/a.pdf");
    tabs.pin_tab("docs/a.pdf");
    tabs.set_dirty("docs/a.pdf", true);

    tabs.update_tab_path_prefix("Docs/", "archive/docs/");

    expect(tabs.tabs[0]).toMatchObject({
      id: "archive/docs/a.pdf",
      is_pinned: true,
      is_dirty: true,
    });
  });
});

describe("open documents after a move", () => {
  it("keep their viewer and their unsaved text at the new path", async () => {
    const { service, store, port } = setup_documents();
    await service.open_document("docs/a.csv", "docs/a.csv", "csv");
    await service.open_document("docs-2/b.csv", "docs-2/b.csv", "csv");
    store.set_edited_content("docs/a.csv", "unsaved");

    service.follow_moves([{ from: "docs", to: "archive/docs" }], NONE_STORED);

    expect(store.get_viewer_state("docs/a.csv")).toBeUndefined();
    expect(store.get_viewer_state("docs-2/b.csv")).toBeDefined();
    expect(store.get_current_content("archive/docs/a.csv")).toBe("unsaved");
    await service.save("archive/docs/a.csv");
    expect(port.write_file).toHaveBeenCalledExactlyOnceWith(
      "vault-1",
      "archive/docs/a.csv",
      "unsaved",
    );
  });

  it("follow a move of the file itself", async () => {
    const { service, store } = setup_documents();
    await service.open_document("a.csv", "a.csv", "csv");

    service.follow_moves([{ from: "a.csv", to: "dest/a.csv" }], NONE_STORED);

    expect(store.get_viewer_state("dest/a.csv")?.file_path).toBe("dest/a.csv");
  });
});

describe("open boards after a move", () => {
  const MOVES = [{ from: "docs", to: "archive/docs" }];

  it("save their unsaved cards to the new path", async () => {
    const { service, store, port } = setup_boards();
    await service.open_canvas("docs/plan.canvas", "docs/plan.canvas");
    service.add_card("docs/plan.canvas", 0, 0);

    service.follow_moves(MOVES, NONE_STORED);

    expect(store.get_state("docs/plan.canvas")).toBeUndefined();
    expect(
      store.get_state("archive/docs/plan.canvas")?.canvas_data?.nodes,
    ).toHaveLength(1);
    await service.save_canvas("archive/docs/plan.canvas");
    expect(port.write_file.mock.calls.map((call) => call[1] as string)).toEqual(
      ["archive/docs/plan.canvas"],
    );
  });

  it("keep the scene of an open drawing", async () => {
    const { service, store, port } = setup_boards(
      vi.fn().mockResolvedValue('{"elements":[]}'),
    );
    await service.open_canvas(
      "docs/a.excalidraw",
      "docs/a.excalidraw",
      "excalidraw",
    );
    const scene = { elements: [{ id: "typed" }] };
    store.register_scene_provider("docs/a.excalidraw", () =>
      Promise.resolve(scene),
    );

    service.follow_moves(MOVES, NONE_STORED);
    await service.save_canvas("archive/docs/a.excalidraw");

    expect(port.write_file).toHaveBeenCalledExactlyOnceWith(
      "vault-1",
      "archive/docs/a.excalidraw",
      JSON.stringify(scene, null, 2),
    );
  });

  it("load again when the move came during the read", async () => {
    const reads: ((text: string) => void)[] = [];
    const { service, store } = setup_boards(
      vi.fn(
        () =>
          new Promise<string>((resolve) => {
            reads.push(resolve);
          }),
      ),
    );
    const opened = service.open_canvas("docs/plan.canvas", "docs/plan.canvas");
    service.follow_moves(MOVES, NONE_STORED);
    for (const resolve of reads) resolve(EMPTY_BOARD);
    await opened;

    await vi.waitFor(() => {
      expect(store.get_state("archive/docs/plan.canvas")?.status).toBe("ready");
    });
    expect(store.states.size).toBe(1);
  });

  it("can save after a move during a save", async () => {
    const { service, store, port } = setup_boards();
    await service.open_canvas("docs/plan.canvas", "docs/plan.canvas");
    service.add_card("docs/plan.canvas", 0, 0);
    store.patch_board("docs/plan.canvas", { saving: true });

    service.follow_moves(MOVES, NONE_STORED);

    expect(store.get_state("archive/docs/plan.canvas")?.board?.saving).toBe(
      false,
    );
    expect(port.write_file).not.toHaveBeenCalled();
  });

  it("leave the boards of another vault", async () => {
    const { service, store, vault_store } = setup_boards();
    await service.open_canvas("docs/plan.canvas", "docs/plan.canvas");
    vault_store.set_vault({ ...create_test_vault(), id: "other" as never });

    service.follow_moves(MOVES, NONE_STORED);

    expect(store.get_state("docs/plan.canvas")).toBeDefined();
  });

  it("send all moves in one call to the board repair", async () => {
    const { service, port } = setup_boards();
    const moves = [...MOVES, { from: "a.png", to: "dest/a.png" }];

    await service.repair_refs(moves);

    expect(port.rewrite_refs_for_moves.mock.calls).toEqual([
      ["vault-1", moves],
    ]);
  });
});
