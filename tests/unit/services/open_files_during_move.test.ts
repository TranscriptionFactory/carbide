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
import { as_note_path } from "$lib/shared/types/ids";
import {
  open_moving_vault,
  type MovingVault,
} from "../helpers/moving_vault_harness";

let ws: MovingVault;

beforeEach(async () => {
  ws = await open_moving_vault({
    "docs/n.md": "note",
    "docs/a.csv": "a,b",
    "docs/a.pdf": "",
    "docs/plan.canvas": '{"nodes":[],"edges":[]}',
    "docs/art.excalidraw": '{"elements":[]}',
    "archive/x.md": "x",
  });
});

afterEach(() => {
  ws.close();
});

const FLOWS = [
  {
    name: "a move of the folder",
    start: () => ws.move([{ path: "docs", is_folder: true }], "archive"),
    folder: "archive/docs",
  },
  {
    name: "a rename of the folder",
    start: () => ws.rename_folder("docs", "papers"),
    folder: "papers",
  },
  {
    name: "a move by an agent tool",
    start: () => ws.agent_move("docs", "archive/docs"),
    folder: "archive/docs",
  },
];

describe.each(FLOWS)("$name", ({ start, folder }) => {
  it("keeps the viewer of an open PDF during and after the link repair", async () => {
    await ws.open_document("docs/a.pdf", "pdf");
    ws.stores.document.update_pdf_page("docs/a.pdf", 7);

    const moved = start();
    await ws.link_repair_waits();

    const viewer = () => ws.stores.document.get_viewer_state(`${folder}/a.pdf`);
    expect(ws.stores.tab.active_tab_id).toBe(`${folder}/a.pdf`);
    expect(viewer()?.pdf_page).toBe(7);
    ws.finish_link_repair();
    await moved;
    await ws.settle();
    expect(viewer()?.pdf_page).toBe(7);
    expect(ws.stores.document.viewer_states.size).toBe(1);
  });

  it("keeps the text that the user typed into a CSV during the move", async () => {
    await ws.open_document("docs/a.csv", "csv");
    ws.during_file_move(() => {
      ws.stores.document.set_edited_content("docs/a.csv", "typed");
    });

    const moved = start();
    await ws.link_repair_waits();
    ws.finish_link_repair();
    await moved;
    await ws.settle();

    const path = `${folder}/a.csv`;
    expect(ws.stores.document.get_current_content(path)).toBe("typed");
    await ws.app.services.document.save(path);
    expect(ws.disk.get(path)).toBe("typed");
    expect(ws.disk.has("docs/a.csv")).toBe(false);
  });

  it("keeps the cards of an open board from before and during the link repair", async () => {
    const path = `${folder}/plan.canvas`;
    await ws.open_board("docs/plan.canvas");
    ws.during_file_move(() => {
      ws.add_card("docs/plan.canvas");
    });

    const moved = start();
    await ws.link_repair_waits();
    expect(ws.cards(path)).toHaveLength(1);
    ws.add_card(path);
    ws.finish_link_repair();
    await moved;
    await ws.settle();

    expect(ws.cards(path)).toHaveLength(2);
    await ws.autosave_passes();
    expect(ws.cards_on_disk(path)).toHaveLength(2);
    expect(ws.stores.canvas.get_state(path)?.board?.save_error).toBeNull();
    expect(ws.stores.canvas.states.size).toBe(1);
    expect(ws.disk.has("docs/plan.canvas")).toBe(false);
  });

  it("writes the strokes of an open drawing to the new path only", async () => {
    const path = `${folder}/art.excalidraw`;
    await ws.open_drawing("docs/art.excalidraw");
    ws.during_file_move(() => {
      ws.draw("docs/art.excalidraw", "during the move");
    });

    const moved = start();
    await ws.link_repair_waits();
    await ws.autosave_passes();
    ws.finish_link_repair();
    await moved;
    await ws.autosave_passes();

    expect(ws.disk.get(path)).toContain("during the move");
    expect(ws.disk.has("docs/art.excalidraw")).toBe(false);
  });
});

