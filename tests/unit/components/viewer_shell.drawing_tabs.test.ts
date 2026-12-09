/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { create_test_vault } from "../helpers/test_fixtures";
import { CanvasStore } from "$lib/features/canvas";
import { DocumentStore } from "$lib/features/document";
import { TabStore } from "$lib/features/tab";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { VaultStore } from "$lib/features/vault";
import type { AppContext } from "$lib/app/di/create_app_context";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../helpers/ui_stubs/dialog"),
);

import ViewerShell from "$lib/app/bootstrap/ui/viewer_shell.svelte";

const LOADING = "Loading document…";

function create_stores() {
  const vault = new VaultStore();
  vault.vault = create_test_vault();
  return {
    tab: new TabStore(),
    document: new DocumentStore(),
    canvas: new CanvasStore(),
    git: new GitStore(),
    vault,
  };
}

function render_viewer_shell(stores: ReturnType<typeof create_stores>) {
  return render_with_app_context(ViewerShell, {
    app_context: {
      stores,
      services: { document: {} },
      action_registry: { execute: vi.fn(() => Promise.resolve()) },
    } as unknown as Partial<AppContext>,
  });
}

describe("viewer window with a drawing tab", () => {
  let rendered: ReturnType<typeof render_viewer_shell> | undefined;

  afterEach(() => {
    rendered?.cleanup();
    rendered = undefined;
  });

  it("renders an Excalidraw drawing that has no document viewer state", () => {
    const stores = create_stores();
    const tab = stores.tab.open_document_tab(
      "art/sketch.excalidraw",
      "sketch.excalidraw",
      "excalidraw",
    );
    stores.canvas.init_state(
      tab.id,
      "art/sketch.excalidraw",
      "excalidraw",
      String(stores.vault.vault?.id),
    );
    stores.canvas.set_excalidraw_scene(tab.id, { elements: [] });

    rendered = render_viewer_shell(stores);

    expect(
      rendered.target.querySelector('iframe[title="Excalidraw Drawing"]'),
    ).not.toBeNull();
    expect(rendered.target.textContent).not.toContain(LOADING);
  });

  it("renders a JSON Canvas board that has no document viewer state", () => {
    const stores = create_stores();
    const tab = stores.tab.open_document_tab(
      "boards/plan.canvas",
      "plan.canvas",
      "canvas",
    );
    stores.canvas.init_state(
      tab.id,
      "boards/plan.canvas",
      "canvas",
      String(stores.vault.vault?.id),
    );
    stores.canvas.set_canvas_data(tab.id, {
      nodes: [
        {
          id: "n1",
          type: "text",
          x: 0,
          y: 0,
          width: 200,
          height: 80,
          text: "Roadmap",
        },
      ],
      edges: [],
    });

    rendered = render_viewer_shell(stores);

    expect(rendered.target.querySelector(".CanvasViewer")).not.toBeNull();
    expect(rendered.target.textContent).toContain("Roadmap");
    expect(rendered.target.textContent).not.toContain(LOADING);
  });

  it("leaves the drawing unmounted while the tab is in Source view", () => {
    const stores = create_stores();
    const tab = stores.tab.open_document_tab(
      "art/sketch.excalidraw",
      "sketch.excalidraw",
      "excalidraw",
    );
    stores.document.set_viewer_state(tab.id, {
      tab_id: tab.id,
      file_path: "art/sketch.excalidraw",
      file_type: "excalidraw",
      zoom: 1,
      scroll_top: 0,
      pdf_page: 1,
      cfi: null,
      html_view_mode: "safe",
      source_view: true,
      sheet_edit: false,
      load_status: "ready",
      error_message: null,
    });

    rendered = render_viewer_shell(stores);

    expect(rendered.target.querySelector(".CanvasViewer")).toBeNull();
  });

  it("keeps the loading placeholder for other documents still opening", () => {
    const stores = create_stores();
    stores.tab.open_document_tab("docs/paper.pdf", "paper.pdf", "pdf");

    rendered = render_viewer_shell(stores);

    expect(rendered.target.querySelector(".CanvasViewer")).toBeNull();
    expect(rendered.target.textContent).toContain(LOADING);
  });
});
