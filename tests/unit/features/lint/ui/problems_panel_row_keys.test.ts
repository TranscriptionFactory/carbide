/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import ProblemsPanel from "$lib/features/lint/ui/problems_panel_content.svelte";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";
import { render_with_app_context } from "../../../helpers/render_with_app_context";

vi.setConfig({ testTimeout: 30_000 });

const NOTE = "first line\n\nsecond line\n";

let workspace: NoteWorkspace | null = null;
let panel: ReturnType<typeof render_with_app_context> | null = null;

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
  panel?.cleanup();
  workspace?.close();
  panel = null;
  workspace = null;
  document.body.innerHTML = "";
});

async function open_panel() {
  const ws = await open_note_workspace({ "a.md": NOTE });
  workspace = ws;
  await ws.open("a.md");
  ws.stores.diagnostics.set_active_file("a.md");
  ws.stores.diagnostics.push("lint", "a.md", [
    {
      source: "lint",
      line: 3,
      column: 1,
      end_line: 3,
      end_column: 7,
      severity: "error",
      message: "a problem",
      rule_id: null,
      fixable: false,
    },
  ]);
  panel = render_with_app_context(ProblemsPanel, { app_context: ws.app });
  const row = panel.target.querySelector<HTMLElement>(".ProblemsPanel__row");
  if (!row) throw new Error("no problem row");
  return { ws, row };
}

function press(element: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}

describe("the keys of a row in the Problems panel", () => {
  // WebKit applies the default action of the key to the note, which keeps the
  // text selection while the row has the focus.
  it.each(["Enter", " "])(
    "goes to the problem with %j and keeps the key out of the note",
    async (key) => {
      const { ws, row } = await open_panel();
      row.focus();

      const event = press(row, key);

      expect(event.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        const view = ws.app.services.editor.get_editor_view();
        expect(view?.state.selection.$from.parent.textContent).toBe(
          "second line",
        );
      });
    },
  );

  it("leaves Tab to the browser", async () => {
    const { row } = await open_panel();
    expect(press(row, "Tab").defaultPrevented).toBe(false);
  });
});
