/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { parse_markdown } from "$lib/features/editor/adapters/markdown_pipeline";
import { schema } from "$lib/features/editor/adapters/schema";
import {
  create_wiki_link_click_prose_plugin,
  create_wiki_link_converter_prose_plugin,
  wiki_link_plugin_key,
} from "$lib/features/editor/adapters/wiki_link_plugin";
import { LinksService, LinksStore } from "$lib/features/links";
import LinksPanel from "$lib/features/links/ui/links_panel.svelte";
import { create_test_search_adapter } from "../../adapters/test_search_adapter";
import {
  create_note_open_harness,
  make_note,
} from "../helpers/note_open_harness";
import {
  resolve_note_link,
  resolve_wiki_link,
} from "../helpers/link_resolution";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";
import { create_test_vault } from "../helpers/test_fixtures";

const NOTE = "proj/deep/note.md";

type IndexedLink = { target: string; type: "markdown" | "wikilink" };

// Each case gives the rows that `extract_links` and `resolve_batch_outlinks` in
// `search/db.rs` write for the link: `note_links` holds the decoded target and
// `outlinks` holds the same target with `.md`.
const CASES: [string, IndexedLink, string, string][] = [
  [
    "[x](my%20plan)",
    { target: "my plan", type: "markdown" },
    "my plan.md",
    "proj/deep/my plan.md",
  ],
  [
    "[x](seven.md)",
    { target: "seven.md", type: "markdown" },
    "seven.md",
    "proj/deep/seven.md",
  ],
  [
    "[x](../eight.md)",
    { target: "../eight.md", type: "markdown" },
    "../eight.md",
    "proj/eight.md",
  ],
  [
    "[x](50%25%20plan.md)",
    { target: "50% plan.md", type: "markdown" },
    "50% plan.md",
    "proj/deep/50% plan.md",
  ],
  ["[[x.md]]", { target: "x.md", type: "wikilink" }, "x.md", "x.md"],
  ["[[sub/x]]", { target: "sub/x", type: "wikilink" }, "sub/x.md", "sub/x.md"],
  [
    "[[../up]]",
    { target: "../up", type: "wikilink" },
    "../up.md",
    "proj/up.md",
  ],
];

let cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.clearAllMocks();
});

function harness() {
  const base = create_note_open_harness();
  base.stores.vault.set_vault(create_test_vault());
  base.stores.editor.set_open_note(make_note(NOTE));
  base.services.search.resolve_note_link.mockImplementation(resolve_note_link);
  base.services.search.resolve_wiki_link.mockImplementation(resolve_wiki_link);
  const opened = () =>
    base.services.note.open_wiki_link.mock.calls.map(([path]) => path);
  return { ...base, opened };
}

async function render_panel(links: IndexedLink[], orphan_paths: string[]) {
  const h = harness();
  const search = create_test_search_adapter();
  vi.spyOn(search, "get_note_links_snapshot").mockResolvedValue({
    backlinks: [],
    outlinks: [],
    orphan_links: orphan_paths.map((target_path) => ({
      target_path,
      ref_count: 1,
    })),
    attachments: [],
  });
  vi.spyOn(search, "get_file_cache").mockResolvedValue({
    links: links.map(({ target, type }) => ({
      target_path: target,
      link_text: "x",
      link_type: type,
      section_heading: null,
      target_anchor: null,
    })),
  } as never);
  const links_store = new LinksStore();
  await new LinksService(
    search,
    h.stores.vault,
    links_store,
    {} as never,
    { status: "stopped" } as never,
  ).load_note_links(NOTE);
  const view = render_with_app_context(LinksPanel, {
    app_context: {
      stores: { ...h.stores, links: links_store },
      services: h.services,
      action_registry: h.registry,
    } as never,
  });
  cleanups.push(() => {
    view.cleanup();
  });
  flushSync();
  const items = [...view.target.querySelectorAll<HTMLElement>(".LinkItem")];
  return { ...h, items };
}

function click_in_note(markdown: string) {
  const h = harness();
  const target = document.createElement("div");
  document.body.append(target);
  const view = new EditorView(target, {
    state: EditorState.create({
      doc: parse_markdown(markdown),
      plugins: [
        create_wiki_link_converter_prose_plugin({
          link_type: schema.marks.link,
        }),
        create_wiki_link_click_prose_plugin({
          base_note_path: NOTE,
          on_internal_link_click: (raw_path, base_note_path, source) =>
            void h.registry.execute(ACTION_IDS.note_open_wiki_link, {
              raw_path,
              base_note_path,
              source,
            }),
          on_external_link_click: vi.fn(),
        }),
      ],
    }),
  });
  cleanups.push(() => {
    view.destroy();
    target.remove();
  });
  view.dispatch(
    view.state.tr.setMeta(wiki_link_plugin_key, { action: "full_scan" }),
  );
  const anchor = view.dom.querySelector("a[href]");
  if (!anchor) throw new Error(`No link in the note for ${markdown}`);
  anchor.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  return h;
}

describe("a planned link in the links panel", () => {
  it.each(CASES)(
    "opens %s at the same path as a click in the note",
    async (markdown, link, orphan_path, path) => {
      const note = click_in_note(markdown);
      await vi.waitFor(() => {
        expect(note.opened()).toEqual([path]);
      });

      const panel = await render_panel([link], [orphan_path]);
      expect(panel.items).toHaveLength(1);
      panel.items[0]?.click();
      await vi.waitFor(() => {
        expect(panel.opened()).toEqual([path]);
      });
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("shows one row for each kind when both kinds name the same target", async () => {
    const panel = await render_panel(
      [
        { target: "plan", type: "wikilink" },
        { target: "plan.md", type: "wikilink" },
        { target: "plan", type: "markdown" },
      ],
      ["plan.md"],
    );
    expect(panel.items).toHaveLength(2);
    for (const item of panel.items) item.click();
    await vi.waitFor(() => {
      expect(panel.opened().toSorted()).toEqual([
        "plan.md",
        "proj/deep/plan.md",
      ]);
    });
  });
});
