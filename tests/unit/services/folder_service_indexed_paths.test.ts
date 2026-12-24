import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { FolderService } from "$lib/features/folder/application/folder_service";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { as_note_path, as_vault_id } from "$lib/shared/types/ids";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";
import { create_test_vault } from "../helpers/test_fixtures";

function setup() {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const notes_store = new NotesStore();
  const index_port = create_mock_index_port();
  const service = new FolderService(
    create_mock_notes_port(),
    index_port,
    vault_store,
    notes_store,
    new EditorStore(),
    new TabStore(),
    new OpStore(),
    () => 1,
  );
  return { service, notes_store, index_port, vault_store };
}

describe("load_indexed_paths", () => {
  it("lists the files of the full vault and no linked note", async () => {
    const { service, notes_store, index_port } = setup();
    index_port.list_note_paths_by_prefix = vi
      .fn()
      .mockResolvedValue(["@linked/zotero/x.md", "a/b.md", "a/p.pdf"]);

    await service.load_indexed_paths();

    expect(index_port.list_note_paths_by_prefix).toHaveBeenCalledWith(
      "vault-1",
      "",
    );
    expect(notes_store.indexed_paths).toEqual(["a/b.md", "a/p.pdf"]);
  });

  it("does not give the files of one vault to the next vault", async () => {
    const { service, notes_store, index_port, vault_store } = setup();
    index_port.list_note_paths_by_prefix = () => {
      vault_store.set_vault(create_test_vault({ id: as_vault_id("other") }));
      return Promise.resolve(["secret.md"]);
    };

    await service.load_indexed_paths();

    expect(notes_store.indexed_paths).toEqual([]);
  });

  it("keeps the list when the index cannot be read", async () => {
    const { service, notes_store, index_port } = setup();
    notes_store.set_indexed_paths(["a.md"]);
    index_port.list_note_paths_by_prefix = () =>
      Promise.reject(new Error("index is busy"));

    await service.load_indexed_paths();

    expect(notes_store.indexed_paths).toEqual(["a.md"]);
  });
});

it("the indexed paths follow a delete and a rename in the app", () => {
  const { notes_store } = setup();
  notes_store.set_indexed_paths(["a/1.md", "a/2.md", "ab/3.md", "c/4.md"]);

  notes_store.remove_note(as_note_path("a/1.md"));
  notes_store.rename_folder("a", "z");
  notes_store.rename_note(as_note_path("ab/3.md"), as_note_path("ab/5.md"));
  notes_store.remove_folder("c");

  expect(notes_store.indexed_paths).toEqual(["z/2.md", "ab/5.md"]);
});
