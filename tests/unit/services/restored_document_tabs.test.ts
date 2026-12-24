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
import type { PersistedTabState } from "$lib/features/tab";
import { as_vault_id } from "$lib/shared/types/ids";
import {
  open_moving_vault,
  type MovingVault,
} from "../helpers/moving_vault_harness";
import { create_test_vault } from "../helpers/test_fixtures";

const FILES = {
  "docs/a.csv": "a,b",
  "docs/readme.txt": "plain text",
  "docs/a.pdf": "",
  "docs/book.epub": "",
  "docs/page.html": "<p>page</p>",
  "docs/plan.canvas": '{"nodes":[],"edges":[]}',
};

let ws: MovingVault;
let reads: string[] = [];

beforeEach(async () => {
  ws = await open_moving_vault(FILES);
  ws.stop_autosave();
  reads = [];
  ws.ports.document.resolve_asset_url = (_vault_id, path) => `asset://${path}`;
  const read_file = ws.ports.document.read_file.bind(ws.ports.document);
  ws.ports.document.read_file = (vault_id, path, force) => {
    reads.push(path);
    return read_file(vault_id, path, force);
  };
});

afterEach(() => {
  ws.close();
});

const TYPES: Record<string, string> = {
  csv: "csv",
  txt: "text",
  pdf: "pdf",
  epub: "epub",
  html: "html",
  canvas: "canvas",
};

const saved_tabs = (paths: string[], active: string): PersistedTabState => ({
  tabs: paths.map((file_path) => ({
    kind: "document",
    file_path,
    file_type: TYPES[file_path.split(".").at(-1) ?? ""] ?? "text",
    is_pinned: false,
    cursor: null,
  })),
  active_tab_path: active,
});

async function restore(paths: string[], active: string) {
  await ws.app.services.tab.restore_tabs(saved_tabs(paths, active));
  await ws.settle();
}

const viewer = (path: string) => ws.stores.document.get_viewer_state(path);
const content = (path: string) => ws.stores.document.get_content_state(path);

function hold_first_read(path: string) {
  const read_file = ws.ports.document.read_file.bind(ws.ports.document);
  let release = (_text: string) => {};
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  let is_first = true;
  ws.ports.document.read_file = (vault_id, asked, force) => {
    if (asked !== path || !is_first) return read_file(vault_id, asked, force);
    is_first = false;
    return held;
  };
  return release;
}

describe("a document tab that came back at the start", () => {
  it.each([
    ["docs/a.csv", "csv", "a,b"],
    ["docs/readme.txt", "text", "plain text"],
    ["docs/page.html", "html", "<p>page</p>"],
  ])("shows the text of %s", async (path, file_type, text) => {
    await restore([path], path);
    expect(viewer(path)).toMatchObject({ file_type, load_status: "ready" });
    expect(content(path)).toMatchObject({ status: "ready", content: text });
  });

  it.each([
    ["docs/a.pdf", "pdf"],
    ["docs/book.epub", "epub"],
  ])("shows %s", async (path, file_type) => {
    await restore([path], path);
    expect(viewer(path)).toMatchObject({ file_type, load_status: "ready" });
    expect(content(path)?.asset_url).toBe(`asset://${path}`);
  });

  it("reads its file when it becomes active, one time", async () => {
    await restore(["docs/a.csv", "docs/readme.txt"], "docs/a.csv");
    expect(reads).toEqual(["docs/a.csv"]);

    await ws.run(ACTION_IDS.tab_activate, "docs/readme.txt");
    await ws.settle();
    expect(content("docs/readme.txt")?.content).toBe("plain text");

    await ws.run(ACTION_IDS.tab_activate, "docs/a.csv");
    await ws.settle();
    expect(reads).toEqual(["docs/a.csv", "docs/readme.txt"]);
  });

  it("gives the message of a missing file after one read", async () => {
    await restore(["docs/gone.txt"], "docs/gone.txt");
    await ws.settle();
    expect(viewer("docs/gone.txt")).toMatchObject({
      load_status: "error",
      error_message: "docs/gone.txt: no such file",
    });
    expect(reads).toEqual(["docs/gone.txt"]);
  });

  it("follows a move of its folder", async () => {
    await restore(["docs/a.csv", "docs/a.pdf"], "docs/a.csv");
    ws.finish_link_repair();
    await ws.rename_folder("docs", "papers");
    await ws.settle();
    expect(content("papers/a.csv")?.content).toBe("a,b");

    await ws.run(ACTION_IDS.tab_activate, "papers/a.pdf");
    await ws.settle();
    expect(viewer("papers/a.pdf")?.load_status).toBe("ready");
    expect(reads.filter((path) => path.startsWith("docs/"))).toEqual([
      "docs/a.csv",
    ]);
  });

  it("leaves a board to the canvas", async () => {
    await restore(["docs/plan.canvas"], "docs/plan.canvas");
    await vi.waitFor(() => {
      expect(ws.stores.canvas.get_state("docs/plan.canvas")?.status).toBe(
        "ready",
      );
    });
    expect(viewer("docs/plan.canvas")).toBeUndefined();
    expect(reads).toEqual([]);
  });
});

describe("other ways to show a document tab", () => {
  it("shows a closed document that the user opens again", async () => {
    await ws.run(ACTION_IDS.document_open, "docs/readme.txt");
    await ws.settle();
    await ws.run(ACTION_IDS.tab_close, "docs/readme.txt");
    await ws.settle();
    expect(viewer("docs/readme.txt")).toBeUndefined();

    await ws.run(ACTION_IDS.tab_reopen_closed);
    await ws.settle();
    expect(content("docs/readme.txt")?.content).toBe("plain text");
  });

  it("reads a file that the user opens one time", async () => {
    await ws.run(ACTION_IDS.document_open, "docs/a.csv");
    await ws.settle();
    expect(reads).toEqual(["docs/a.csv"]);
  });

  it("keeps the place that a link gives in a book", async () => {
    await ws.run(ACTION_IDS.document_open, {
      file_path: "docs/book.epub",
      initial_cfi: "epubcfi(/6/4)",
    });
    await ws.settle();
    expect(viewer("docs/book.epub")).toMatchObject({
      cfi: "epubcfi(/6/4)",
      load_status: "ready",
    });
  });

  it("shows a book as ready when its tab becomes active during the open", async () => {
    await ws.run(ACTION_IDS.document_open, "docs/book.epub");
    await ws.settle();
    expect(viewer("docs/book.epub")?.load_status).toBe("ready");
  });
});

describe("a change of the vault", () => {
  const other_vault = () => ({
    ...create_test_vault(),
    id: as_vault_id("other"),
  });

  async function change_vault() {
    ws.stores.tab.reset();
    await ws.settle();
    ws.stores.vault.set_vault(other_vault());
    ws.disk.set("docs/readme.txt", "text of the other vault");
    await restore(["docs/readme.txt"], "docs/readme.txt");
  }

  it("shows the file of the new vault in a tab with the same path", async () => {
    await restore(["docs/readme.txt"], "docs/readme.txt");
    await change_vault();
    expect(content("docs/readme.txt")?.content).toBe("text of the other vault");
  });

  it("drops a read of the old vault that ends late", async () => {
    const release = hold_first_read("docs/readme.txt");
    void ws.run(ACTION_IDS.document_open, "docs/readme.txt");
    await ws.settle();
    await change_vault();
    release("text of the old vault");
    await ws.settle();
    expect(content("docs/readme.txt")?.content).toBe("text of the other vault");
  });
});
