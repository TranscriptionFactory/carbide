import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { NoteService } from "$lib/features/note/application/note_service";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import type { AssetsPort } from "$lib/features/note/ports";
import { as_note_path, type VaultId } from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";
import { toast } from "$lib/shared/ui/toast";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";
import { create_test_note, create_test_vault } from "../helpers/test_fixtures";

vi.mock("$lib/shared/ui/toast", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

function note_at(path: string): NoteMeta {
  const name = path.slice(0, -3).split("/").at(-1) ?? path;
  return {
    ...create_test_note(name, name),
    ...{ id: as_note_path(path) },
    path: as_note_path(path),
  };
}

function setup() {
  const stores = create_app_stores();
  const vault = create_test_vault();
  stores.vault.set_vault(vault);
  const port = create_mock_notes_port();
  const index_port = create_mock_index_port();
  const reconcile = vi.fn().mockResolvedValue(undefined);
  const note = new NoteService(
    port,
    index_port,
    {} as AssetsPort,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    {} as never,
    () => 1,
  );
  const registry = new ActionRegistry();
  const list_views = vi.fn();
  const list_queries = vi.fn();
  for (const [id, execute] of [
    [ACTION_IDS.bases_list_views, list_views],
    [ACTION_IDS.query_list_saved, list_queries],
  ] as const) {
    registry.register({ id, label: id, execute });
  }
  register_note_actions({
    registry,
    stores,
    services: { note },
    workspace_reconcile: reconcile,
  } as unknown as ActionRegistrationInput);

  const add_trash = (
    trash_id: string,
    path: string,
    options: { is_copy?: boolean } = {},
  ) =>
    port._mock_trash.set(trash_id, {
      vault_id: vault.id,
      path,
      is_dir: false,
      notes: path.endsWith(".md") ? [note_at(path)] : [],
      folders: [],
      ...options,
    });
  const listed = () =>
    stores.notes.trashed_entries.map((entry) => entry.trash_id);
  const vault_paths = () =>
    (port._mock_notes.get(vault.id) ?? []).map((entry) => entry.path);
  return {
    stores,
    vault,
    port,
    index_port,
    registry,
    reconcile,
    list_views,
    list_queries,
    add_trash,
    listed,
    vault_paths,
  };
}

describe("the Recently Deleted dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens with the entries that are on disk, also after a restart", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "docs/alpha.md");

    await ctx.registry.execute(ACTION_IDS.trash_open);

    expect(ctx.stores.ui.trash_dialog.open).toBe(true);
    expect(ctx.listed()).toEqual(["t1"]);
    expect(ctx.stores.op.get("note.trash_list").status).toBe("success");
  });

  it("keeps the reason when the list cannot be read", async () => {
    const ctx = setup();
    vi.spyOn(ctx.port, "list_trash").mockRejectedValue(new Error("no access"));

    await ctx.registry.execute(ACTION_IDS.trash_open);

    expect(ctx.stores.op.get("note.trash_list").error).toContain("no access");
  });

  it("does not show the entries of a vault that the user left", async () => {
    const ctx = setup();
    const list_trash = ctx.port.list_trash.bind(ctx.port);
    ctx.add_trash("t1", "docs/alpha.md");
    vi.spyOn(ctx.port, "list_trash").mockImplementation((vault_id) => {
      ctx.stores.vault.set_vault(create_test_vault({ id: "other" as VaultId }));
      return list_trash(vault_id);
    });

    await ctx.registry.execute(ACTION_IDS.trash_open);

    expect(ctx.listed()).toEqual([]);
    expect(ctx.stores.op.is_pending("note.trash_list")).toBe(false);
  });

  it("closes and forgets its entries when another vault opens", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "docs/alpha.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);

    ctx.stores.ui.reset_for_new_vault();
    ctx.stores.notes.reset();

    expect(ctx.stores.ui.trash_dialog.open).toBe(false);
    expect(ctx.listed()).toEqual([]);
  });
});

