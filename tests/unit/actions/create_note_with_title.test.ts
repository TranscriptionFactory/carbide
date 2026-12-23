import { describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_untitled_open_note } from "$lib/features/note";
import { extract_metadata } from "$lib/features/metadata";
import {
  create_note_open_harness,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({ toast: { error: vi.fn() } }));

function harness() {
  const h = create_note_open_harness();
  h.stores.vault.set_vault(make_vault("vault1", "/vaults/v1", "vault"));
  Object.assign(h.services.note, {
    reset_save_operation: vi.fn(),
    list_all_folders: vi.fn().mockResolvedValue([]),
  });
  h.services.note.create_new_note.mockImplementation(
    (
      open_titles: string[],
      template?: string,
      folder?: string,
      title?: string,
    ) => {
      h.stores.editor.set_open_note(
        create_untitled_open_note({
          open_titles,
          now_ms: 1000,
          ...(template !== undefined && { template }),
          ...(folder !== undefined && { folder }),
          ...(title !== undefined && { title }),
        }),
      );
    },
  );
  const create_and_save = async (payload?: unknown) => {
    await h.registry.execute(ACTION_IDS.note_create, payload);
    await h.registry.execute(ACTION_IDS.note_request_save);
    return {
      title: h.stores.editor.open_note?.meta.title,
      markdown: String(h.stores.editor.open_note?.markdown),
      save_path: h.stores.ui.save_note_dialog.new_path,
    };
  };
  return { ...h, create_and_save };
}

describe("a new note with a typed title", () => {
  it.each([
    ["Garden plan", "Garden plan.md"],
    ["a/b", "a-b.md"],
    ["C# notes", "C- notes.md"],
    ["What now?", "What now-.md"],
    ['5" disk', "5- disk.md"],
    ["back\\slash", "back-slash.md"],
    ["release 1.2", "release 1.2.md"],
    ["100%d", "100%d.md"],
    [".hidden", "_hidden.md"],
  ])("keeps the title %j and saves as %s", async (title, file_name) => {
    const saved = await harness().create_and_save({ title });
    expect(saved.title).toBe(title);
    expect(saved.save_path).toBe(file_name);
    const property = extract_metadata(saved.markdown).properties.find(
      ({ key }) => key === "title",
    );
    expect(property?.value).toBe(title);
  });

  it("goes to the given folder", async () => {
    const h = harness();
    h.stores.notes.set_folder_paths(["Work"]);
    const saved = await h.create_and_save({ title: "a/b", folder: "Work" });
    expect(saved.save_path).toBe("Work/a-b.md");
  });

  it("is an untitled note when the title has only spaces", async () => {
    const saved = await harness().create_and_save({ title: "   " });
    expect(saved.title).toBe("Untitled-1");
    expect(saved.save_path).toBe("Untitled-1.md");
  });
});

describe("a new note without a title", () => {
  it.each([undefined, "Work"])("does not change for %j", async (folder) => {
    const h = harness();
    h.stores.notes.set_folder_paths(["Work"]);
    const saved = await h.create_and_save(folder);
    expect(saved.title).toBe("Untitled-1");
    expect(saved.save_path).toBe(`${folder ? "Work/" : ""}Untitled-1.md`);
  });

  it("saves a name template as before", async () => {
    const h = harness();
    h.stores.ui.set_editor_settings({
      ...h.stores.ui.editor_settings,
      default_note_name_template: "log/entry",
    });
    expect((await h.create_and_save()).save_path).toBe("log-entry.md");
  });
});
