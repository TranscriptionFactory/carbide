/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
import LinksPanel from "$lib/features/links/ui/links_panel.svelte";
import GraphPanel from "$lib/features/graph/ui/graph_panel.svelte";
import GraphTabView from "$lib/features/graph/ui/graph_tab_view.svelte";
import { LinksStore, extract_local_links } from "$lib/features/links";
import { create_graph_remark_adapter } from "$lib/features/graph";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path, as_vault_id } from "$lib/shared/types/ids";
import {
  create_note_open_harness,
  make_note,
} from "../helpers/note_open_harness";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

const CENTER = "docs/center.md";
const MARKDOWN =
  "[[New idea]] [[plans/Trip]] [[../Up]] [near](near%20by.md) [up](../top.md) " +
  "[plan](my%20plan) [[file.md]]";

const TARGETS = [
  ["New idea", "New idea.md"],
  ["plans/Trip", "plans/Trip.md"],
  ["../Up", "Up.md"],
  ["near%20by.md", "docs/near by.md"],
  ["../top.md", "top.md"],
  ["my%20plan", "docs/my plan.md"],
  ["file.md", "file.md"],
] as const;

const BOTH_KINDS = "[[plan]] [plan](plan)";
const BOTH_PATHS = ["plan.md", "docs/plan.md"];

function join(base: string, target: string): string | null {
  const parts = base.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) return null;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// The rules of `resolve_note_link` and `resolve_wiki_link` in `search/service.rs`.
function resolve_note_link(source: string, target: string) {
  const leaf = target.split("/").at(-1) ?? "";
  return Promise.resolve(
    join(source, leaf.includes(".") ? target : `${target}.md`),
  );
}

function resolve_wiki_link(source: string, target: string) {
  const file = target.endsWith(".md") ? target : `${target}.md`;
  return Promise.resolve(join(/^\.\.?\//.test(target) ? source : "", file));
}

function harness() {
  const base = create_note_open_harness();
  base.stores.vault.set_vault(create_test_vault());
  base.stores.editor.set_open_note(make_note(CENTER));
  base.services.search.resolve_note_link.mockImplementation(resolve_note_link);
  base.services.search.resolve_wiki_link.mockImplementation(resolve_wiki_link);
  base.registry.register({
    id: ACTION_IDS.graph_focus_active_note,
    label: "Focus",
    execute: vi.fn(),
  });
  const stores = { ...base.stores, links: new LinksStore() };
  const app_context = {
    stores,
    services: base.services,
    action_registry: base.registry,
  } as never;
  const opened = () =>
    base.services.note.open_wiki_link.mock.calls.map(([path]) => path);
  return { ...base, stores, app_context, opened };
}

let cleanup = () => {};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function link_items(target: HTMLElement, path: string) {
  return [...target.querySelectorAll<HTMLElement>(".LinkItem")].filter(
    (element) => element.querySelector(".LinkItem__path")?.textContent === path,
  );
}

function click_link(target: HTMLElement, path: string) {
  const item = link_items(target, path)[0];
  if (!item) throw new Error(`No link item for ${path}`);
  item.click();
}

describe("the links panel", () => {
  function render(prepare: (links: LinksStore) => void) {
    const h = harness();
    prepare(h.stores.links);
    const view = render_with_app_context(LinksPanel, {
      app_context: h.app_context,
    });
    cleanup = () => {
      view.cleanup();
    };
    return { ...h, target: view.target };
  }

  it("opens a planned note by its vault path", async () => {
    const h = render((links) => {
      links.set_global_snapshot(CENTER, {
        backlinks: [],
        outlinks: [],
        orphan_links: [{ target_path: "plans/trip.md", ref_count: 2 }],
        attachments: [],
      });
    });
    click_link(h.target, "plans/trip.md");
    await vi.waitFor(() => {
      expect(h.opened()).toEqual(["plans/trip.md"]);
    });
    expect(h.stores.tab.active_tab_id).toBe("plans/trip.md");
  });

  it.each(TARGETS)(
    "opens the local outlink %s from the folder of its note",
    async (raw, path) => {
      const h = render((links) => {
        links.set_local_snapshot(CENTER, {
          ...extract_local_links(MARKDOWN),
        });
      });
      click_link(h.target, raw);
      await vi.waitFor(() => {
        expect(h.opened()).toEqual([path]);
      });
    },
  );

  it("opens a wiki link and a Markdown link with the same text at their own paths", async () => {
    const h = render((links) => {
      links.set_local_snapshot(CENTER, extract_local_links(BOTH_KINDS));
    });
    for (const item of link_items(h.target, "plan")) item.click();
    await vi.waitFor(() => {
      expect(h.opened().toSorted()).toEqual(BOTH_PATHS.toSorted());
    });
  });
});

describe.each([
  ["graph panel", GraphPanel],
  ["graph tab", GraphTabView],
] as const)("a planned node of the %s", (_name, component) => {
  async function render(markdown: string) {
    const h = harness();
    const adapter = create_graph_remark_adapter(
      {
        list_notes: () => Promise.resolve([make_note(CENTER).meta]),
      } as never,
      () => Promise.resolve(markdown),
    );
    const snapshot = await adapter.load_note_neighborhood(
      as_vault_id("v"),
      as_note_path(CENTER),
    );
    h.stores.graph.set_snapshot(snapshot);
    const view = render_with_app_context(component as never, {
      app_context: h.app_context,
    });
    cleanup = () => {
      view.cleanup();
    };
    flushSync();
    const nodes = [
      ...view.target.querySelectorAll<HTMLElement>(
        ".GraphCanvas__node--orphan",
      ),
    ];
    return { ...h, snapshot, nodes };
  }

  function open(node: HTMLElement | undefined) {
    node?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  }

  it.each(TARGETS)("opens %s", async (raw, path) => {
    const h = await render(MARKDOWN);
    const node =
      h.nodes[
        h.snapshot.orphan_links.findIndex((link) => link.target_path === raw)
      ];
    expect(node).toBeDefined();
    open(node);
    await vi.waitFor(() => {
      expect(h.opened()).toContain(path);
    });
  });

  it("opens a wiki link and a Markdown link with the same text at their own paths", async () => {
    const h = await render(BOTH_KINDS);
    h.nodes.forEach(open);
    await vi.waitFor(() => {
      expect(h.opened().toSorted()).toEqual(BOTH_PATHS.toSorted());
    });
  });
});
