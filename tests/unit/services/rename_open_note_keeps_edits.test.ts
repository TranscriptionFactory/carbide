/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import { flushSync } from "svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_markdown_text } from "$lib/shared/types/ids";
import {
  OLD_PATH,
  RENAME_FLOWS,
  create_rename_services,
  create_vault_fixture,
  mount_editor,
  open_note,
  type_text,
  type MountedEditor,
} from "../helpers/open_note_rename_harness";

const mounted: MountedEditor[] = [];

async function setup() {
  const fixture = create_vault_fixture();
  const editor = await mount_editor(
    fixture.vault_store,
    open_note(OLD_PATH, "alpha\n"),
  );
  mounted.push(editor);
  const tab_store = new TabStore();
  tab_store.open_tab(OLD_PATH, "old");
  const services = create_rename_services({
    fixture,
    editor_store: editor.editor_store,
    editor_service: editor.editor_service,
    tab_store,
  });
  return { editor, services };
}

describe("re-pathing the open note in the primary pane", () => {
  afterEach(() => {
    for (const editor of mounted.splice(0)) {
      editor.stop_sync();
      editor.editor_service.unmount();
    }
    document.body.innerHTML = "";
  });

  describe.each(RENAME_FLOWS)("$name", (flow) => {
    it("keeps unsaved text and the dirty flag when the store markdown is stale", async () => {
      const { editor, services } = await setup();
      type_text(editor, "X");

      await flow.run(services);
      flushSync();

      const note = editor.editor_store.open_note;
      expect(note?.meta.path).toBe(flow.new_path);
      expect(note?.is_dirty).toBe(true);
      expect(editor.editor_service.get_live_markdown()).toContain("Xalpha");
    });

    it("keeps unsaved text and the dirty flag when the store markdown is current", async () => {
      const { editor, services } = await setup();
      type_text(editor, "X");
      editor.editor_service.flush();

      await flow.run(services);
      flushSync();

      const note = editor.editor_store.open_note;
      expect(note?.meta.path).toBe(flow.new_path);
      expect(note?.is_dirty).toBe(true);
      expect(editor.editor_service.get_live_markdown()).toContain("Xalpha");
    });

    it("keeps a clean note clean", async () => {
      const { editor, services } = await setup();
      expect(editor.editor_store.open_note?.is_dirty).toBe(false);

      await flow.run(services);
      flushSync();

      const note = editor.editor_store.open_note;
      expect(note?.meta.path).toBe(flow.new_path);
      expect(note?.is_dirty).toBe(false);
      expect(editor.editor_service.get_live_markdown()).toBe("alpha\n");
    });
  });

  it("keeps unsaved source-mode text and the dirty flag on rename", async () => {
    const { editor, services } = await setup();
    const store = editor.editor_store;
    const typed = "alpha typed in source\n";
    store.set_editor_mode("source");
    store.set_source_content_getter(() => typed);
    store.set_markdown(OLD_PATH, as_markdown_text(typed));
    store.set_dirty(OLD_PATH, true);
    flushSync();

    const [note_rename] = RENAME_FLOWS;
    if (!note_rename) throw new Error("missing note rename flow");
    await note_rename.run(services);
    flushSync();

    expect(store.open_note?.meta.path).toBe(note_rename.new_path);
    expect(store.open_note?.is_dirty).toBe(true);
    expect(store.open_note?.markdown).toBe(typed);
  });
});
