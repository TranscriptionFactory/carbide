/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { as_note_path } from "$lib/shared/types/ids";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { make_note } from "../helpers/note_open_harness";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

const QUESTION = "Do you want to save before switching vaults?";

let cleanup = () => {};
let stores: ReturnType<typeof create_app_stores>;

beforeEach(() => {
  stub_match_media();
  stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
});

afterEach(async () => {
  cleanup();
  // bits-ui releases its scroll lock on a timer that needs the document.
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function open_tab(title: string, is_dirty: boolean) {
  const tab = stores.tab.open_tab(as_note_path(`${title}.md`), title);
  stores.tab.set_dirty(tab.id, is_dirty);
}

function show_active_note(title: string, is_dirty: boolean) {
  open_tab(title, is_dirty);
  stores.editor.set_open_note({ ...make_note(`${title}.md`), is_dirty });
}

function question(): string {
  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute: vi.fn(() => Promise.resolve()) },
    } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  stores.ui.change_vault = {
    ...stores.ui.change_vault,
    confirm_discard_open: true,
  };
  flushSync();
  const dialog = [
    ...document.querySelectorAll('[role="alertdialog"], [role="dialog"]'),
  ]
    .map((element) => element.textContent.replace(/\s+/g, " "))
    .find((text) => text.includes(QUESTION));
  if (!dialog) throw new Error("the question does not show");
  return dialog;
}

it("names the unsaved tab in the background and not the saved active note", () => {
  open_tab("sl2", true);
  show_active_note("small", false);

  const text = question();

  expect(text).toContain(`"sl2" has unsaved changes. ${QUESTION}`);
  expect(text).not.toContain("small");
});

it("names two unsaved notes", () => {
  open_tab("sl2", true);
  open_tab("large", true);
  show_active_note("small", false);

  expect(question()).toContain(
    `2 files have unsaved changes: "sl2" and "large". ${QUESTION}`,
  );
});

it("gives the number and the first titles of many", () => {
  for (const title of ["a", "b", "c", "d"]) open_tab(title, true);
  show_active_note("e", true);

  expect(question()).toContain(
    `5 files have unsaved changes: "a", "b", "c" and 2 more. ${QUESTION}`,
  );
});

it("counts a note in two panes one time", () => {
  show_active_note("small", true);
  const side = stores.tab.open_tab(
    as_note_path("small.md"),
    "small",
    "secondary",
  );
  stores.tab.set_dirty(side.id, true);

  expect(question()).toContain(`"small" has unsaved changes. ${QUESTION}`);
});

it("names the active note when only the editor knows of the change", () => {
  open_tab("other", false);
  open_tab("small", false);
  stores.editor.set_open_note({ ...make_note("small.md"), is_dirty: true });

  expect(question()).toContain(`"small" has unsaved changes. ${QUESTION}`);
});

it("names an unsaved document", () => {
  const board = stores.tab.open_document_tab("b.canvas", "Board", "canvas");
  stores.tab.set_dirty(board.id, true);

  expect(question()).toContain(`"Board" has unsaved changes. ${QUESTION}`);
});