describe("unsaved drawings", () => {
  it.each(FLOWS.slice(0, 2))(
    "are written before $name",
    async ({ start, folder }) => {
      ws.stop_autosave();
      await ws.open_drawing("docs/art.excalidraw");
      ws.draw("docs/art.excalidraw", "stroke");

      const moved = start();
      await ws.link_repair_waits();

      expect(ws.disk.get(`${folder}/art.excalidraw`)).toContain("stroke");
      ws.finish_link_repair();
      await moved;
    },
  );

  it("stop the move when the write fails, and stay open", async () => {
    ws.stop_autosave();
    await ws.open_drawing("docs/art.excalidraw");
    ws.draw("docs/art.excalidraw", "stroke");
    ws.ports.canvas.write_file = () => Promise.reject(new Error("disk full"));

    await ws.move([{ path: "docs", is_folder: true }], "archive");

    expect(ws.disk.has("docs/art.excalidraw")).toBe(true);
    const state = ws.stores.canvas.get_state("docs/art.excalidraw");
    expect(state?.is_dirty).toBe(true);
    expect(JSON.stringify(state?.excalidraw_scene)).toContain("stroke");
  });

  it("of a closed tab do not stop the move when the write fails", async () => {
    ws.stop_autosave();
    await ws.open_drawing("docs/art.excalidraw");
    ws.draw("docs/art.excalidraw", "stroke");
    ws.stores.tab.close_tab("docs/art.excalidraw");
    ws.ports.canvas.write_file = () => Promise.reject(new Error("disk full"));
    ws.finish_link_repair();

    await ws.move([{ path: "docs", is_folder: true }], "archive");

    expect(ws.disk.has("archive/docs/art.excalidraw")).toBe(true);
  });

  it("are written before a delete, so Undo brings them back", async () => {
    ws.stop_autosave();
    await ws.open_drawing("docs/art.excalidraw");
    ws.draw("docs/art.excalidraw", "stroke");

    await ws.run(ACTION_IDS.filetree_delete_items, [
      { path: "docs", is_folder: true },
    ]);

    expect(ws.disk.get("docs/art.excalidraw")).toContain("stroke");
  });

  it("are not written again by a save that waited for the move", async () => {
    await ws.open_drawing("docs/art.excalidraw");
    ws.after_file_move(async () => {
      ws.draw("docs/art.excalidraw", "late");
      await ws.autosave_passes();
    });

    const moved = ws.move([{ path: "docs", is_folder: true }], "archive");
    await ws.link_repair_waits();
    ws.finish_link_repair();
    await moved;
    await ws.autosave_passes();

    expect(ws.disk.has("docs/art.excalidraw")).toBe(false);
    expect(ws.disk.get("archive/docs/art.excalidraw")).toContain("late");
  });
});

describe("a drawing whose scene arrives after the move", () => {
  const old_path = "docs/art.excalidraw";
  const scene_of = (stroke: string) => ({ elements: [{ id: stroke }] });

  async function save_with_a_slow_scene() {
    ws.stop_autosave();
    await ws.open_drawing(old_path);
    ws.draw(old_path, "stroke");
    let answer = (_stroke: string) => {};
    ws.stores.canvas.register_scene_provider(
      old_path,
      () =>
        new Promise((resolve) => {
          answer = (stroke) => {
            resolve(scene_of(stroke));
          };
        }),
    );
    const saved = ws.run(ACTION_IDS.canvas_save, old_path);
    return {
      saved,
      answer: (stroke: string) => {
        answer(stroke);
      },
    };
  }

  it("is written to the new path only", async () => {
    const { saved, answer } = await save_with_a_slow_scene();
    const path = "archive/docs/art.excalidraw";
    const moved = ws.agent_move("docs", "archive/docs");
    await ws.link_repair_waits();

    answer("late stroke");
    await saved;

    expect(ws.disk.has(old_path)).toBe(false);
    expect(ws.disk.get(path)).toContain("late stroke");
    expect(ws.stores.canvas.get_state(path)?.is_dirty).toBe(false);
    ws.finish_link_repair();
    await moved;
  });

  it("does not replace the strokes of the new frame", async () => {
    const { saved, answer } = await save_with_a_slow_scene();
    const path = "archive/docs/art.excalidraw";
    const moved = ws.agent_move("docs", "archive/docs");
    await ws.link_repair_waits();
    ws.draw(path, "newer");

    answer("older");
    await saved;

    expect(ws.disk.get(path)).toContain("newer");
    expect(JSON.stringify(ws.stores.canvas.get_state(path))).toContain("newer");
    ws.finish_link_repair();
    await moved;
  });

  it("is written when its tab closes first", async () => {
    const { saved, answer } = await save_with_a_slow_scene();
    await ws.run(ACTION_IDS.canvas_close, old_path);

    answer("last stroke");
    await saved;

    expect(ws.disk.get(old_path)).toContain("last stroke");
  });
});

