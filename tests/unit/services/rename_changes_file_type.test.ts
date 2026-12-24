/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock("$lib/features/canvas/ui/excalidraw_host.svelte", async () => ({
  default: (await import("../helpers/ui_stubs/excalidraw_host.svelte")).default,
}));
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_moving_vault,
  type MovingVault,
} from "../helpers/moving_vault_harness";

const SCENE = '{"elements":[]}';
const BOARD = '{"nodes":[],"edges":[]}';

let ws: MovingVault;

beforeEach(async () => {
  ws = await open_moving_vault({
    "docs/plain": SCENE,
    "docs/board": BOARD,
    "docs/art.excalidraw": SCENE,
    "docs/plan.canvas": BOARD,
    "docs/n.md": "note",
  });
  ws.stop_autosave();
});

afterEach(() => {
  ws.close();
});

const save = async () => {
  await ws.run(ACTION_IDS.note_request_save);
  await ws.settle();
};

const tab_type = (path: string) => {
  const tab = ws.stores.tab.tabs.find((entry) => entry.id === path);
  return tab?.kind === "document" ? tab.file_type : undefined;
};

function restore_tab(path: string, file_type: string) {
  ws.stores.tab.restore_tabs(
    [
      {
        kind: "document",
        id: path,
        file_path: path,
        file_type,
        title: path,
        is_pinned: false,
        is_dirty: false,
        pane: "primary",
      },
    ],
    path,
  );
}

async function wait_for_canvas(path: string, file_type: string) {
  await vi.waitFor(() => {
    expect(ws.stores.canvas.get_state(path)).toMatchObject({
      file_type,
      status: "ready",
    });
  });
}

describe("a drawing with no extension whose tab came back at the start", () => {
  it("opens as a drawing and saves its strokes", async () => {
    restore_tab("docs/plain", "excalidraw");
    await wait_for_canvas("docs/plain", "excalidraw");
    ws.draw("docs/plain", "stroke");
    await save();
    expect(ws.disk.get("docs/plain")).toContain("stroke");
  });

  it("saves its strokes after a rename to .excalidraw", async () => {
    restore_tab("docs/plain", "excalidraw");
    await ws.settle();
    await ws.rename_file("docs/plain", "m5.excalidraw");
    await wait_for_canvas("docs/m5.excalidraw", "excalidraw");
    ws.draw("docs/m5.excalidraw", "stroke");
    await save();
    expect(ws.disk.get("docs/m5.excalidraw")).toContain("stroke");
    expect(ws.stores.canvas.get_state("docs/m5.excalidraw")?.is_dirty).toBe(
      false,
    );
  });
});

