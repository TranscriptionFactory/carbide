/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { flushSync } from "../helpers/svelte_client_runtime";
import {
  create_link_repair_harness,
  hold,
  type LinkRepairHarness,
  type Pane,
} from "../helpers/link_repair_harness";
import { clear_mock_app_context } from "../helpers/mock_app_context";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../helpers/mock_app_context"),
);
vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const FILES = {
  "c.md": "see [[old]]\n",
  "d.md": "other [[old]]\n",
  "new.md": "target\n",
};

const harnesses: LinkRepairHarness[] = [];

function setup(
  options: Partial<Parameters<typeof create_link_repair_harness>[0]> = {},
) {
  const h = create_link_repair_harness({
    files: FILES,
    sources: ["c.md"],
    ...options,
  });
  harnesses.push(h);
  return h;
}

function expect_equal_or_dirty(h: LinkRepairHarness, pane: Pane) {
  const shown = h.shown(pane);
  if (shown.is_dirty) return;
  const file = h.disk.read(shown.path ?? "");
  expect(shown.markdown).toBe(file.markdown);
  expect(shown.mtime_ms).toBe(file.mtime_ms);
}

function expect_clean_and_repaired(h: LinkRepairHarness, pane: Pane) {
  expect(h.shown(pane)).toEqual({
    path: "c.md",
    markdown: "see [[new]]\n",
    is_dirty: false,
    mtime_ms: h.disk.read("c.md").mtime_ms,
  });
}

beforeEach(() => {
  const rect = new DOMRect(0, 0, 1, 1);
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect;
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  for (const h of harnesses.splice(0)) h.dispose();
  clear_mock_app_context();
  vi.mocked(toast.error).mockClear();
});

