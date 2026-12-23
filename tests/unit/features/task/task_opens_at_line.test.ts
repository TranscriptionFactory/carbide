/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);
import TaskListItem from "$lib/features/task/ui/task_list_item.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { Task } from "$lib/features/task/types";
import { md_offset_from_line_character } from "$lib/features/editor/adapters/lsp_plugin_utils";
import { create_note_open_harness } from "../../helpers/note_open_harness";
import { render_with_app_context } from "../../helpers/render_with_app_context";
import { create_test_vault } from "../../helpers/test_fixtures";

const MARKDOWN = "---\ntitle: Home\n---\n\n# Home\n\n- [ ] Pay rent\n";
// Rust numbers the lines of a file from 1 (`tasks/service.rs`).
const LINE_NUMBER = MARKDOWN.split("\n").indexOf("- [ ] Pay rent") + 1;

const task: Task = {
  id: `home.md:${String(LINE_NUMBER)}`,
  path: "home.md",
  text: "Pay rent",
  status: "todo",
  due_date: null,
  line_number: LINE_NUMBER,
  section: null,
};

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

describe("a click on a task", () => {
  it.each(["Pay rent", "home.md"])(
    "on %j opens the note at the line of the task",
    async (label) => {
      const { registry, stores, services } = create_note_open_harness();
      stores.vault.set_vault(create_test_vault());
      const view = render_with_app_context(TaskListItem, {
        app_context: {
          services: { task: {} },
          action_registry: registry,
        } as never,
        props: { task },
      });
      cleanup = () => {
        view.cleanup();
      };
      const button = [...view.target.querySelectorAll("button")].find(
        (element) => element.textContent.trim() === label,
      );
      button?.click();

      await vi.waitFor(() => {
        expect(services.editor.scroll_to_line).toHaveBeenCalledTimes(1);
      });
      expect(stores.editor.open_note?.meta.path).toBe("home.md");
      const line: unknown = services.editor.scroll_to_line.mock.calls[0]?.[0];
      const offset = md_offset_from_line_character(MARKDOWN, Number(line), 0);
      expect(MARKDOWN.slice(offset)).toBe("- [ ] Pay rent\n");
    },
  );

  it("on the status box does not open the note", () => {
    const execute = vi.fn();
    const updateTaskStatus = vi.fn().mockResolvedValue(undefined);
    const view = render_with_app_context(TaskListItem, {
      app_context: {
        services: { task: { updateTaskStatus } },
        action_registry: { execute },
      } as never,
      props: { task },
    });
    cleanup = () => {
      view.cleanup();
    };
    view.target.querySelector("button")?.click();
    expect(updateTaskStatus).toHaveBeenCalledWith(
      "home.md",
      LINE_NUMBER,
      "doing",
    );
    expect(execute).not.toHaveBeenCalledWith(
      ACTION_IDS.note_open,
      expect.anything(),
    );
  });
});
