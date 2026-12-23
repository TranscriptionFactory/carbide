/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redo, undo } from "prosemirror-history";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { NoteService } from "$lib/features/note/application/note_service";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { register_reference_actions } from "$lib/features/reference/application/reference_actions";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";
import { pos_of } from "../helpers/shared_note_sessions";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

const path = as_note_path("note.md");
const BEFORE = "hello\n\nmiddle\n\nend\n";
const CITED = { id: "smith2020", type: "book", title: "On Things" } as const;

let unmount: (() => void) | null = null;

// The history joins adjacent changes of one moment, so the clock stands still.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  unmount?.();
  unmount = null;
  document.body.innerHTML = "";
});

async function open(split_view = false) {
  const editor_store = new EditorStore();
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const reference_store = new ReferenceStore();
  reference_store.library_items = [CITED];
  const op_store = new OpStore();
  let accept_citation: ((citekey: string) => void) | undefined;
  const port = create_prosemirror_editor_port();
  const editor = new EditorService(
    {
      start_session: (config) => {
        accept_citation = config.events.on_cite_accept;
        return port.start_session(config);
      },
    },
    vault_store,
    editor_store,
    op_store,
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
    },
  );
  Object.assign(editor, { reference_store });
  const note = create_open_note_state(
    { ...create_test_note("note", "note"), id: path, path },
    BEFORE,
  );
  editor_store.set_open_note(note);
  editor_store.set_split_view(split_view);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await editor.mount({ root, note });
  unmount = () => {
    editor.unmount();
  };

  const notes_port = create_mock_notes_port();
  const notes = new NoteService(
    notes_port,
    create_mock_index_port(),
    {} as never,
    vault_store,
    new NotesStore(),
    editor_store,
    op_store,
    editor,
    () => 1,
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      format: (_path, markdown) =>
        Promise.resolve(as_markdown_text(markdown.replace("hello", "Hello"))),
    },
  );
  const registry = new ActionRegistry();
  register_reference_actions({
    registry,
    reference_store,
    editor_service: editor,
    reference_service: { ensure_in_library: () => Promise.resolve(CITED) },
  } as never);

  const view = () => {
    const live = editor.get_editor_view();
    if (!live) throw new Error("note.md: no editor view");
    return live;
  };
  return {
    editor,
    editor_store,
    registry,
    accept_citation: (citekey: string) => accept_citation?.(citekey),
    written: () => notes_port._calls.write_note.at(-1)?.markdown,
    save: () => notes.save_note(null, true),
    type_after: (text: string, typed: string) => {
      const { state } = view();
      const at = pos_of(view(), text) + text.length;
      view().dispatch(state.tr.insertText(typed, at));
    },
    text: () => editor.get_markdown(),
    undo: () => undo(view().state, view().dispatch),
    redo: () => redo(view().state, view().dispatch),
  };
}

describe.each([
  ["visual mode", false],
  ["split view", true],
])("undo in %s", (_mode, split_view) => {
  it.each(["hello", "end"])(
    "takes back the format on save first, then the typing after %s",
    async (place) => {
      const app = await open(split_view);
      app.type_after(place, " more");
      const typed = BEFORE.replace(place, `${place} more`);
      const formatted = typed.replace("hello", "Hello");
      if (split_view) {
        app.editor_store.set_markdown(path, as_markdown_text(app.text()));
      }

      expect((await app.save()).status).toBe("saved");
      expect(app.written()).toBe(formatted);
      expect(app.text()).toBe(formatted);

      app.undo();
      expect(app.text()).toBe(typed);
      app.undo();
      expect(app.text()).toBe(BEFORE);
      expect(app.editor_store.open_note?.is_dirty).toBe(true);
      app.redo();
      app.redo();
      expect(app.text()).toBe(formatted);
    },
  );

  it("takes back an AI output for the full note", async () => {
    const app = await open(split_view);
    app.type_after("end", " more");

    app.editor.apply_ai_output("full_note", "rewritten\n\nend\n", null);
    expect(app.text()).toBe("rewritten\n\nend\n");

    app.undo();
    expect(app.text()).toBe("hello\n\nmiddle\n\nend more\n");
    app.undo();
    expect(app.text()).toBe(BEFORE);
  });
});

describe("undo of an inserted citation", () => {
  it("gives the text back after an insert from the reference panel", async () => {
    const app = await open();
    app.type_after("end", " more");
    const typed = app.text();

    await app.registry.execute("reference.insert_citation", CITED.id);

    expect(app.text()).toContain("citekey: smith2020");
    expect(app.text()).toContain("[@smith2020]");
    expect(app.editor_store.open_note?.markdown).toBe(app.text());
    expect(app.editor_store.open_note?.is_dirty).toBe(true);
    app.undo();
    expect(app.text()).not.toContain("citekey");
    app.undo();
    expect(app.text()).toBe(typed);
    app.undo();
    expect(app.text()).toBe(BEFORE);
  });

  it("gives the text back after an insert from the suggestions", async () => {
    const app = await open();
    app.type_after("end", " [@smith2020]");

    app.accept_citation(CITED.id);

    expect(app.text()).toContain("citekey: smith2020");
    expect(app.editor_store.open_note?.markdown).toBe(app.text());
    app.undo();
    app.undo();
    expect(app.text()).toBe(BEFORE);
  });
});

it("a format on save in source mode does not bring old text back", async () => {
  const app = await open();
  app.type_after("end", " more");
  app.text();
  app.editor_store.set_editor_mode("source");
  app.editor_store.set_markdown(path, as_markdown_text("hello source\n"));
  app.editor_store.set_dirty(path, true);

  await app.save();
  app.editor_store.set_editor_mode("visual");

  expect(app.text()).toBe("Hello source\n");
  expect(app.undo()).toBe(false);
  expect(app.text()).toBe("Hello source\n");
});
