/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { create_paste_event } from "$lib/features/editor/adapters/paste_event";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";
import { start_typed_session } from "../helpers/typed_editor_session";

type Surface = {
  view: EditorView;
  markdown: () => string;
  paste: (text: string) => void;
  close: () => void;
};

const NOTE = "one two three\n";

function paste_key(view: EditorView) {
  return (text: string) => {
    view.dom.dispatchEvent(create_paste_event({ text, html: "" }));
  };
}

async function main_pane(): Promise<Surface> {
  const { view, markdown, destroy } = await start_typed_session(NOTE);
  return { view, markdown, paste: paste_key(view), close: destroy };
}

async function menu(): Promise<Surface> {
  const { view, session, markdown, destroy } = await start_typed_session(NOTE);
  return {
    view,
    markdown,
    paste: (text) => session.paste_payload?.({ text, html: "" }),
    close: destroy,
  };
}

async function side_pane(): Promise<Surface> {
  const vault = new VaultStore();
  vault.set_vault(create_test_vault());
  const manager = new SecondaryEditorManager(
    create_prosemirror_editor_port(),
    vault,
    new OpStore(),
    new TabStore(),
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
    },
  );
  const root = document.body.appendChild(document.createElement("div"));
  await manager.mount(
    create_open_note_state(create_test_note("side", "side"), NOTE),
    root,
  );
  const view = manager.get_editor()?.get_editor_view();
  if (!view) throw new Error("side: no editor view");
  return {
    view,
    markdown: () => manager.get_editor()?.get_markdown() ?? "",
    paste: paste_key(view),
    close: () => {
      manager.destroy();
    },
  };
}

let surface: Surface | null = null;

beforeEach(() => {
  vi.stubGlobal("navigator", {
    platform: "Linux",
    userAgent: "",
    clipboard: { readText: () => Promise.reject(new Error("read denied")) },
  });
});

afterEach(() => {
  surface?.close();
  surface = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe.each([
  ["the paste key", main_pane],
  ["the menu", menu],
  ["the paste key in the side pane", side_pane],
])("text pasted with %s", (_name, open) => {
  it.each([
    ["plain words", "new", "one new three\n"],
    ["three lines", "alpha\nbeta\ngamma", "one alpha\nbeta\ngamma three\n"],
    [
      "three lines with Windows line ends",
      "alpha\r\nbeta\r\ngamma",
      "one alpha\nbeta\ngamma three\n",
    ],
    ["a URL", "https://d.example/a", "one [two](https://d.example/a) three\n"],
  ])("on a selection: %s", async (_case, text, expected) => {
    surface = await open();
    const { state, dispatch } = surface.view;
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, 5, 8)));

    surface.paste(text);

    expect(surface.markdown()).toBe(expected);
  });
});