describe("Rename File", () => {
  const old_path = "docs/art.excalidraw";
  const new_path = "docs/new.excalidraw";

  function hold_the_index() {
    let release = () => {};
    const waits = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    ws.ports.index.rename_note_path = waits;
    return {
      waits,
      release: () => {
        release();
      },
    };
  }

  it("writes the strokes of an open drawing before the rename", async () => {
    ws.stop_autosave();
    await ws.open_drawing(old_path);
    ws.draw(old_path, "stroke");

    await ws.rename_file(old_path, "new.excalidraw");

    expect(ws.disk.get(new_path)).toContain("stroke");
    expect(ws.disk.has(old_path)).toBe(false);
  });

  it("does not rename a drawing that cannot be written", async () => {
    ws.stop_autosave();
    await ws.open_drawing(old_path);
    ws.draw(old_path, "stroke");
    ws.ports.canvas.write_file = () => Promise.reject(new Error("disk full"));

    await ws.rename_file(old_path, "new.excalidraw");

    expect(ws.disk.has(old_path)).toBe(true);
    expect(ws.disk.has(new_path)).toBe(false);
    expect(ws.stores.ui.file_dialog.error).toContain("disk full");
    expect(ws.stores.canvas.get_state(old_path)?.is_dirty).toBe(true);
  });

  it.each(["during", "after"] as const)(
    "writes strokes from %s the rename to the new path while the index is busy",
    async (time) => {
      const index = hold_the_index();
      await ws.open_drawing(old_path);
      if (time === "during") {
        ws.after_file_move(async () => {
          ws.draw(old_path, "late");
          await ws.autosave_passes();
        });
      }
      const renamed = ws.rename_file(old_path, "new.excalidraw");
      await vi.waitFor(() => {
        expect(index.waits).toHaveBeenCalled();
      });

      expect(ws.stores.tab.active_tab_id).toBe(new_path);
      if (time === "after") ws.draw(new_path, "late");
      await ws.autosave_passes();

      expect(ws.disk.has(old_path)).toBe(false);
      expect(ws.disk.get(new_path)).toContain("late");
      index.release();
      await renamed;
    },
  );

  it("updates the links in boards after the index has the new path", async () => {
    const index = hold_the_index();
    const repair = vi.spyOn(ws.ports.canvas, "rewrite_refs_for_moves");
    const renamed = ws.rename_file("docs/a.csv", "b.csv");
    await vi.waitFor(() => {
      expect(index.waits).toHaveBeenCalled();
    });
    await ws.settle();
    expect(repair).not.toHaveBeenCalled();

    index.release();
    await renamed;
    await ws.settle();

    expect(repair).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { from: "docs/a.csv", to: "docs/b.csv" },
    ]);
  });

  it("reports success when only the index update fails", async () => {
    await ws.open_document("docs/a.csv", "csv");
    ws.ports.index.rename_note_path = () =>
      Promise.reject(new Error("index is broken"));

    await ws.rename_file("docs/a.csv", "b.csv");

    expect(ws.disk.has("docs/b.csv")).toBe(true);
    expect(ws.stores.tab.active_tab_id).toBe("docs/b.csv");
    expect(ws.stores.ui.file_dialog).toMatchObject({ mode: null, error: null });
  });

  it("does not change the open files of a vault that opened meanwhile", async () => {
    await ws.open_document("docs/a.csv", "csv");
    ws.after_file_move(() => {
      const { vault } = ws.stores.vault;
      if (vault) ws.stores.vault.set_vault({ ...vault, id: "other" as never });
    });

    await ws.rename_file("docs/a.csv", "b.csv");

    expect(ws.stores.tab.tabs.map((tab) => tab.id)).toEqual(["docs/a.csv"]);
    expect(ws.stores.document.get_viewer_state("docs/a.csv")).toBeDefined();
  });
});

describe("a board that names a moved file", () => {
  it("saves the cards of the time of the link repair, then gets the new link", async () => {
    ws.close();
    ws = await open_moving_vault({
      "docs/n.md": "note",
      "docs/plan.canvas": JSON.stringify({
        nodes: [
          {
            id: "n",
            type: "file",
            file: "docs/n.md",
            x: 0,
            y: 0,
            width: 10,
            height: 10,
          },
        ],
        edges: [],
      }),
    });
    ws.stop_autosave();
    const path = "archive/docs/plan.canvas";
    await ws.open_board("docs/plan.canvas");

    const moved = ws.move([{ path: "docs", is_folder: true }], "archive");
    await ws.link_repair_waits();
    ws.add_card(path);
    ws.finish_link_repair();
    await moved;
    await ws.settle();

    expect(ws.cards_on_disk(path)).toHaveLength(2);
    expect(ws.disk.get(path)).toContain("archive/docs/n.md");
    ws.add_card(path);
    await ws.run(ACTION_IDS.canvas_save, path);
    expect(ws.stores.canvas.get_state(path)?.board?.save_error).toBeNull();
    expect(ws.cards_on_disk(path)).toHaveLength(3);
    expect(ws.disk.get(path)).toContain("archive/docs/n.md");
  });
});

