/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redo, undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_app_actions } from "$lib/app/orchestration/app_actions";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { DiagnosticsStore } from "$lib/features/diagnostics";
import { register_lint_actions } from "$lib/features/lint/application/lint_actions";
import { LintStore } from "$lib/features/lint/state/lint_store.svelte";
import { MetadataService } from "$lib/features/metadata/application/metadata_service";
import { MetadataStore } from "$lib/features/metadata/state/metadata_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

// The history joins changes that are less than 500 ms apart.
function pause() {
  vi.setSystemTime(Date.now() + 1000);
}

const path = as_note_path("note.md");

let unmount: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  unmount?.();
  unmount = null;
  document.body.innerHTML = "";
});

async function open(markdown: string) {
  const editor_store = new EditorStore();
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const editor = new EditorService(
    create_prosemirror_editor_port(),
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
    markdown,
  );
  editor_store.set_open_note(note);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await editor.mount({ root, note });
  unmount = () => {
    editor.unmount();
  };

  const registry = new ActionRegistry();
  register_app_actions({
    registry,
    stores: { editor: editor_store, ui: new UIStore(), vault: vault_store },
    services: { editor },
    default_mount_config: {},
  } as never);
  const metadata = new MetadataService(
    new MetadataStore(),
    editor_store,
    editor,
    {} as never,
    new NotesStore(),
  );

  const view = () => {
    const live = editor.get_editor_view();
    if (!live) throw new Error("note.md: no editor view");
    return live;
  };
  const toggle_mode = () => registry.execute(ACTION_IDS.editor_toggle_mode);
  const text = () => editor.flush()?.markdown;

  return {
    editor,
    editor_store,
    metadata,
    registry,
    view,
    toggle_mode,
    text,
    write_source: (change: (markdown: string) => string) => {
      const current = editor_store.open_note?.markdown ?? "";
      editor_store.set_markdown(path, as_markdown_text(change(current)));
    },
    type_at_end: (typed: string) => {
      pause();
      const { state } = view();
      let end = 0;
      state.doc.descendants((node, pos) => {
        if (node.isText) end = pos + node.nodeSize;
      });
      view().dispatch(state.tr.insertText(typed, end));
    },
    undo_once: () => {
      undo(view().state, view().dispatch);
      return text();
    },
    redo_once: () => {
      redo(view().state, view().dispatch);
      return text();
    },
    undo_all: () => {
      while (undo(view().state, view().dispatch));
      return text();
    },
    redo_all: () => {
      while (redo(view().state, view().dispatch));
      return text();
    },
  };
}

type OpenEditor = Awaited<ReturnType<typeof open>>;

const PROPERTIES = [
  ["status", "todo"],
  ["author", "Ann"],
  ["area", "work"],
] as const;

function add_properties(app: OpenEditor, count: number) {
  for (const [key, value] of PROPERTIES.slice(0, count)) {
    pause();
    app.metadata.add_property(key, value);
  }
}

const SOURCE_TEXT = "\nfirst paragraph\n\nsecond paragraph\n";

