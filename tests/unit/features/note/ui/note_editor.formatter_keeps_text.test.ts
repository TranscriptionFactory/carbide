/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { LintTextEdit } from "$lib/features/lint";
import { toast } from "$lib/shared/ui/toast";
import {
  TYPED_PANES,
  open_note_in,
  type EditorViewMode,
  type TypedPane,
} from "../../../helpers/editor_mode_harness";
import { deferred } from "../../../helpers/guarded_note_disk";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

beforeEach(() => {
  vi.spyOn(toast, "info");
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function full_edit(from: string, new_text: string): LintTextEdit[] {
  const lines = from.split("\n");
  return [
    {
      start_line: 1,
      start_column: 1,
      end_line: lines.length,
      end_column: (lines.at(-1)?.length ?? 0) + 1,
      new_text,
    },
  ];
}

// The server formats the text of its last notification, as rumdl does.
function run_linter(ws: NoteWorkspace) {
  const lint = ws.ports.lint;
  let server_text = "";
  let gate: Promise<void> = Promise.resolve();
  const upper = (text: string) => text.toUpperCase();
  lint.open_file = (_vault_id, _path, content) => {
    server_text = content;
    return Promise.resolve();
  };
  lint.update_file = lint.open_file;
  lint.format_file = async () => {
    const text = server_text;
    await gate;
    return full_edit(text, upper(text));
  };
  lint.fix_all = async () => {
    const file = await ws.read("a.md");
    await gate;
    return upper(file);
  };
  ws.stores.lint.set_status("running");
  return {
    hold: () => {
      const { release, released } = deferred();
      gate = released;
      return release;
    },
  };
}

async function linted_note(mode: EditorViewMode) {
  const ws = await open_note_in(mode, "a text\n");
  workspace = ws;
  const linter = run_linter(ws);
  await ws.settle();
  return { ws, linter };
}

function type(ws: NoteWorkspace, pane: TypedPane, text: string) {
  if (pane === "visual") ws.type_in_visual_pane(text);
  else ws.type_in_source_pane(text);
}

async function saved(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.note_request_save);
  return ws.read("a.md");
}

describe.each(TYPED_PANES)("%s, %s pane", (mode, pane) => {
  it("Format File formats the text typed directly before it", async () => {
    const { ws } = await linted_note(mode);
    type(ws, pane, "typed ");

    await ws.run(ACTION_IDS.lint_format_file);

    expect(await saved(ws)).toBe("TYPED A TEXT\n");
  });

  it("Format File keeps the text typed while it runs", async () => {
    const { ws, linter } = await linted_note(mode);
    const release = linter.hold();
    const formatted = ws.run(ACTION_IDS.lint_format_file);
    await ws.settle();
    type(ws, pane, "typed ");
    release();
    await formatted;

    expect(await saved(ws)).toBe("typed a text\n");
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it("Fix All keeps the text typed while it runs", async () => {
    const { ws, linter } = await linted_note(mode);
    const release = linter.hold();
    const fixed = ws.run(ACTION_IDS.lint_fix_all);
    await ws.settle();
    type(ws, pane, "typed ");
    release();
    await fixed;

    expect(await saved(ws)).toBe("typed a text\n");
  });

  it("Fix All does not replace unsaved text", async () => {
    const { ws } = await linted_note(mode);
    type(ws, pane, "typed ");

    await ws.run(ACTION_IDS.lint_fix_all);

    expect(await saved(ws)).toBe("typed a text\n");
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it("Fix All changes a saved note", async () => {
    const { ws } = await linted_note(mode);

    await ws.run(ACTION_IDS.lint_fix_all);

    expect(await saved(ws)).toBe("A TEXT\n");
  });

  it("Add Frontmatter keeps the text typed directly before it", async () => {
    const { ws } = await linted_note(mode);
    type(ws, pane, "typed ");

    await ws.run(ACTION_IDS.note_add_frontmatter);

    const text = await saved(ws);
    expect(text).toMatch(/^---\n[\s\S]*\n---\n/);
    expect(text).toContain("typed a text\n");
  });

  it("format on save writes the text typed directly before the save", async () => {
    const { ws } = await linted_note(mode);
    ws.stores.ui.set_editor_settings({
      ...ws.stores.ui.editor_settings,
      lint_format_on_save: true,
    });
    type(ws, pane, "typed ");
    await ws.settle();

    expect(await saved(ws)).toBe("TYPED A TEXT\n");
  });
});

describe("a formatter result for a note that left the editor", () => {
  it.each([ACTION_IDS.lint_format_file, ACTION_IDS.lint_fix_all])(
    "%s does not go to the next note",
    async (action_id) => {
      const { ws, linter } = await linted_note("visual mode");
      const release = linter.hold();
      const running = ws.run(action_id);
      await ws.settle();
      await ws.run(ACTION_IDS.note_create);
      release();
      await running;
      await ws.settle();

      expect(ws.visual_text()).not.toContain("A TEXT");
    },
  );
});