describe("a move that does not succeed", () => {
  it("leaves each open file at its old path when the disk refuses", async () => {
    ws.stop_autosave();
    await ws.open_document("docs/a.csv", "csv");
    await ws.open_board("docs/plan.canvas");
    ws.during_file_move(() => {
      ws.stores.document.set_edited_content("docs/a.csv", "typed");
      ws.add_card("docs/plan.canvas");
      throw new Error("refused");
    });

    await ws.move([{ path: "docs", is_folder: true }], "archive");
    await ws.settle();

    expect(ws.stores.document.get_current_content("docs/a.csv")).toBe("typed");
    expect(ws.cards("docs/plan.canvas")).toHaveLength(1);
  });

  it("leaves the state with the moved file when the link repair fails", async () => {
    await ws.open_document("docs/a.csv", "csv");
    ws.during_file_move(() => {
      ws.stores.document.set_edited_content("docs/a.csv", "typed");
    });

    const moved = ws.rename_folder("docs", "papers");
    await ws.link_repair_waits();
    ws.fail_link_repair();
    await moved;
    await ws.settle();

    expect(ws.stores.document.get_current_content("papers/a.csv")).toBe(
      "typed",
    );
  });
});

describe("a file that the user opens at the old path during the link repair", () => {
  it("stays at its path", async () => {
    await ws.open_document("docs/a.csv", "csv");
    const moved = ws.rename_folder("docs", "papers");
    await ws.link_repair_waits();
    ws.disk.set("docs/a.csv", "new file");
    await ws.open_document("docs/a.csv", "csv");

    ws.finish_link_repair();
    await moved;
    await ws.settle();

    expect(ws.stores.document.get_current_content("docs/a.csv")).toBe(
      "new file",
    );
    expect(ws.stores.document.get_current_content("papers/a.csv")).toBe("a,b");
  });
});

describe("a move that ends after a vault change", () => {
  it("does not change the open files of the new vault", async () => {
    await ws.open_document("docs/a.csv", "csv");
    ws.during_file_move(() => {
      const { vault } = ws.stores.vault;
      if (vault) ws.stores.vault.set_vault({ ...vault, id: "other" as never });
    });

    const moved = ws.rename_folder("docs", "papers");
    await ws.link_repair_waits();
    ws.finish_link_repair();
    await moved;

    expect(ws.stores.tab.tabs.map((tab) => tab.id)).toEqual(["docs/a.csv"]);
    expect(ws.stores.document.get_viewer_state("docs/a.csv")).toBeDefined();
  });
});

describe("folders whose names differ only in case", () => {
  it("keep their own open files", async () => {
    ws.close();
    ws = await open_moving_vault({
      "docs/a.csv": "lower",
      "docs/n.md": "n",
      "Docs/a.csv": "upper",
      "Docs/plan.canvas": '{"nodes":[],"edges":[]}',
      "Docs/n.md": "n",
    });
    await ws.open_board("Docs/plan.canvas");
    await ws.open_document("Docs/a.csv", "csv");
    await ws.open_document("docs/a.csv", "csv");

    const moved = ws.move([{ path: "docs", is_folder: true }], "archive");
    await ws.link_repair_waits();
    ws.finish_link_repair();
    await moved;
    await ws.settle();

    expect(ws.stores.tab.tabs.map((tab) => tab.id)).toEqual([
      "Docs/plan.canvas",
      "Docs/a.csv",
      "archive/docs/a.csv",
    ]);
    expect(ws.stores.document.get_current_content("Docs/a.csv")).toBe("upper");
    expect(ws.stores.canvas.get_state("Docs/plan.canvas")).toBeDefined();
  });
});

describe("Recents after a rename of a note that the tree did not load", () => {
  it("keeps the note", async () => {
    const note = ws.stores.notes.notes.find(({ path }) => path === "docs/n.md");
    if (!note) throw new Error("no note");
    ws.stores.notes.set_notes([]);
    ws.stores.notes.set_recent_notes([note]);
    ws.finish_link_repair();

    await ws.app.services.note.rename_note(
      note,
      as_note_path("docs/renamed.md"),
      false,
    );

    expect(ws.stores.notes.recent_notes.map(({ path }) => path)).toEqual([
      "docs/renamed.md",
    ]);
  });
});

describe("Move to Folder", () => {
  it("keeps the linked sources in the tree, and does not offer them", async () => {
    ws.stores.notes.set_folder_paths(["@linked", "@linked/papers", "docs"]);
    ws.ports.notes.list_folders = () => Promise.resolve(["archive", "docs"]);

    await ws.run(ACTION_IDS.filetree_request_move, [
      { path: "docs/n.md", is_folder: false },
    ]);
    await vi.waitFor(() => {
      expect(ws.stores.notes.folder_paths).toContain("archive");
    });

    expect(ws.stores.notes.folder_paths).toEqual([
      "@linked",
      "@linked/papers",
      "archive",
      "docs",
    ]);
    expect(ws.stores.notes.vault_folder_paths).toEqual(["archive", "docs"]);
  });
});
