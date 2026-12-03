/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorPort } from "$lib/features/editor/ports";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import {
  EditorService,
  type EditorServiceCallbacks,
} from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";
import { text_end } from "../helpers/shared_note_sessions";

const NOTE_PATH = "shared.md";

function create_open_note(markdown: string): OpenNoteState {
  const path = as_note_path(NOTE_PATH);
  return create_open_note_state(
    { ...create_test_note("shared", "shared"), id: path, path },
    markdown,
  );
}

const callbacks: EditorServiceCallbacks = {
  on_internal_link_click: vi.fn(),
  on_external_link_click: vi.fn(),
  on_image_paste_requested: vi.fn(),
  on_file_drop_requested: vi.fn(),
};

async function mount_pane(port: EditorPort, markdown: string) {
  const editor_store = new EditorStore();
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const service = new EditorService(
    port,
    vault_store,
    editor_store,
    new OpStore(),
    callbacks,
  );
  const note = create_open_note(markdown);
  editor_store.set_open_note(note);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await service.mount({ root, note });
  const view = service.get_editor_view();
  if (!view) throw new Error("pane has no editor view");
  return { service, editor_store, view };
}

// Stands in for the CodeMirror surface: its text, and a debounced store sync
// that has not fired yet while `pending` is true.
function attach_fake_source_editor(editor_store: EditorStore, text: string) {
  const source = { text, pending: false };
  editor_store.set_editor_mode("source");
  editor_store.set_source_content_getter(() => source.text);
  editor_store.set_source_pending_flush(() => {
    if (!source.pending) return false;
    source.pending = false;
    publish(editor_store, source.text);
    return true;
  });
  return source;
}

function publish(editor_store: EditorStore, markdown: string) {
  const note = editor_store.open_note;
  if (note) editor_store.set_markdown(note.meta.id, as_markdown_text(markdown));
}

describe("source and visual panes on one note", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("flushes a pending source edit into the visual pane before that pane takes input", async () => {
    const port = create_prosemirror_editor_port();
    const primary = await mount_pane(port, "alpha\n");
    const secondary = await mount_pane(port, "alpha\n");
    const source = attach_fake_source_editor(primary.editor_store, "alpha\n");

    source.text = "alpha from-source\n";
    source.pending = true;
    secondary.view.dom.dispatchEvent(new FocusEvent("focus"));
    secondary.view.dispatch(
      secondary.view.state.tr.insertText("from-visual ", 1),
    );

    expect(source.pending).toBe(false);
    expect(secondary.service.flush()?.markdown).toBe(
      "from-visual alpha from-source\n",
    );
    expect(
      primary.service.get_editor_view()?.state.doc.eq(secondary.view.state.doc),
    ).toBe(true);
  });

  it("flushes the visual pane's pending serialization before the source editor takes input", async () => {
    const port = create_prosemirror_editor_port();
    const primary = await mount_pane(port, "alpha\n");
    const secondary = await mount_pane(port, "alpha\n");
    attach_fake_source_editor(primary.editor_store, "alpha\n");

    secondary.view.dispatch(
      secondary.view.state.tr.insertText(" from-visual", 6),
    );
    expect(primary.editor_store.open_note?.markdown).toBe("alpha\n");

    primary.service.flush_shared_document();

    expect(primary.editor_store.open_note?.markdown).toBe(
      "alpha from-visual\n",
    );
  });

  it("does not let a stale store snapshot revert a remote edit on flush", async () => {
    const port = create_prosemirror_editor_port();
    const primary = await mount_pane(port, "alpha\n");
    const secondary = await mount_pane(port, "alpha\n");
    attach_fake_source_editor(primary.editor_store, "alpha\n");

    secondary.view.dispatch(
      secondary.view.state.tr.insertText(" kept", text_end(secondary.view)),
    );
    secondary.view.dom.dispatchEvent(new FocusEvent("focus"));

    expect(secondary.service.flush()?.markdown).toBe("alpha kept\n");
  });

  it("catches a trailing source-mode doc up before a second pane adopts it", async () => {
    const port = create_prosemirror_editor_port();
    const primary = await mount_pane(port, "alpha\n");
    const source = attach_fake_source_editor(primary.editor_store, "alpha\n");
    source.text = "alpha typed in source\n";
    publish(primary.editor_store, source.text);

    const secondary = await mount_pane(port, "alpha\n");

    expect(secondary.service.flush()?.markdown).toBe("alpha typed in source\n");
    expect(primary.service.is_document_shared()).toBe(true);
  });

  it("reports an unshared note as unshared", async () => {
    const port = create_prosemirror_editor_port();
    const primary = await mount_pane(port, "alpha\n");

    expect(primary.service.is_document_shared()).toBe(false);
  });
});
