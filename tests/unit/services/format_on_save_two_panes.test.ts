/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import type { EditorPort } from "$lib/features/editor/ports";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { NoteService } from "$lib/features/note/application/note_service";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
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
const BEFORE = "intro\n\n- one\n- two\n\nend\n";

afterEach(() => {
  document.body.innerHTML = "";
});

async function open_pane(port: EditorPort, vault_store: VaultStore) {
  const editor_store = new EditorStore();
  const editor = new EditorService(
    port,
    vault_store,
    editor_store,
    new OpStore(),
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
    },
  );
  const note = create_open_note_state(
    { ...create_test_note("note", "note"), id: path, path },
    BEFORE,
  );
  editor_store.set_open_note(note);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await editor.mount({ root, note });
  const view = () => {
    const live = editor.get_editor_view();
    if (!live) throw new Error("note.md: no editor view");
    return live;
  };
  return {
    editor,
    editor_store,
    type_after: (text: string, typed: string) => {
      const at = pos_of(view(), text) + text.length;
      view().dispatch(view().state.tr.insertText(typed, at));
    },
    text: () => editor.flush()?.markdown,
    stored_text: () => editor_store.open_note?.markdown,
    is_dirty: () => editor_store.open_note?.is_dirty,
  };
}

async function open_two_panes(format: (markdown: string) => string) {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const port = create_prosemirror_editor_port();
  const first = await open_pane(port, vault_store);
  const second = await open_pane(port, vault_store);
  const notes_port = create_mock_notes_port();
  const save_from = (pane: typeof first) =>
    new NoteService(
      notes_port,
      create_mock_index_port(),
      {} as never,
      vault_store,
      new NotesStore(),
      pane.editor_store,
      new OpStore(),
      pane.editor,
      () => 1,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        format: (_path, markdown) =>
          Promise.resolve(as_markdown_text(format(markdown))),
      },
    ).save_note(null, true);
  return {
    first,
    second,
    notes_port,
    save_from,
    writes: () => notes_port._calls.write_note.map((call) => call.markdown),
  };
}

describe("format on save with the note open in two panes", () => {
  it.each<[string, (markdown: string) => string]>([
    ["list marker", (text) => text.replace(/^- /gm, "* ")],
    ["blank lines", (text) => text.replace("\n\nend", "\n\n\nend")],
    [
      "list marker and text",
      (text) => text.replace(/^- /gm, "* ").replace("end", "The end"),
    ],
  ])(
    "leaves both panes clean with the text of the file (%s)",
    async (_name, format) => {
      const app = await open_two_panes(format);
      app.first.type_after("intro", " more");
      const formatted = format(BEFORE.replace("intro", "intro more"));

      expect((await app.save_from(app.first)).status).toBe("saved");

      expect(app.writes()).toEqual([formatted]);
      for (const pane of [app.first, app.second]) {
        expect(pane.is_dirty()).toBe(false);
        expect(pane.text()).toBe(formatted);
        expect(pane.stored_text()).toBe(formatted);
      }
    },
  );

  it("does the same when the second pane saves", async () => {
    const app = await open_two_panes((text) => text.replace(/^- /gm, "* "));
    app.first.type_after("intro", " more");
    app.first.text();
    app.second.text();

    await app.save_from(app.second);

    expect(app.first.is_dirty()).toBe(false);
    expect(app.first.text()).toBe(app.writes()[0]);
    expect(app.second.is_dirty()).toBe(false);
  });

  it("an edit after the save makes both panes dirty with one text", async () => {
    const app = await open_two_panes((text) => text.replace(/^- /gm, "* "));
    app.first.type_after("intro", " more");
    await app.save_from(app.first);

    app.second.type_after("end", " new");

    expect(app.second.text()).toContain("end new");
    expect(app.first.text()).toBe(app.second.text());
    expect(app.first.is_dirty()).toBe(true);
    expect(app.second.is_dirty()).toBe(true);
  });

  it("text typed during the write stays, and both panes stay dirty", async () => {
    const app = await open_two_panes((text) => text.replace(/^- /gm, "* "));
    app.first.type_after("intro", " more");
    const write = app.notes_port.write_and_index_note.bind(app.notes_port);
    app.notes_port.write_and_index_note = (...args) => {
      app.second.type_after("end", " late");
      return write(...args);
    };

    await app.save_from(app.first);

    for (const pane of [app.first, app.second]) {
      expect(pane.text()).toContain("end late");
      expect(pane.is_dirty()).toBe(true);
    }
  });

  it("a pending edit of the source editor in the second pane stays", async () => {
    const app = await open_two_panes((text) => text.replace(/^- /gm, "* "));
    app.first.type_after("intro", " more");
    app.first.text();
    app.second.text();
    const store = app.second.editor_store;
    const typed = "intro more\n\n- one\n- two\n\nend source\n";
    let pending = true;
    store.set_editor_mode("source");
    store.set_source_content_getter(() => typed);
    store.set_source_pending_flush(() => {
      if (!pending) return false;
      pending = false;
      store.set_markdown(path, as_markdown_text(typed));
      return true;
    });

    await app.save_from(app.first);

    expect(app.second.text()).toBe(typed);
    expect(app.second.is_dirty()).toBe(true);
  });
});
