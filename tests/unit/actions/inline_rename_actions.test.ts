import { describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

const NOTE_PATH = as_note_path("docs/beta.md");

function note_meta() {
  return {
    id: NOTE_PATH,
    path: NOTE_PATH,
    name: "beta",
    title: "beta",
    blurb: "",
    mtime_ms: 1,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function setup() {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());
  stores.notes.set_notes([note_meta()]);

  const services = {
    note: {
      rename_note: vi.fn().mockResolvedValue({ status: "renamed" }),
      reset_rename_operation: vi.fn(),
      secondary_open_note: vi.fn().mockReturnValue(null),
    },
    folder: {
      rename_folder: vi.fn().mockResolvedValue({ status: "success" }),
      apply_folder_rename: vi.fn(),
      rename_folder_index: vi.fn().mockResolvedValue(undefined),
      reset_rename_operation: vi.fn(),
    },
  };
  const input = {
    registry,
    stores,
    services,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never;
  registry.register({
    id: ACTION_IDS.canvas_repair_refs,
    label: "stub",
    execute: vi.fn(),
  });
  register_note_actions(input);
  register_folder_actions(input);
  return { registry, stores, services };
}

async function start(
  registry: ActionRegistry,
  kind: "note" | "folder",
  path: string,
  draft: string,
) {
  await registry.execute(ACTION_IDS.file_start_inline_rename, kind, path, "x");
  await registry.execute(ACTION_IDS.file_update_inline_rename, draft);
}

const TYPED_NAMES = [
  ["gamma", "docs/gamma.md"],
  ["gamma.md", "docs/gamma.md"],
  ["gamma.MD", "docs/gamma.md"],
  ["gamma.md.md", "docs/gamma.md.md"],
  ["v1.2", "docs/v1.2.md"],
] as const;

describe("a typed .md at the end of a new note name", () => {
  it.each(TYPED_NAMES)(
    "is the extension in the file tree: %s",
    async (typed, path) => {
      const { registry, services } = setup();
      await start(registry, "note", NOTE_PATH, typed);
      await registry.execute(ACTION_IDS.note_commit_inline_rename);

      expect(services.note.rename_note).toHaveBeenCalledWith(
        expect.objectContaining({ path: NOTE_PATH }),
        path,
        false,
      );
    },
  );

  it.each(TYPED_NAMES)(
    "is the extension in the rename dialog: %s",
    async (typed, path) => {
      const { registry, services } = setup();
      await registry.execute(ACTION_IDS.note_request_rename, note_meta());
      await registry.execute(ACTION_IDS.note_update_rename_name, typed);
      await registry.execute(ACTION_IDS.note_confirm_rename);

      expect(services.note.rename_note).toHaveBeenCalledWith(
        expect.objectContaining({ path: NOTE_PATH }),
        path,
        false,
      );
    },
  );

  it.each(["beta", "beta.md"])(
    "closes the field of the file tree when the name stays: %s",
    async (typed) => {
      const { registry, stores, services } = setup();
      await start(registry, "note", NOTE_PATH, typed);
      await registry.execute(ACTION_IDS.note_commit_inline_rename);

      expect(services.note.rename_note).not.toHaveBeenCalled();
      expect(stores.ui.inline_rename).toBeNull();
    },
  );

  it("closes the rename dialog when the name stays", async () => {
    const { registry, stores, services } = setup();
    await registry.execute(ACTION_IDS.note_request_rename, note_meta());
    await registry.execute(ACTION_IDS.note_update_rename_name, "beta.md");
    await registry.execute(ACTION_IDS.note_confirm_rename);

    expect(services.note.rename_note).not.toHaveBeenCalled();
    expect(stores.ui.rename_note_dialog.open).toBe(false);
  });
});

describe("inline rename of a note", () => {
  it("renames through the note service and clears the field", async () => {
    const { registry, stores, services } = setup();
    await start(registry, "note", NOTE_PATH, "gamma");
    await registry.execute(ACTION_IDS.note_commit_inline_rename);

    expect(services.note.rename_note).toHaveBeenCalledWith(
      expect.objectContaining({ path: NOTE_PATH }),
      "docs/gamma.md",
      false,
    );
    expect(stores.ui.inline_rename).toBeNull();
  });

  it("keeps the field open with a reason on a name collision", async () => {
    const { registry, stores, services } = setup();
    services.note.rename_note.mockResolvedValue({ status: "conflict" });
    await start(registry, "note", NOTE_PATH, "gamma");
    await registry.execute(ACTION_IDS.note_commit_inline_rename);

    expect(stores.ui.inline_rename?.error).toMatch(/already exists/);
  });

  it("keeps the field open with the service error on failure", async () => {
    const { registry, stores, services } = setup();
    services.note.rename_note.mockResolvedValue({
      status: "failed",
      error: "disk full",
    });
    await start(registry, "note", NOTE_PATH, "gamma");
    await registry.execute(ACTION_IDS.note_commit_inline_rename);

    expect(stores.ui.inline_rename?.error).toBe("disk full");
  });

  it("rejects a name containing a slash without calling the service", async () => {
    const { registry, stores, services } = setup();
    await start(registry, "note", NOTE_PATH, "a/b");
    await registry.execute(ACTION_IDS.note_commit_inline_rename);

    expect(services.note.rename_note).not.toHaveBeenCalled();
    expect(stores.ui.inline_rename?.error).toMatch(/cannot contain/);
  });

  it("clears the error when the draft changes", async () => {
    const { registry, stores } = setup();
    await start(registry, "note", NOTE_PATH, "a/b");
    await registry.execute(ACTION_IDS.note_commit_inline_rename);
    await registry.execute(ACTION_IDS.file_update_inline_rename, "ab");

    expect(stores.ui.inline_rename?.error).toBeNull();
  });

  it("cancel discards the pending rename", async () => {
    const { registry, stores } = setup();
    await start(registry, "note", NOTE_PATH, "gamma");
    await registry.execute(ACTION_IDS.file_cancel_inline_rename);

    expect(stores.ui.inline_rename).toBeNull();
  });
});

describe("inline rename of a folder", () => {
  it("renames through the folder service and clears the field", async () => {
    const { registry, stores, services } = setup();
    await start(registry, "folder", "docs/old", "fresh");
    await registry.execute(ACTION_IDS.folder_commit_inline_rename);

    expect(services.folder.rename_folder).toHaveBeenCalledWith(
      "docs/old",
      "docs/fresh",
    );
    expect(stores.ui.inline_rename).toBeNull();
    expect(stores.ui.rename_folder_dialog.open).toBe(false);
  });

  it("keeps the field open with the service error on failure", async () => {
    const { registry, stores, services } = setup();
    services.folder.rename_folder.mockResolvedValue({
      status: "failed",
      error: "target exists",
    });
    await start(registry, "folder", "docs/old", "fresh");
    await registry.execute(ACTION_IDS.folder_commit_inline_rename);

    expect(stores.ui.inline_rename?.error).toBe("target exists");
    expect(stores.ui.rename_folder_dialog.open).toBe(false);
  });

  it("rejects an invalid name without calling the service", async () => {
    const { registry, stores, services } = setup();
    await start(registry, "folder", "docs/old", "..");
    await registry.execute(ACTION_IDS.folder_commit_inline_rename);

    expect(services.folder.rename_folder).not.toHaveBeenCalled();
    expect(stores.ui.inline_rename?.error).toBeTruthy();
  });
});