describe("restore from the Recently Deleted dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("puts back a note that Undo no longer knows, and shows it in the tree", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "docs/alpha.md");
    ctx.add_trash("t2", "docs/beta.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_restore, "t1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(ctx.vault_paths()).toEqual(["docs/alpha.md"]);
    expect(ctx.listed()).toEqual(["t2"]);
    expect(ctx.reconcile).toHaveBeenCalledWith({ refresh_tree: true });
    expect(ctx.index_port._calls.sync_index_paths).toEqual([
      {
        vault_id: ctx.vault.id,
        changed_paths: ["docs/alpha.md"],
        removed_paths: [],
      },
    ]);
    expect(toast.success).toHaveBeenCalledWith("Restored alpha");
  });

  it("puts an old text beside the present note", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "alpha.md", { is_copy: true });
    ctx.port._mock_notes.set(ctx.vault.id, [note_at("alpha.md")]);
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_restore, "t1");

    expect(ctx.vault_paths()).toEqual(["alpha.md", "alpha-2.md"]);
    expect(toast.success).toHaveBeenCalledWith(
      "Restored as alpha-2 because alpha already exists",
    );
  });

  it("uses the Undo entry of the same item, so that Undo does not offer it again", async () => {
    const ctx = setup();
    const alpha = note_at("alpha.md");
    ctx.port._mock_notes.set(ctx.vault.id, [alpha]);
    ctx.stores.notes.set_notes([alpha]);
    ctx.stores.notes.set_starred_paths(["alpha.md"]);
    await ctx.registry.execute(ACTION_IDS.note_request_delete, alpha);
    await ctx.registry.execute(ACTION_IDS.trash_open);
    const [trash_id] = ctx.listed();

    await ctx.registry.execute(ACTION_IDS.trash_restore, trash_id);

    expect(ctx.stores.notes.deleted_items).toEqual([]);
    expect(ctx.stores.notes.starred_paths).toEqual([as_note_path("alpha.md")]);
  });

  it("keeps the entry in the list when the restore fails", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "docs/alpha.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);
    vi.spyOn(ctx.port, "restore_trashed_entry").mockRejectedValue(
      new Error("disk full"),
    );

    await ctx.registry.execute(ACTION_IDS.trash_restore, "t1");

    expect(ctx.listed()).toEqual(["t1"]);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't restore alpha",
      expect.objectContaining({
        description: expect.stringContaining("disk full") as string,
      }),
    );
  });

  it.each([
    [".carbide/bases/open-tasks.json", "list_views"],
    ["urgent.query", "list_queries"],
  ] as const)("lists %s again", async (path, refreshed) => {
    const ctx = setup();
    ctx.add_trash("t1", path);
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_restore, "t1");

    expect(ctx[refreshed]).toHaveBeenCalledTimes(1);
  });
});

describe("delete for good", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const request = { trash_ids: ["t1", "t2"], label: "2 earlier versions" };

  it("asks first, and Cancel deletes nothing", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "alpha.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_request_delete, request);
    expect(ctx.stores.ui.trash_dialog.pending_delete).toEqual(request);
    await ctx.registry.execute(ACTION_IDS.trash_cancel_delete);

    expect(ctx.stores.ui.trash_dialog).toEqual({
      open: true,
      pending_delete: null,
    });
    expect(ctx.port._calls.delete_trashed_entries).toEqual([]);
  });

  it("deletes the entries of the question and no other", async () => {
    const ctx = setup();
    for (const id of ["t1", "t2", "t3"]) ctx.add_trash(id, "alpha.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_request_delete, request);
    await ctx.registry.execute(ACTION_IDS.trash_confirm_delete);

    expect([...ctx.port._mock_trash.keys()]).toEqual(["t3"]);
    expect(ctx.listed()).toEqual(["t3"]);
    expect(ctx.stores.ui.trash_dialog).toEqual({
      open: true,
      pending_delete: null,
    });
  });

  it("removes the Undo entry of the item", async () => {
    const ctx = setup();
    const alpha = note_at("alpha.md");
    ctx.port._mock_notes.set(ctx.vault.id, [alpha]);
    ctx.stores.notes.set_notes([alpha]);
    await ctx.registry.execute(ACTION_IDS.note_request_delete, alpha);
    await ctx.registry.execute(ACTION_IDS.trash_open);

    await ctx.registry.execute(ACTION_IDS.trash_request_delete, {
      trash_ids: ctx.listed(),
      label: "alpha",
    });
    await ctx.registry.execute(ACTION_IDS.trash_confirm_delete);

    expect(ctx.stores.notes.deleted_items).toEqual([]);
  });

  it("says why an entry stays", async () => {
    const ctx = setup();
    ctx.add_trash("t1", "alpha.md");
    await ctx.registry.execute(ACTION_IDS.trash_open);
    vi.spyOn(ctx.port, "delete_trashed_entries").mockRejectedValue(
      new Error("no access"),
    );

    await ctx.registry.execute(ACTION_IDS.trash_request_delete, {
      trash_ids: ["t1"],
      label: "alpha",
    });
    await ctx.registry.execute(ACTION_IDS.trash_confirm_delete);

    expect(ctx.listed()).toEqual(["t1"]);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't delete alpha",
      expect.objectContaining({
        description: expect.stringContaining("no access") as string,
      }),
    );
  });
});
