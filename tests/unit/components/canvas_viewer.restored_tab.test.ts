/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { create_test_vault } from "../helpers/test_fixtures";
import { ACTION_IDS } from "$lib/app";
import { CanvasStore } from "$lib/features/canvas";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { VaultStore } from "$lib/features/vault";
import type { AppContext } from "$lib/app/di/create_app_context";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import CanvasViewer from "$lib/features/canvas/ui/canvas_viewer.svelte";

type FileType = "canvas" | "excalidraw";

function create_stores() {
  const vault = new VaultStore();
  vault.vault = create_test_vault();
  return { canvas: new CanvasStore(), vault, git: new GitStore() };
}

function render_canvas_viewer(
  stores: ReturnType<typeof create_stores>,
  file_path: string,
  file_type: FileType,
) {
  const execute = vi.fn(() => Promise.resolve());
  const rendered = render_with_app_context(CanvasViewer, {
    app_context: {
      stores,
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props: { tab_id: file_path, file_path, file_type },
  });
  return { rendered, execute };
}

describe("drawing tab that mounts without a loaded drawing", () => {
  let rendered: ReturnType<typeof render_canvas_viewer>["rendered"] | undefined;

  afterEach(() => {
    rendered?.cleanup();
    rendered = undefined;
  });

  it.each([
    ["excalidraw", "art/sketch.excalidraw"],
    ["canvas", "boards/plan.canvas"],
  ] as const)(
    "loads the %s file for a tab restored from the last session",
    (file_type, file_path) => {
      const mounted = render_canvas_viewer(
        create_stores(),
        file_path,
        file_type,
      );
      rendered = mounted.rendered;

      expect(mounted.execute).toHaveBeenCalledWith(
        ACTION_IDS.canvas_open,
        file_path,
      );
    },
  );

  it.each([
    ["excalidraw", "art/sketch.excalidraw"],
    ["canvas", "boards/plan.canvas"],
  ] as const)(
    "reloads the %s file when its drawing belongs to another vault",
    (file_type, file_path) => {
      const stores = create_stores();
      stores.canvas.init_state(file_path, file_path, file_type, "other-vault");

      const mounted = render_canvas_viewer(stores, file_path, file_type);
      rendered = mounted.rendered;

      expect(mounted.execute).toHaveBeenCalledWith(
        ACTION_IDS.canvas_open,
        file_path,
      );
    },
  );

  it.each([false, true])(
    "offers board versions only in a Git vault (Git = %s)",
    (enabled) => {
      const stores = create_stores();
      const path = "board.canvas";
      stores.git.set_enabled(enabled);
      stores.canvas.watched_board = null;
      stores.canvas.init_state(
        path,
        path,
        "canvas",
        String(stores.vault.vault?.id),
      );
      stores.canvas.set_canvas_data(path, { nodes: [], edges: [] });
      const mounted = render_canvas_viewer(stores, path, "canvas");
      rendered = mounted.rendered;
      const button = [...rendered.target.querySelectorAll("button")].find(
        (el) => el.textContent.trim() === "Board versions",
      );
      expect(Boolean(button)).toBe(enabled);
      if (button) {
        button.click();
        expect(mounted.execute).toHaveBeenCalledWith(
          ACTION_IDS.git_open_history,
          path,
        );
      }
    },
  );

  it("renders the label of a stored board connection", () => {
    const stores = create_stores();
    const path = "board.canvas";
    stores.canvas.init_state(
      path,
      path,
      "canvas",
      String(stores.vault.vault?.id),
    );
    stores.canvas.set_canvas_data(path, {
      nodes: ["a", "b"].map((id, i) => ({
        id,
        type: "text",
        text: id,
        x: i * 300,
        y: 0,
        width: 200,
        height: 100,
      })),
      edges: [{ id: "edge", fromNode: "a", toNode: "b", label: "depends on" }],
    });
    rendered = render_canvas_viewer(stores, path, "canvas").rendered;
    expect(rendered.target.querySelector("svg text")?.textContent?.trim()).toBe(
      "depends on",
    );
  });

  it("leaves a drawing that is already loaded for this vault alone", () => {
    const stores = create_stores();
    const file_path = "art/sketch.excalidraw";
    stores.canvas.init_state(
      file_path,
      file_path,
      "excalidraw",
      String(stores.vault.vault?.id),
    );
    stores.canvas.set_excalidraw_scene(file_path, { elements: [] });

    const mounted = render_canvas_viewer(stores, file_path, "excalidraw");
    rendered = mounted.rendered;

    expect(mounted.execute).not.toHaveBeenCalled();
  });
});