describe("a rename that changes the type of an open file", () => {
  it("writes the unsaved text, then opens it as a drawing", async () => {
    await ws.open_document("docs/plain", "text");
    ws.stores.document.set_edited_content(
      "docs/plain",
      '{"elements":[{"id":"typed"}]}',
    );

    await ws.rename_file("docs/plain", "new.excalidraw");

    const path = "docs/new.excalidraw";
    await wait_for_canvas(path, "excalidraw");
    expect(tab_type(path)).toBe("excalidraw");
    expect(ws.disk.get(path)).toContain("typed");
    expect(ws.stores.canvas.get_state(path)?.excalidraw_scene).toEqual({
      elements: [{ id: "typed" }],
    });
    expect(ws.stores.document.get_content_state(path)).toBeUndefined();

    ws.draw(path, "stroke");
    await save();
    expect(ws.disk.get(path)).toContain("stroke");
  });

  it("opens text as a board that keeps its cards", async () => {
    await ws.open_document("docs/board", "text");
    await ws.rename_file("docs/board", "new.canvas");
    await wait_for_canvas("docs/new.canvas", "canvas");
    ws.add_card("docs/new.canvas");
    await save();
    expect(ws.cards_on_disk("docs/new.canvas")).toHaveLength(1);
  });

  it.each([
    { from: "docs/art.excalidraw", type: "excalidraw" },
    { from: "docs/plan.canvas", type: "canvas" },
  ] as const)(
    "writes the unsaved changes of $from, then opens it as text",
    async ({ from, type }) => {
      const change = () => {
        if (type === "canvas") ws.add_card(from);
        else ws.draw(from, "card");
      };
      await (type === "canvas" ? ws.open_board(from) : ws.open_drawing(from));
      change();

      await ws.rename_file(from, "plain2");
      await ws.settle();

      const path = "docs/plain2";
      expect(tab_type(path)).toBe("text");
      expect(ws.disk.get(path)).toContain("card");
      expect(ws.stores.canvas.get_state(path)).toBeUndefined();
      expect(ws.stores.document.get_current_content(path)).toBe(
        ws.disk.get(path),
      );

      ws.stores.document.set_edited_content(path, "typed");
      await save();
      expect(ws.disk.get(path)).toBe("typed");
    },
  );

  it("writes a stroke from the time of the rename to the new path", async () => {
    const from = "docs/art.excalidraw";
    await ws.open_drawing(from);
    ws.after_file_move(() => {
      ws.draw(from, "late");
    });
    await ws.rename_file(from, "plain2");
    expect(ws.disk.get("docs/plain2")).toContain("late");
    expect(ws.disk.has(from)).toBe(false);
  });

  it("writes text from the time of the rename to the new path", async () => {
    await ws.open_document("docs/plain", "text");
    ws.after_file_move(() => {
      ws.stores.document.set_edited_content(
        "docs/plain",
        '{"elements":[{"id":"late"}]}',
      );
    });
    await ws.rename_file("docs/plain", "new.excalidraw");
    await wait_for_canvas("docs/new.excalidraw", "excalidraw");
    expect(ws.disk.get("docs/new.excalidraw")).toContain("late");
  });

  it("does not rename a text file that cannot be written", async () => {
    await ws.open_document("docs/plain", "text");
    ws.stores.document.set_edited_content("docs/plain", "typed");
    ws.ports.document.write_file = () => Promise.reject(new Error("disk full"));

    await ws.rename_file("docs/plain", "new.excalidraw");

    expect(ws.disk.has("docs/plain")).toBe(true);
    expect(ws.stores.ui.file_dialog.error).toContain("disk full");
    expect(ws.stores.document.get_current_content("docs/plain")).toBe("typed");
  });

  it("keeps the strokes in the tab when the late write fails", async () => {
    const from = "docs/art.excalidraw";
    await ws.open_drawing(from);
    ws.after_file_move(() => {
      ws.draw(from, "late");
      ws.ports.canvas.write_file = () => Promise.reject(new Error("disk full"));
    });
    await ws.rename_file(from, "plain2");
    expect(tab_type("docs/plain2")).toBe("excalidraw");
    expect(ws.stores.canvas.get_state("docs/plain2")).toMatchObject({
      is_dirty: true,
      excalidraw_scene: { elements: [{ id: "late" }] },
    });
  });

  it("opens a board as a drawing", async () => {
    await ws.open_board("docs/plan.canvas");
    await ws.rename_file("docs/plan.canvas", "plan.excalidraw");
    await wait_for_canvas("docs/plan.excalidraw", "excalidraw");
  });

  it("does not bring a background tab to the front", async () => {
    await ws.open_document("docs/plain", "text");
    await ws.open_board("docs/plan.canvas");
    await ws.rename_file("docs/plain", "new.excalidraw");
    await ws.settle();
    expect(ws.stores.tab.active_tab_id).toBe("docs/plan.canvas");
    expect(tab_type("docs/new.excalidraw")).toBe("excalidraw");

    ws.stores.tab.activate_tab("docs/new.excalidraw");
    await wait_for_canvas("docs/new.excalidraw", "excalidraw");
  });
});
