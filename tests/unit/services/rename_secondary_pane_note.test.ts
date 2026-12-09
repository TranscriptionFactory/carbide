/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import { flushSync } from "svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  TabStore,
  pane_tab_id,
} from "$lib/features/tab/state/tab_store.svelte";
import { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import { resolve_tab_dirty_sync } from "$lib/reactors/tab_dirty_sync.reactor.svelte";
import {
  OLD_PATH,
  RENAME_FLOWS,
  create_rename_services,
  create_vault_fixture,
  editor_callbacks,
  open_note,
} from "../helpers/open_note_rename_harness";

const managers: SecondaryEditorManager[] = [];

async function setup() {
  const fixture = create_vault_fixture();
  const tab_store = new TabStore();
  tab_store.open_tab(OLD_PATH, "old");
  tab_store.open_tab(OLD_PATH, "old", "secondary");

  const secondary = new SecondaryEditorManager(
    create_prosemirror_editor_port(),
    fixture.vault_store,
    new OpStore(),
    tab_store,
    editor_callbacks,
  );
  managers.push(secondary);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await secondary.mount(open_note(OLD_PATH, "alpha\n"), root);
  flushSync();

  const primary_store = new EditorStore();
  primary_store.set_open_note(open_note("other.md", "other\n"));
  const primary_service = new EditorService(
    create_prosemirror_editor_port(),
    fixture.vault_store,
    primary_store,
    new OpStore(),
    editor_callbacks,
  );
  const services = create_rename_services({
    fixture,
    editor_store: primary_store,
    editor_service: primary_service,
    tab_store,
    secondary_editor_manager: secondary,
  });
  return { fixture, tab_store, secondary, services };
}

function type_in_secondary(secondary: SecondaryEditorManager, text: string) {
  const view = secondary.get_editor()?.get_editor_view();
  if (!view) throw new Error("secondary editor has no view");
  view.dispatch(view.state.tr.insertText(text, 1));
}

describe("re-pathing the note shown in the secondary pane", () => {
  afterEach(() => {
    for (const manager of managers.splice(0)) manager.destroy();
    document.body.innerHTML = "";
  });

  describe.each(RENAME_FLOWS)("$name", (flow) => {
    it("moves the secondary store to the new path", async () => {
      const { secondary, services } = await setup();

      await flow.run(services);
      flushSync();

      expect(secondary.get_open_note()?.meta.path).toBe(flow.new_path);
    });

    it("keeps the secondary tab's dirty sync after the rename", async () => {
      const { tab_store, secondary, services } = await setup();

      await flow.run(services);
      flushSync();
      type_in_secondary(secondary, "X");
      secondary.get_editor()?.flush();

      const target = resolve_tab_dirty_sync(
        secondary.get_open_note(),
        tab_store.secondary_tab,
      );
      expect(target).toEqual({
        tab_id: pane_tab_id("secondary", flow.new_path),
        is_dirty: true,
      });
    });

    it("writes a secondary save to the new path", async () => {
      const { fixture, secondary, services } = await setup();

      await flow.run(services);
      flushSync();
      type_in_secondary(secondary, "X");
      const result = await services.note_service.save_note(
        null,
        false,
        "secondary",
      );

      expect(result.status).toBe("saved");
      const last_write = fixture.notes_port._calls.write_note.at(-1);
      expect(last_write?.note_id).toBe(flow.new_path);
      expect(last_write?.markdown).toContain("Xalpha");
    });
  });
});