describe("undo after a source edit", () => {
  it.each([1, 2, 3])(
    "takes back the source text alone, then each of %i added properties",
    async (count) => {
      const app = await open("hello\n");
      add_properties(app, count);
      const with_properties = serialize_markdown(
        parse_markdown(app.text() ?? ""),
      );
      await app.toggle_mode();
      app.write_source((markdown) => markdown + SOURCE_TEXT);
      await app.toggle_mode();
      const expected = app.text();
      expect(expected).toContain("first paragraph\n\nsecond paragraph");
      expect(expected).toContain("status: todo");

      expect(app.undo_once()).toBe(with_properties);
      expect(app.redo_once()).toBe(expected);
      expect(app.undo_all()).toBe("hello\n");
      expect(app.redo_all()).toBe(expected);
    },
  );

  it.each([1, 2, 3])(
    "does not redo an old document after %i undone properties",
    async (count) => {
      const app = await open("hello\n");
      add_properties(app, count);
      expect(app.undo_all()).toBe("hello\n");
      await app.toggle_mode();
      app.write_source((markdown) => markdown + SOURCE_TEXT);
      await app.toggle_mode();
      const expected = `hello\n${SOURCE_TEXT}`;

      expect(app.redo_all()).toBe(expected);
      expect(app.undo_all()).toBe("hello\n");
    },
  );

  it("puts a removed property back only after the source edit is undone", async () => {
    const app = await open("---\nstatus: todo\n---\n\nhello\n");
    app.metadata.remove_property("status");
    const without_property = app.text();
    await app.toggle_mode();
    app.write_source(() => "---\nauthor: Ann\n---\n\nhello there\n");
    await app.toggle_mode();

    expect(app.undo_once()).toBe(without_property);
    expect(app.undo_once()).toBe("---\nstatus: todo\n---\n\nhello\n");
  });

  it("keeps source text when the property was added in source mode", async () => {
    const app = await open("hello\n");
    await app.toggle_mode();
    app.write_source((markdown) => markdown + SOURCE_TEXT);
    app.metadata.add_property("status", "todo");
    await app.toggle_mode();
    const expected = app.text();
    expect(expected).toContain("second paragraph");
    expect(expected).toContain("status: todo");

    expect(app.undo_all()).toBe(expected);
    expect(app.redo_all()).toBe(expected);
  });

  it("keeps source text when a lint fix ran in source mode", async () => {
    const app = await open("hello\n");
    const lint_store = new LintStore();
    lint_store.set_status("running");
    const diagnostics_store = new DiagnosticsStore();
    diagnostics_store.set_active_file(path);
    register_lint_actions({
      registry: app.registry,
      editor_store: app.editor_store,
      editor_service: app.editor,
      lint_store,
      diagnostics_store,
      lint_service: {
        fix_all: () => Promise.resolve("hello fixed\n\nsource words\n"),
      },
    } as never);
    await app.toggle_mode();
    app.write_source(() => "hello  fixed\n\nsource words\n");

    await app.registry.execute(ACTION_IDS.lint_fix_all);
    await app.toggle_mode();

    expect(app.text()).toBe("hello fixed\n\nsource words\n");
    expect(app.undo_all()).toBe("hello fixed\n\nsource words\n");
  });

  it("undoes what was typed after the change of mode before the source edit", async () => {
    const app = await open("hello\n");
    add_properties(app, 1);
    await app.toggle_mode();
    app.write_source((markdown) => markdown + SOURCE_TEXT);
    await app.toggle_mode();
    const expected = app.text();
    app.type_at_end(" more");
    expect(app.text()).toContain("second paragraph more");

    expect(app.undo_once()).toBe(expected);
    expect(app.undo_once()).not.toContain("second paragraph");
  });

  it("keeps typing right after the change of mode as its own step", async () => {
    const app = await open("hello\n");
    await app.toggle_mode();
    app.write_source(() => "hello world\n");
    await app.toggle_mode();
    app.view().dispatch(app.view().state.tr.insertText("!", 12));
    expect(app.text()).toBe("hello world!\n");

    expect(app.undo_once()).toBe("hello world\n");
    expect(app.undo_once()).toBe("hello\n");
  });

  it("keeps typing just before the change of mode as its own step", async () => {
    const app = await open("hello\n");
    app.view().dispatch(app.view().state.tr.insertText(" one", 6));
    await app.toggle_mode();
    app.write_source(() => "hello one two\n");
    await app.toggle_mode();

    expect(app.undo_once()).toBe("hello one\n");
    expect(app.undo_once()).toBe("hello\n");
  });

  it("takes back two source edits one at a time", async () => {
    const app = await open("hello\n");
    for (const text of ["hello one\n", "hello one two\n"]) {
      await app.toggle_mode();
      app.write_source(() => text);
      await app.toggle_mode();
    }

    expect(app.undo_once()).toBe("hello one\n");
    expect(app.undo_once()).toBe("hello\n");
    expect(app.redo_all()).toBe("hello one two\n");
  });

  it.each([
    ["the split view", ACTION_IDS.editor_toggle_split_view],
    ["read-only mode", ACTION_IDS.editor_toggle_read_only],
  ])(
    "takes back the source edit after a change to %s",
    async (_name, action) => {
      const app = await open("hello\n");
      app.type_at_end(" one");
      await app.toggle_mode();
      app.write_source(() => "hello one\n\nsource\n");
      await app.registry.execute(action);

      undo(app.view().state, app.view().dispatch);
      expect(app.editor.get_markdown()).toBe("hello one\n");
      undo(app.view().state, app.view().dispatch);
      expect(app.editor.get_markdown()).toBe("hello\n");
    },
  );

  it("takes back a source edit that adds links, a table and a callout", async () => {
    const app = await open("hello\n");
    app.type_at_end(" one");
    const before = app.text();
    await app.toggle_mode();
    app.write_source(
      () =>
        "---\na: b\n---\n\nhello [d](https://d.example/) [[zebra]]\n\n| a | b |\n| --- | --- |\n| c | d |\n\n> [!note] T\n> x\n",
    );
    await app.toggle_mode();
    const after = app.text();
    expect(after).toContain("[[zebra]]");

    expect(app.undo_once()).toBe(before);
    expect(app.redo_once()).toBe(after);
    app.view().state.doc.check();
  });

  it("leaves the note unsaved when a saved source edit is undone", async () => {
    const app = await open("hello\n");
    await app.toggle_mode();
    app.write_source(() => "hello source\n");
    app.editor_store.mark_clean(path);
    app.editor.mark_clean("hello source\n");
    await app.toggle_mode();
    expect(app.editor_store.open_note?.is_dirty).toBe(false);

    expect(app.undo_once()).toBe("hello\n");
    expect(app.editor_store.open_note?.is_dirty).toBe(true);
    expect(app.redo_once()).toBe("hello source\n");
    expect(app.editor_store.open_note?.is_dirty).toBe(false);
  });
});

