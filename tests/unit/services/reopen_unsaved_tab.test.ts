/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  create_link_repair_harness,
  type LinkRepairHarness,
} from "../helpers/link_repair_harness";
import { clear_mock_app_context } from "../helpers/mock_app_context";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../helpers/mock_app_context"),
);

const C = as_note_path("c.md");
let h: LinkRepairHarness;

async function leave_c(typed: string) {
  await h.open_primary("c.md");
  if (typed) h.type("primary", typed);
  h.shown("primary");
  const tab = h.tab_store.active_tab;
  const left = h.primary_store.open_note;
  if (!tab || !left) throw new Error("c.md: the note is not open");
  if (left.is_dirty) h.tab_store.set_cached_note(tab.id, left);
  await h.open_primary("d.md");
  return tab.id;
}

async function open_again(tab_id: string) {
  h.tab_store.activate_tab(tab_id);
  h.primary_store.set_open_note(
    h.tab_store.get_cached_note(tab_id) ?? h.open_state("c.md"),
  );
  await h.settle();
}

beforeEach(() => {
  const rect = new DOMRect(0, 0, 1, 1);
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect;
  Element.prototype.scrollIntoView = vi.fn();
  h = create_link_repair_harness({
    files: { "c.md": "see [[old]]\n", "d.md": "other\n", "new.md": "x\n" },
    sources: ["c.md"],
  });
});

afterEach(() => {
  h.dispose();
  clear_mock_app_context();
});

describe("a background tab that the user opens again", () => {
  it("stays unsaved after a link repair, and a save writes it", async () => {
    const tab_id = await leave_c("typed ");
    await h.repair();
    await open_again(tab_id);

    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
    await h.note_service.save_note(null, true, "primary");
    expect(h.disk.text("c.md")).toBe("typed see [[new]]\n");
    expect(h.shown("primary").is_dirty).toBe(false);
  });

  it("stays unsaved after a block link is committed to it", async () => {
    const tab_id = await leave_c("typed ");
    const done = await h.note_service.commit_authoritative_markdown(
      C,
      as_markdown_text("typed see [[old]]\n"),
      as_markdown_text("typed see [[old]] ^id\n"),
    );
    await open_again(tab_id);

    expect(done).toBe(true);
    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[old]] ^id\n",
      is_dirty: true,
    });
  });

  it("stays unsaved when a further edit is taken back", async () => {
    const tab_id = await leave_c("typed ");
    await h.repair();
    await open_again(tab_id);

    h.type("primary", "z");
    h.shown("primary");
    const view = h.primary.get_editor_view();
    view?.dispatch(view.state.tr.delete(1, 2));

    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });

  it("is clean when the edits lead back to the saved text", async () => {
    const tab_id = await leave_c("typed ");
    await h.note_service.commit_authoritative_markdown(
      C,
      as_markdown_text("typed see [[old]]\n"),
      as_markdown_text("more see [[old]]\n"),
    );
    await open_again(tab_id);
    expect(h.shown("primary").is_dirty).toBe(true);

    const view = h.primary.get_editor_view();
    view?.dispatch(view.state.tr.delete(1, 6));

    expect(h.shown("primary")).toMatchObject({
      markdown: "see [[old]]\n",
      is_dirty: false,
    });
  });

  it("stays clean when it was clean", async () => {
    const tab_id = await leave_c("");
    await h.repair();
    await open_again(tab_id);

    expect(h.shown("primary")).toMatchObject({
      markdown: "see [[new]]\n",
      is_dirty: false,
    });
  });

  it("stays unsaved in split view", async () => {
    const tab_id = await leave_c("typed ");
    await h.repair();
    h.primary_store.set_split_view(true);
    await open_again(tab_id);

    expect(h.shown("primary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });

  it("stays unsaved in the second pane", async () => {
    const tab_id = await leave_c("typed ");
    await h.repair();
    const cached = h.tab_store.get_cached_note(tab_id);
    if (!cached) throw new Error("c.md: the unsaved text is gone");
    const second = h.tab_store.open_tab(C, "c", "secondary");
    h.tab_store.set_cached_note(second.id, cached);
    await h.open_secondary("c.md");

    expect(h.shown("secondary")).toMatchObject({
      markdown: "typed see [[new]]\n",
      is_dirty: true,
    });
  });
});