describe("text typed while a link repair runs", () => {
  describe.each(["rewrite", "before_write", "after_write", "index"] as const)(
    "during the step %s",
    (step) => {
      it.each(["primary", "secondary"] as const)(
        "stays in the %s pane with the new link",
        async (pane) => {
          const h = setup();
          if (pane === "primary") await h.open_primary("c.md");
          else await h.open_secondary("c.md");
          const gate = hold();
          h.steps[step] = (path) =>
            path === "c.md" ? gate.wait() : Promise.resolve();

          const repair = h.repair();
          await gate.reached;
          h.type(pane, "typed ");
          gate.release();
          const result = await repair;
          await h.settle();

          expect(h.shown(pane)).toMatchObject({
            path: "c.md",
            markdown: "typed see [[new]]\n",
            is_dirty: true,
          });
          expect(result.failed).toEqual([]);

          const saved = await h.note_service.save_note(null, true, pane);
          expect(saved.status).toBe("saved");
          expect(h.disk.text("c.md")).toBe("typed see [[new]]\n");
        },
      );
    },
  );

  it("stays in the source editor with the new link", async () => {
    const h = setup();
    await h.open_primary("c.md");
    await h.enter_source_mode();
    const gate = hold();
    h.steps.after_write = () => gate.wait();

    const repair = h.repair();
    await gate.reached;
    h.type("primary", "typed ");
    gate.release();
    await repair;
    await h.settle();

    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });

  it("stays in the two panes that show the note", async () => {
    const h = setup();
    await h.open_primary("c.md");
    await h.open_secondary("c.md");
    const gate = hold();
    h.steps.after_write = () => gate.wait();

    const repair = h.repair();
    await gate.reached;
    h.type("secondary", "typed ");
    gate.release();
    await repair;
    await h.settle();

    for (const pane of ["primary", "secondary"] as const) {
      expect(h.shown(pane)).toMatchObject({
        markdown: "typed see [[new]]\n",
        is_dirty: true,
      });
    }
  });

  it("stays in a tab that the user opened, edited and left", async () => {
    const h = setup();
    const gate = hold();
    h.steps.index = () => gate.wait();

    const repair = h.repair();
    await gate.reached;
    const tab = h.tab_store.open_tab(as_note_path("c.md"), "c");
    h.tab_store.set_cached_note(tab.id, {
      ...h.open_state("c.md"),
      markdown: "typed see [[new]]\n" as never,
      is_dirty: true,
    });
    h.tab_store.open_tab(as_note_path("d.md"), "d");
    gate.release();
    await repair;

    expect(h.tab_store.get_cached_note(tab.id)).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });

  it("does not replace a newer file that the pane did not load", async () => {
    const h = setup();
    await h.open_secondary("c.md");
    h.disk.write("c.md", "newer [[old]]\n");
    const gate = hold();
    h.steps.after_write = () => gate.wait();

    const repair = h.repair();
    await gate.reached;
    h.type("secondary", "typed ");
    gate.release();
    await repair;
    await h.settle();

    expect(h.shown("secondary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
    const saved = await h.note_service.save_note(null, true, "secondary");
    expect(saved.status).toBe("conflict");
    expect(h.disk.text("c.md")).toBe("newer [[new]]\n");
  });

  it("wins over the link after three tries, and the note is named", async () => {
    const h = setup();
    await h.open_primary("c.md");
    let tries = 0;
    h.steps.rewrite = (path) => {
      if (path === "c.md") {
        tries += 1;
        h.type("primary", "x");
      }
      return Promise.resolve();
    };

    const result = await h.repair();
    await h.settle();

    expect(tries).toBe(3);
    expect(result.failed).toEqual(["c.md"]);
    expect(h.shown("primary")).toMatchObject({
      markdown: "xxxsee [[old]]\n",
      is_dirty: true,
    });
    expect(h.disk.text("c.md")).toBe("see [[old]]\n");
  });
});

describe("a user who leaves the note while its repair runs", () => {
  it.each(["primary", "secondary"] as const)(
    "gets the link where the unsaved text went, and no change in the %s pane",
    async (pane) => {
      const h = setup();
      if (pane === "primary") await h.open_primary("c.md");
      else await h.open_secondary("c.md");
      h.type(pane, "typed ");
      h.shown(pane);
      const gate = hold();
      h.steps.rewrite = (path) =>
        path === "c.md" ? gate.wait() : Promise.resolve();

      const repair = h.repair();
      await gate.reached;
      const store =
        pane === "primary" ? h.primary_store : h.secondary.get_editor_store();
      const left = store?.open_note;
      const tab = h.tab_store.find_tab_in_pane(pane, as_note_path("c.md"));
      if (!left || !tab) throw new Error("the note is not open");
      h.tab_store.set_cached_note(tab.id, left);
      if (pane === "primary") {
        await h.open_primary("d.md");
      } else {
        h.tab_store.open_tab(as_note_path("d.md"), "d", "secondary");
        await vi.waitFor(() => {
          flushSync();
          expect(h.shown("secondary").path).toBe("d.md");
        });
      }
      gate.release();
      await repair;
      await h.settle();

      expect(h.shown(pane)).toMatchObject({
        path: "d.md",
        markdown: "other [[old]]\n",
        is_dirty: false,
      });
      expect(h.tab_store.get_cached_note(tab.id)).toMatchObject({
        markdown: "typed see [[new]]\n",
        is_dirty: true,
      });
    },
  );

  it("gets no text of a note that moves to the old path of the open note", async () => {
    const h = setup({
      files: { "b.md": "b text\n", "c.md": "c text\n" },
      sources: [],
      rewrite: (markdown, old_path) => `${old_path} ${markdown}`,
    });
    await h.open_primary("b.md");
    h.type("primary", "typed ");

    await h.link_repair.repair_links(
      h.vault.id,
      new Map([
        ["a.md", "b.md"],
        ["b.md", "c.md"],
      ]),
    );
    await h.settle();

    expect(h.shown("primary").markdown).toBe("b.md typed b text\n");
  });

  it("gets no change in a note of a different vault with the same path", async () => {
    const h = setup();
    await h.open_primary("c.md");
    h.type("primary", "typed ");
    const gate = hold();
    h.steps.rewrite = (path) =>
      path === "c.md" ? gate.wait() : Promise.resolve();

    const repair = h.repair();
    await gate.reached;
    h.vault_store.set_vault({
      ...create_test_vault(),
      id: "vault-b" as never,
    });
    gate.release();
    await repair;
    await h.settle();

    expect(h.shown("primary").markdown).toBe("typed see [[old]]\n");
  });
});

describe("a save that completes while the link repair runs", () => {
  it.each(["primary", "secondary"] as const)(
    "leaves the new link in the file and in the %s pane",
    async (pane) => {
      const h = setup();
      if (pane === "primary") await h.open_primary("c.md");
      else await h.open_secondary("c.md");
      h.type(pane, "typed ");
      const gate = hold();
      h.steps.rewrite = (path) =>
        path === "c.md" ? gate.wait() : Promise.resolve();

      const repair = h.repair();
      await gate.reached;
      const saved = await h.note_service.save_note(null, true, pane);
      expect(saved.status).toBe("saved");
      gate.release();
      await repair;
      await h.settle();

      expect(h.disk.text("c.md")).toBe("typed see [[new]]\n");
      expect(h.shown(pane)).toMatchObject({
        markdown: "typed see [[new]]\n",
        is_dirty: false,
        mtime_ms: h.disk.read("c.md").mtime_ms,
      });
    },
  );
});

describe("the state after a link repair", () => {
  it.each([
    ["the first pane", ["primary"]],
    ["the second pane", ["secondary"]],
    ["two panes with one note", ["primary", "secondary"]],
  ] as [string, Pane[]][])(
    "is equal in %s, the store and the file for a saved note",
    async (_name, panes) => {
      const h = setup();
      if (panes.includes("primary")) await h.open_primary("c.md");
      if (panes.includes("secondary")) await h.open_secondary("c.md");

      const result = await h.repair();
      await h.settle();

      expect(result.rewritten).toBe(1);
      expect(h.disk.text("c.md")).toBe("see [[new]]\n");
      for (const pane of panes) expect_clean_and_repaired(h, pane);

      for (const pane of panes) {
        h.type(pane, "more ");
        expect(h.shown(pane).is_dirty).toBe(true);
        expect((await h.note_service.save_note(null, true, pane)).status).toBe(
          "saved",
        );
      }
    },
  );

  it("is equal in source mode for a saved note", async () => {
    const h = setup();
    await h.open_primary("c.md");
    await h.enter_source_mode();

    await h.repair();
    await h.settle();

    expect_clean_and_repaired(h, "primary");
    expect(h.primary_store.source_content_getter?.()).toBe("see [[new]]\n");
  });

  it.each([
    ["the first pane", ["primary"]],
    ["the second pane", ["secondary"]],
    ["two panes with one note", ["primary", "secondary"]],
  ] as [string, Pane[]][])(
    "is not saved in %s for a note with unsaved text",
    async (_name, panes) => {
      const h = setup();
      if (panes.includes("primary")) await h.open_primary("c.md");
      if (panes.includes("secondary")) await h.open_secondary("c.md");
      h.type(panes[0] ?? "primary", "typed ");

      await h.repair();
      await h.settle();

      expect(h.disk.text("c.md")).toBe("see [[old]]\n");
      for (const pane of panes) {
        expect(h.shown(pane)).toMatchObject({
          markdown: "typed see [[new]]\n",
          is_dirty: true,
        });
      }
    },
  );

  it("is not saved in source mode for a note with unsaved text", async () => {
    const h = setup();
    await h.open_primary("c.md");
    await h.enter_source_mode();
    h.type("primary", "typed ");

    await h.repair();
    await h.settle();

    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });

  it("is the old text everywhere when the write is refused", async () => {
    const h = setup();
    await h.open_primary("c.md");
    h.steps.before_write = () => Promise.reject(new Error("read-only"));

    const result = await h.repair();
    await h.settle();

    expect(result.failed).toEqual(["c.md"]);
    expect(h.disk.text("c.md")).toBe("see [[old]]\n");
    expect_equal_or_dirty(h, "primary");
  });
});

describe("a move of more than one note", () => {
  it("keeps the second pane open on the moved note", async () => {
    const h = setup({
      files: {
        "notes/a.md": "[x](x.md)\n",
        "notes/b.md": "[x](x.md)\n",
        "notes/x.md": "x\n",
      },
      sources: [],
      rewrite: (markdown, old_path, new_path) =>
        old_path === new_path
          ? markdown
          : markdown.replace("(x.md)", "(../notes/x.md)"),
    });
    await h.open_secondary("notes/a.md");

    await h.folder_service.move_items(
      [
        { path: "notes/a.md", is_folder: false },
        { path: "notes/b.md", is_folder: false },
      ],
      "archive",
      "fail",
    );
    await h.settle();

    expect(toast.error).not.toHaveBeenCalled();
    expect(h.tab_store.secondary_tab).toMatchObject({
      note_path: "archive/a.md",
    });
    expect(h.shown("secondary")).toEqual({
      path: "archive/a.md",
      markdown: "[x](../notes/x.md)\n",
      is_dirty: false,
      mtime_ms: h.disk.read("archive/a.md").mtime_ms,
    });
  });
});
