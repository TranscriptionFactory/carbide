import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { register_bases_actions } from "$lib/features/bases/application/bases_actions";
import { BasesService } from "$lib/features/bases/application/bases_service";
import type { BasesPort, SavedViewInfo } from "$lib/features/bases/ports";
import { NoteService } from "$lib/features/note/application/note_service";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import type { AssetsPort } from "$lib/features/note/ports";
import { register_query_actions } from "$lib/features/query/application/query_actions";
import { QueryService } from "$lib/features/query/application/query_service";
import type { SavedQueryPort } from "$lib/features/query/ports";
import { toast } from "$lib/shared/ui/toast";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";
import { create_test_vault } from "../helpers/test_fixtures";

vi.mock("$lib/shared/ui/toast", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const VIEW: SavedViewInfo = {
  name: "Open tasks",
  path: ".carbide/bases/open-tasks.json",
};
const QUERY = {
  path: "urgent.query",
  name: "urgent",
  mtime_ms: 1,
  size_bytes: 1,
};

function setup() {
  const stores = create_app_stores();
  const vault = create_test_vault();
  stores.vault.set_vault(vault);
  const notes_port = create_mock_notes_port();
  const disk = new Set([VIEW.path, QUERY.path]);
  const move_to_trash = vi.fn((vault_id: typeof vault.id, path: string) => {
    if (!disk.delete(path)) {
      return Promise.reject(new Error(`cannot delete ${path}: no such file`));
    }
    const trash_id = `trash-${path}`;
    notes_port._mock_trash.set(trash_id, {
      vault_id,
      path,
      is_dir: false,
      notes: [],
      folders: [],
    });
    return Promise.resolve({ trash_id });
  });
  const restore = notes_port.restore_trashed_entry.bind(notes_port);
  notes_port.restore_trashed_entry = async (vault_id, trash_id) => {
    const restored = await restore(vault_id, trash_id);
    disk.add(restored.path);
    return restored;
  };

  const bases = new BasesService(
    {
      list_views: () => Promise.resolve(disk.has(VIEW.path) ? [VIEW] : []),
      delete_view: move_to_trash,
    } as unknown as BasesPort,
    stores.bases,
  );
  const query = new QueryService(
    {} as never,
    stores.query,
    stores.vault,
    {
      list: () => Promise.resolve(disk.has(QUERY.path) ? [QUERY] : []),
      move_to_trash,
    } as unknown as SavedQueryPort,
    stores.op,
  );
  const note = new NoteService(
    notes_port,
    create_mock_index_port(),
    {} as AssetsPort,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    {} as never,
    () => 1,
  );
  const registry = new ActionRegistry();
  const input = {
    registry,
    stores,
    services: { note },
  } as unknown as ActionRegistrationInput;
  register_note_actions(input);
  register_bases_actions(
    registry,
    bases,
    stores.bases,
    stores.vault,
    stores.ui,
    stores.tab,
    input,
  );
  register_query_actions(registry, query, stores.ui, input);
  stores.bases.saved_views = [VIEW];
  stores.query.set_saved_queries([QUERY]);
  return { stores, registry, disk, move_to_trash };
}

const CASES = [
  {
    kind: "view",
    action: ACTION_IDS.bases_delete_view,
    path: VIEW.path,
    label: "Open tasks",
    listed: ({ stores }: ReturnType<typeof setup>) =>
      stores.bases.saved_views.map((view) => view.path),
  },
  {
    kind: "query",
    action: ACTION_IDS.query_delete_saved,
    path: QUERY.path,
    label: "urgent",
    listed: ({ stores }: ReturnType<typeof setup>) =>
      stores.query.saved_queries.map((query) => query.path),
  },
];

describe.each(CASES)("delete of a saved $kind", (saved) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("leaves the list and offers Undo, which brings it back", async () => {
    const ctx = setup();

    await ctx.registry.execute(saved.action, saved.path);

    expect(ctx.disk.has(saved.path)).toBe(false);
    expect(saved.listed(ctx)).toEqual([]);
    const [message, options] = vi.mocked(toast).mock.calls.at(-1) ?? [];
    expect(message).toBe(`Deleted ${saved.label}`);
    const { action } = options as unknown as {
      action: { label: string; onClick: () => void };
    };
    expect(action.label).toBe("Undo");

    action.onClick();

    await vi.waitFor(() => {
      expect(saved.listed(ctx)).toEqual([saved.path]);
    });
    expect(ctx.disk.has(saved.path)).toBe(true);
    expect(toast.success).toHaveBeenCalledWith(`Restored ${saved.label}`);
  });

  it("closes the tab that shows its file, and Undo opens the tab again", async () => {
    const ctx = setup();
    ctx.stores.tab.open_document_tab(saved.path, "file", "code");

    await ctx.registry.execute(saved.action, saved.path);
    expect(ctx.stores.tab.tabs).toEqual([]);

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);
    expect(ctx.stores.tab.tabs.map((tab) => tab.id)).toEqual([saved.path]);
  });

  it("says why it stays when the move to the trash fails", async () => {
    const ctx = setup();
    ctx.move_to_trash.mockRejectedValueOnce(new Error("permission denied"));

    await ctx.registry.execute(saved.action, saved.path);

    expect(toast.error).toHaveBeenCalledWith(
      `Couldn't delete ${saved.label}`,
      expect.objectContaining({
        description: expect.stringContaining("permission denied") as string,
      }),
    );
    expect(toast).not.toHaveBeenCalled();
    expect(saved.listed(ctx)).toEqual([saved.path]);
  });

  it("leaves the list when its file is gone already", async () => {
    const ctx = setup();
    ctx.disk.delete(saved.path);

    await ctx.registry.execute(saved.action, saved.path);

    expect(saved.listed(ctx)).toEqual([]);
  });
});
