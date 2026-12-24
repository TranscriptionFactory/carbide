/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import {
  clear_mock_app_context,
  set_mock_app_context,
} from "../helpers/mock_app_context";
import {
  create_open_note_state,
  create_test_vault,
  vault_store_for,
} from "../helpers/test_fixtures";
import type { AppContext } from "$lib/app/di/create_app_context";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { LinksService } from "$lib/features/links";
import { LinksStore } from "$lib/features/links/state/links_store.svelte";
import { path_to_note_meta } from "$lib/features/links/domain/merge_suggestions";
import { MetadataStore } from "$lib/features/metadata/state/metadata_store.svelte";
import { NotesStore } from "$lib/features/note";
import { SearchStore } from "$lib/features/search";
import { create_related_panel_refresh_reactor } from "$lib/reactors/related_panel_refresh.reactor.svelte";
import type { VaultId } from "$lib/shared/types/ids";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import RelatedPanel from "$lib/features/links/ui/related_panel.svelte";

const cleanups: (() => void)[] = [];

function create_harness(indexed: Record<string, string[]>) {
  const vault = vault_store_for("v1");
  const ui = new UIStore();
  const editor = new EditorStore();
  const links = new LinksStore();
  const notes = new NotesStore();
  const search = new SearchStore();
  const metadata = new MetadataStore();
  const list_note_paths_by_prefix = vi.fn((vault_id: string, prefix: string) =>
    Promise.resolve(
      (indexed[vault_id] ?? []).filter((path) => path.startsWith(prefix)),
    ),
  );
  const service = new LinksService(
    {
      find_similar_notes: () => Promise.resolve([]),
      compute_smart_link_suggestions: () => Promise.resolve([]),
      search_notes: () => Promise.resolve([]),
    } as never,
    vault,
    links,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    { list_note_paths_by_prefix },
  );
  set_mock_app_context({
    stores: { ui, editor, links, notes, vault },
    action_registry: { execute: vi.fn() },
  } as unknown as Partial<AppContext>);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(RelatedPanel, { target });
  const stop = create_related_panel_refresh_reactor(
    editor,
    ui,
    metadata,
    service,
    vault,
    search,
    notes,
  );
  cleanups.push(() => {
    stop();
    void unmount(app);
  });
  return {
    vault,
    search,
    notes,
    ui,
    list_note_paths_by_prefix,
    open(path: string) {
      editor.set_open_note(create_open_note_state(path_to_note_meta(path)));
    },
    rows: () =>
      [...target.querySelectorAll(".RelatedPanel__row")].map((row) =>
        row.textContent.trim(),
      ),
  };
}

async function settle() {
  flushSync();
  await vi.advanceTimersByTimeAsync(1000);
  flushSync();
}

describe("siblings in the Related panel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    document.body.innerHTML = "";
    clear_mock_app_context();
    vi.useRealTimers();
  });

  it("shows the notes of a folder that the tree did not load", async () => {
    const ws = create_harness({ v1: ["sub/open.md", "sub/a.md", "b.md"] });
    ws.ui.show_view("related");
    ws.open("sub/open.md");
    await settle();

    expect(ws.rows()).toEqual(["a"]);
  });

  it("follows the open note to a different folder", async () => {
    const ws = create_harness({ v1: ["sub/open.md", "sub/a.md", "b.md"] });
    ws.ui.show_view("related");
    ws.open("sub/open.md");
    await settle();
    ws.open("root.md");
    await settle();

    expect(ws.rows()).toEqual(["b"]);
  });

  it("shows a note that an index run adds and drops a deleted one", async () => {
    const indexed = { v1: ["sub/a.md"] };
    const ws = create_harness(indexed);
    ws.ui.show_view("related");
    ws.open("sub/open.md");
    await settle();

    indexed.v1 = ["sub/new.md"];
    ws.search.index_completions += 1;
    await settle();

    expect(ws.rows()).toEqual(["new"]);
  });

  it("shows no sibling of the previous vault", async () => {
    const ws = create_harness({ v1: ["sub/a.md"], v2: ["sub/z.md"] });
    ws.ui.show_view("related");
    ws.open("sub/open.md");
    await settle();

    ws.vault.set_vault(create_test_vault({ id: "v2" as VaultId }));
    flushSync();
    expect(ws.rows()).toEqual([]);
    await settle();
    expect(ws.rows()).toEqual(["z"]);
  });

  it("reads the index only while the panel is visible", async () => {
    const ws = create_harness({ v1: ["sub/a.md"] });
    ws.open("sub/open.md");
    await settle();

    expect(ws.list_note_paths_by_prefix).not.toHaveBeenCalled();
  });
});