describe("undo with no source edit", () => {
  it("survives a change to source mode and back", async () => {
    const app = await open("hello\n");
    app.type_at_end(" more");
    const edited = app.text();

    await app.toggle_mode();
    await app.toggle_mode();

    expect(app.undo_all()).toBe("hello\n");
    expect(app.redo_all()).toBe(edited);
  });

  it.each([1, 2, 3])("takes back %i added properties", async (count) => {
    const app = await open("hello\n");
    add_properties(app, count);
    const added = serialize_markdown(parse_markdown(app.text() ?? ""));
    expect(added).toContain("status: todo");

    expect(app.undo_all()).toBe("hello\n");
    expect(app.redo_all()).toBe(added);
  });

  it("of a property keeps the text typed before and after it", async () => {
    const app = await open("hello\n");
    app.type_at_end(" one");
    app.text();
    add_properties(app, 1);
    app.type_at_end(" two");

    undo(app.view().state, app.view().dispatch);
    undo(app.view().state, app.view().dispatch);

    expect(app.text()).toBe("hello one\n");
  });

  it("takes back one property at a time", async () => {
    const app = await open("hello\n");
    add_properties(app, 3);

    undo(app.view().state, app.view().dispatch);

    expect(app.text()).toBe("---\nstatus: todo\nauthor: Ann\n---\n\nhello\n");
  });

  it("of a property keeps a list, a table and a callout below it", async () => {
    const body =
      "- one\n  - two\n\n| a | b |\n| --- | --- |\n| c | d |\n\n> [!note]- T\n> x\n";
    const app = await open(body);
    add_properties(app, 2);
    app.view().state.doc.check();

    expect(app.undo_all()).toBe(body);
  });

  it("keeps the cursor when a property is added", async () => {
    const app = await open("hello world\n");
    const { state, dispatch } = app.view();
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, 6)));

    add_properties(app, 1);

    const { $from } = app.view().state.selection;
    expect($from.parent.textContent).toBe("hello world");
    expect($from.parentOffset).toBe(5);
  });
});
