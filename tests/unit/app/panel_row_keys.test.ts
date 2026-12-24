/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../helpers/mock_app_context"),
);

import MathBlockEditor from "$lib/features/editor/ui/math_block_editor.svelte";
import OutlinePanel from "$lib/features/outline/ui/outline_panel.svelte";
import QueryPanel from "$lib/features/query/ui/query_panel_content.svelte";
import ThemePreview from "$lib/features/settings/ui/theme/theme_preview.svelte";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../helpers/note_workspace_harness";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;
let rendered: ReturnType<typeof render_with_app_context> | null = null;

afterEach(() => {
  rendered?.cleanup();
  workspace?.close();
  rendered = null;
  workspace = null;
  document.body.innerHTML = "";
});

async function start() {
  workspace = await open_note_workspace({ "a.md": "text\n" });
  return workspace;
}

function find(selector: string): HTMLElement {
  const element = rendered?.target.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`${selector}: not found`);
  return element;
}

function press(element: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  flushSync();
  return event;
}

// WebKit applies the default action of a key to the note while the note keeps
// the text selection, so each element that uses a key must cancel that action.
describe("an element that uses a key keeps it out of the open note", () => {
  async function show_saved_query() {
    const ws = await start();
    ws.stores.query.set_saved_queries([
      { path: "q.query", name: "q", mtime_ms: 1, size_bytes: 1 },
    ]);
    const execute = vi
      .spyOn(ws.app.action_registry, "execute")
      .mockResolvedValue(undefined);
    rendered = render_with_app_context(QueryPanel, { app_context: ws.app });
    execute.mockClear();
    return execute;
  }

  it("Enter on a saved query", async () => {
    const execute = await show_saved_query();

    const event = press(find(".QueryPanel__saved-item"), "Enter");

    expect(event.defaultPrevented).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("Enter on the Delete button of a saved query only deletes", async () => {
    const execute = await show_saved_query();

    const event = press(find(".QueryPanel__saved-delete"), "Enter");

    expect(event.defaultPrevented).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("Enter on the arrow of an outline heading", async () => {
    Element.prototype.scrollIntoView = () => undefined;
    const ws = await start();
    ws.stores.outline.set_headings([
      { id: "h1", level: 1, text: "One", pos: 0 },
      { id: "h2", level: 2, text: "Two", pos: 5 },
    ]);
    rendered = render_with_app_context(OutlinePanel, { app_context: ws.app });

    const event = press(find(".OutlinePanel__chevron"), "Enter");

    expect(event.defaultPrevented).toBe(true);
    expect(ws.stores.outline.collapsed_ids.has("h1")).toBe(true);
  });

  it.each(["Enter", " "])("%j on a math block", (key) => {
    rendered = render_with_app_context(MathBlockEditor as never, {
      app_context: {},
      props: {
        node: { attrs: { value: "x^2" } },
        view: null,
        get_pos: () => 0,
      } as never,
    });

    const event = press(find(".math-block-container__preview"), key);

    expect(event.defaultPrevented).toBe(true);
    expect(find("textarea")).not.toBeNull();
  });

  it("Enter on the theme preview", () => {
    const on_element_click = vi.fn();
    rendered = render_with_app_context(ThemePreview as never, {
      app_context: {},
      props: { interactive: true, on_element_click } as never,
    });

    const event = press(find("[data-theme-role='heading']"), "Enter");

    expect(event.defaultPrevented).toBe(true);
    expect(on_element_click).toHaveBeenCalledTimes(1);
  });
});
