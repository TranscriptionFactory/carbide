/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import { make_note } from "../helpers/note_open_harness";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};

function render_dialogs(recent_paths: string[]) {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  stores.notes.set_recent_notes(
    recent_paths.map((path) => make_note(path).meta),
  );
  const execute = vi.fn().mockResolvedValue(undefined);
  const show = (prepare: () => void) => {
    const view = render_with_app_context(AppShellDialogs, {
      app_context: {
        stores,
        services: {},
        action_registry: { execute },
      } as never,
      props: { hide_choose_vault_button: false } as never,
    });
    cleanup = () => {
      view.cleanup();
    };
    flushSync(prepare);
  };
  return { stores, execute, show };
}

function omnibar_paths() {
  return [
    ...document.querySelectorAll(
      '.Omnibar [role="option"] .Omnibar__item-path',
    ),
  ].map((element) => element.textContent);
}

beforeEach(() => {
  stub_match_media();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  cleanup();
  // bits-ui releases its scroll lock on a timer that needs the document.
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the recent notes of the omnibar", () => {
  function open_omnibar(h: ReturnType<typeof render_dialogs>) {
    h.show(() => {
      h.stores.ui.omnibar = { ...h.stores.ui.omnibar, open: true };
    });
  }

  it("start with the previous note, not with the open note", () => {
    const h = render_dialogs(["now.md", "before.md", "older.md"]);
    h.stores.tab.open_tab(as_note_path("now.md"), "now");
    open_omnibar(h);
    expect(omnibar_paths()).toEqual(["before.md", "older.md"]);
  });

  it("leave out the note of the focused pane only", () => {
    const h = render_dialogs(["side.md", "main.md"]);
    h.stores.tab.open_tab(as_note_path("main.md"), "main");
    h.stores.tab.open_tab(as_note_path("side.md"), "side", "secondary");
    h.stores.tab.set_active_pane("secondary");
    open_omnibar(h);
    expect(omnibar_paths()).toEqual(["main.md"]);
  });

  it("leave out an open document", () => {
    const h = render_dialogs(["paper.pdf", "main.md"]);
    h.stores.tab.open_document_tab("paper.pdf", "paper", "pdf");
    open_omnibar(h);
    expect(omnibar_paths()).toEqual(["main.md"]);
  });

  it("show each note when no tab is open", () => {
    const h = render_dialogs(["now.md", "before.md"]);
    open_omnibar(h);
    expect(omnibar_paths()).toEqual(["now.md", "before.md"]);
  });
});

describe("Open Recent on the vault dashboard", () => {
  function click_open_recent(h: ReturnType<typeof render_dialogs>) {
    h.show(() => {
      h.stores.ui.vault_dashboard = { open: true };
    });
    const button = [...document.querySelectorAll("button")].find((element) =>
      element.textContent.includes("Open Recent"),
    );
    if (!button) throw new Error("Open Recent did not render");
    button.click();
  }

  it("opens the previous note", () => {
    const h = render_dialogs(["now.md", "before.md"]);
    h.stores.tab.open_tab(as_note_path("now.md"), "now");
    click_open_recent(h);
    expect(h.execute).toHaveBeenCalledWith(ACTION_IDS.note_open, "before.md");
  });

  it("opens the omnibar when the open note is the only recent note", () => {
    const h = render_dialogs(["now.md"]);
    h.stores.tab.open_tab(as_note_path("now.md"), "now");
    click_open_recent(h);
    expect(h.execute).toHaveBeenCalledWith(ACTION_IDS.omnibar_open);
    expect(h.execute).not.toHaveBeenCalledWith(
      ACTION_IDS.note_open,
      expect.anything(),
    );
  });
});
