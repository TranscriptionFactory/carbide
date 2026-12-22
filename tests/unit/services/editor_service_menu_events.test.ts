import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { EditorService } from "$lib/features/editor/application/editor_service";
import type {
  EditorSession,
  EditorSessionConfig,
} from "$lib/features/editor/ports";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

async function mount_service(session: Partial<EditorSession>) {
  const configs: EditorSessionConfig[] = [];
  const on_image_menu_action = vi.fn();
  const editor_store = new EditorStore();
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const service = new EditorService(
    {
      start_session: (next) => {
        configs.push(next);
        return Promise.resolve({
          destroy: vi.fn(),
          get_markdown: () => "",
          ...session,
        } as unknown as EditorSession);
      },
    },
    vault_store,
    editor_store,
    new OpStore(),
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
      on_image_menu_action,
    },
  );
  const note = create_open_note_state(create_test_note("note", "note"));
  editor_store.set_open_note(note);
  await service.mount({ root: {} as HTMLDivElement, note });
  return {
    service,
    on_image_menu_action,
    events: () => configs[0]?.events,
  };
}

describe("EditorService menu routes", () => {
  it("forwards an image menu action to the host", async () => {
    const { events, on_image_menu_action } = await mount_service({});

    events()?.on_image_menu_action?.("image.copy_url", "a.png");

    expect(on_image_menu_action).toHaveBeenCalledWith(
      "image.copy_url",
      "a.png",
    );
  });

  it("forwards the text selection calls to the session", async () => {
    const payload = { html: "<b>x</b>", text: "**x**" };
    const selection_at_coords = vi.fn(() => true);
    const delete_selection = vi.fn();
    const { service } = await mount_service({
      selection_at_coords,
      copy_selection_payload: () => payload,
      delete_selection,
    });

    expect(service.selection_at_coords(3, 4)).toBe(true);
    expect(selection_at_coords).toHaveBeenCalledWith(3, 4);
    expect(service.copy_selection_payload()).toEqual(payload);
    service.delete_selection();
    expect(delete_selection).toHaveBeenCalledTimes(1);
  });
});
