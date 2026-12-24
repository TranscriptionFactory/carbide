import { make_proposal } from "../helpers/assistant_proposal_fixtures";
import { proposal_path } from "$lib/features/assistant/types/proposal";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { FolderService } from "$lib/features/folder/application/folder_service";
import type { LinkRepairService } from "$lib/features/links";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type {
  MoveConflictPolicy,
  MoveItem,
  MoveItemResult,
} from "$lib/shared/types/filetree";
import { as_note_path } from "$lib/shared/types/ids";
import { toast } from "$lib/shared/ui/toast";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";
import { note_meta } from "../helpers/open_note_rename_harness";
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

function has_prefix(path: string, prefix: string) {
  return path.toLowerCase().startsWith(prefix.toLowerCase());
}

function create_path_set(paths: string[]) {
  const entries = new Set(paths);
  return {
    under: (prefix: string) =>
      [...entries].filter((path) => has_prefix(path, prefix)).sort(),
    remove: (prefix: string) => {
      for (const path of [...entries]) {
        if (has_prefix(path, prefix)) entries.delete(path);
      }
    },
    rename: (old_prefix: string, new_prefix: string) => {
      for (const path of [...entries]) {
        if (!path.startsWith(old_prefix)) continue;
        entries.delete(path);
        entries.add(`${new_prefix}${path.slice(old_prefix.length)}`);
      }
    },
  };
}

function move_folder_on_disk(
  disk: ReturnType<typeof create_path_set>,
  item: MoveItem,
  target_folder: string,
  on_conflict: MoveConflictPolicy,
): MoveItemResult {
  const name = item.path.split("/").pop() ?? item.path;
  const wanted = `${target_folder}/${name}`;
  const is_taken = disk.under(`${wanted}/`).length > 0;
  if (is_taken && on_conflict === "fail") {
    return {
      path: item.path,
      new_path: wanted,
      success: false,
      error: "target already exists",
      target_exists: true,
      replaced_trash_id: null,
    };
  }
  const is_replaced = is_taken && on_conflict === "replace";
  if (is_replaced) disk.remove(`${wanted}/`);
  const new_path =
    is_taken && on_conflict === "keep_both" ? `${wanted}-2` : wanted;
  disk.rename(`${item.path}/`, `${new_path}/`);
  return {
    path: item.path,
    new_path,
    success: true,
    error: null,
    target_exists: false,
    replaced_trash_id: is_replaced ? `trash-${wanted}` : null,
  };
}

function setup(options: {
  vault_paths: string[];
  loaded_notes?: string[];
  root_folders: string[];
  all_folders?: string[];
}) {
  const vault = create_test_vault();
  const vault_store = new VaultStore();
  vault_store.set_vault(vault);
  const notes_store = new NotesStore();
  notes_store.set_notes((options.loaded_notes ?? []).map(note_meta));
  notes_store.set_folder_paths(options.root_folders);

  const disk = create_path_set(options.vault_paths);
  const notes_port = create_mock_notes_port();
  const move_items = vi.fn(
    (...args: Parameters<typeof notes_port.move_items>) =>
      Promise.resolve(
        args[1].map((item) =>
          move_folder_on_disk(disk, item, args[2], args[3]),
        ),
      ),
  );
  notes_port.move_items = move_items;

  const index = create_path_set(options.vault_paths);
  const index_port = create_mock_index_port();
  index_port.list_note_paths_by_prefix = (_vault_id, prefix) =>
    Promise.resolve(index.under(prefix));
  index_port.remove_notes_by_prefix = (_vault_id, prefix) => {
    index.remove(prefix);
    return Promise.resolve();
  };
  index_port.rename_folder_paths = (_vault_id, old_prefix, new_prefix) => {
    index.rename(old_prefix, new_prefix);
    return Promise.resolve();
  };

  const repair_links = vi
    .fn<LinkRepairService["repair_links"]>()
    .mockResolvedValue({ scanned: 1, rewritten: 1, failed: [] });
  const stores = {
    ui: new UIStore(),
    vault: vault_store,
    notes: notes_store,
    editor: new EditorStore(),
    op: new OpStore(),
    tab: new TabStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  const folder = new FolderService(
    notes_port,
    index_port,
    vault_store,
    notes_store,
    stores.editor,
    stores.tab,
    stores.op,
    () => 1,
    { repair_links } as unknown as LinkRepairService,
  );
  const registry = new ActionRegistry();
  const on_paths_moved = vi.fn();
  const repair_boards_after_moves = vi.fn();
  register_folder_actions({
    registry,
    stores,
    on_paths_moved,
    repair_boards_after_moves,
    services: {
      folder,
      note: {
        secondary_open_note: () => null,
        list_all_folders: () => Promise.resolve(options.all_folders ?? []),
      },
    },
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never);

  return {
    registry,
    stores,
    index_port,
    index,
    on_paths_moved,
    repair_boards_after_moves,
    move_items,
    repairs: () =>
      repair_links.mock.calls.map(([, path_map]) =>
        Object.fromEntries(path_map),
      ),
    move: (paths: string[], target_folder: string) =>
      registry.execute(ACTION_IDS.filetree_move_items, {
        items: paths.map((path) => ({ path, is_folder: true })),
        target_folder,
        overwrite: false,
      }),
  };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("move of a folder that the tree did not load", () => {
  it("repairs the links of each note in a closed folder", async () => {
    const ctx = setup({
      vault_paths: ["out.md", "colla/incolla.md", "dest/lcolla.md"],
      loaded_notes: ["out.md"],
      root_folders: ["colla", "dest"],
    });

    await ctx.move(["colla"], "dest");

    expect(ctx.repairs()).toEqual([
      { "colla/incolla.md": "dest/colla/incolla.md" },
    ]);
    expect(ctx.stores.op.get("links.repair").status).toBe("success");
    expect(ctx.index.under("")).toEqual([
      "dest/colla/incolla.md",
      "dest/lcolla.md",
      "out.md",
    ]);
  });

  it("repairs the notes that a partly loaded folder does not show", async () => {
    const ctx = setup({
      vault_paths: ["work/a.md", "work/b.md", "work/deep/er/c.md"],
      loaded_notes: ["work/a.md"],
      root_folders: ["dest", "work", "work/deep"],
    });

    await ctx.move(["work"], "dest");

    expect(ctx.repairs()).toEqual([
      {
        "work/a.md": "dest/work/a.md",
        "work/b.md": "dest/work/b.md",
        "work/deep/er/c.md": "dest/work/deep/er/c.md",
      },
    ]);
  });

  it("repairs only the moved folder when a sibling has a similar name", async () => {
    const ctx = setup({
      vault_paths: ["top/sub/a.md", "top/sub-2/b.md", "top/Sub/c.md"],
      root_folders: ["dest", "top"],
    });

    await ctx.move(["top/sub"], "dest");

    expect(ctx.repairs()).toEqual([{ "top/sub/a.md": "dest/sub/a.md" }]);
  });

  it("repairs two closed folders with one map", async () => {
    const ctx = setup({
      vault_paths: ["one/a.md", "two/b.md"],
      root_folders: ["dest", "one", "two"],
    });

    await ctx.move(["one", "two"], "dest");

    expect(ctx.repairs()).toEqual([
      { "one/a.md": "dest/one/a.md", "two/b.md": "dest/two/b.md" },
    ]);
  });

  it("repairs the links again when Undo moves the folder back", async () => {
    const ctx = setup({
      vault_paths: ["top/sub/a.md"],
      root_folders: ["dest", "top"],
    });
    await ctx.move(["top/sub"], "dest");
    const undo = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
      action: { onClick: () => void };
    };

    undo.action.onClick();

    await vi.waitFor(() => {
      expect(ctx.repairs()).toEqual([
        { "top/sub/a.md": "dest/sub/a.md" },
        { "dest/sub/a.md": "top/sub/a.md" },
      ]);
    });
  });

  it("moves nothing when the index cannot list the notes", async () => {
    const ctx = setup({
      vault_paths: ["colla/incolla.md"],
      root_folders: ["colla", "dest"],
    });
    ctx.index_port.list_note_paths_by_prefix = () =>
      Promise.reject(new Error("index locked"));

    await ctx.move(["colla"], "dest");

    expect(ctx.move_items).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Couldn't move the items",
    );
  });

  it("moves the open tabs, starred items and recent notes of a closed folder", async () => {
    const ctx = setup({
      vault_paths: ["colla/a.md", "colla/deep/b.md"],
      root_folders: ["colla", "dest"],
    });
    ctx.stores.tab.open_tab(as_note_path("colla/a.md"), "a");
    ctx.stores.tab.open_tab(as_note_path("colla/deep/b.md"), "b", "secondary");
    ctx.stores.notes.set_starred_paths(["colla", "colla/deep/b.md"]);
    ctx.stores.notes.set_recent_notes([note_meta("colla/a.md")]);

    await ctx.move(["colla"], "dest");

    expect(
      ctx.stores.tab.tabs.map((tab) => tab.kind === "note" && tab.note_path),
    ).toEqual(["dest/colla/a.md", "dest/colla/deep/b.md"]);
    expect(ctx.stores.notes.starred_paths.toSorted()).toEqual([
      "dest/colla",
      "dest/colla/deep/b.md",
    ]);
    expect(ctx.stores.notes.recent_notes.map((note) => note.path)).toEqual([
      "dest/colla/a.md",
    ]);
  });
});

describe("conflict choice for closed folders", () => {
  async function open_conflict() {
    const ctx = setup({
      vault_paths: ["docs/new.md", "free/f.md", "dest/docs/old.md"],
      root_folders: ["dest", "docs", "free"],
    });
    await ctx.move(["docs", "free"], "dest");
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(true);
    expect(ctx.repairs()).toEqual([{ "free/f.md": "dest/free/f.md" }]);
    return ctx;
  }

  it("Replace repairs the moved notes and not the replaced notes", async () => {
    const ctx = await open_conflict();

    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.repairs().slice(1)).toEqual([
      { "docs/new.md": "dest/docs/new.md" },
    ]);
    expect(ctx.index.under("")).toEqual(["dest/docs/new.md", "dest/free/f.md"]);
  });

  it("Keep both repairs to the new name of the folder", async () => {
    const ctx = await open_conflict();

    await ctx.registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts);

    expect(ctx.repairs().slice(1)).toEqual([
      { "docs/new.md": "dest/docs-2/new.md" },
    ]);
  });

  it("Skip repairs nothing for the folder that stays", async () => {
    const ctx = await open_conflict();

    await ctx.registry.execute(ACTION_IDS.filetree_skip_move_conflicts);

    expect(ctx.repairs()).toHaveLength(1);
    expect(ctx.index.under("docs/")).toEqual(["docs/new.md"]);
  });
});

describe("pending proposals of the notes in a moved closed folder", () => {
  const on_note = (note_path: string) =>
    make_proposal({ id: note_path, target: { kind: "note", note_path } });
  const paths = (ctx: ReturnType<typeof setup>) =>
    ctx.stores.assistant_proposals.proposals.map((proposal) =>
      proposal_path(proposal.target),
    );

  it("follow the move and its Undo", async () => {
    const ctx = setup({
      vault_paths: ["top/sub/a.md", "top/sub/deep/b.md", "top/sub-2/c.md"],
      root_folders: ["dest", "top"],
    });
    ctx.stores.assistant_proposals.add_many(
      ["top/sub/a.md", "top/sub/deep/b.md", "top/sub-2/c.md"].map(on_note),
    );

    await ctx.move(["top/sub"], "dest");

    expect(paths(ctx)).toEqual([
      "dest/sub/a.md",
      "dest/sub/deep/b.md",
      "top/sub-2/c.md",
    ]);

    const undo = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
      action: { onClick: () => void };
    };
    undo.action.onClick();

    await vi.waitFor(() => {
      expect(paths(ctx)).toEqual([
        "top/sub/a.md",
        "top/sub/deep/b.md",
        "top/sub-2/c.md",
      ]);
    });
  });

  it("follow to the new name with Keep both, and stay with Skip", async () => {
    const ctx = setup({
      vault_paths: ["docs/new.md", "dest/docs/old.md"],
      root_folders: ["dest", "docs"],
    });
    ctx.stores.assistant_proposals.add(on_note("docs/new.md"));
    ctx.stores.notes.set_folder_paths(["dest", "dest/docs", "docs"]);

    await ctx.move(["docs"], "dest");
    expect(paths(ctx)).toEqual(["docs/new.md"]);

    await ctx.registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts);
    expect(paths(ctx)).toEqual(["dest/docs-2/new.md"]);
  });

  it("follow with Replace, and the replaced note keeps its own in the Undo entry", async () => {
    const ctx = setup({
      vault_paths: ["docs/new.md", "dest/docs/new.md"],
      root_folders: ["dest", "docs"],
    });
    ctx.stores.assistant_proposals.add_many([
      on_note("docs/new.md"),
      on_note("dest/docs/new.md"),
    ]);
    ctx.stores.notes.set_folder_paths(["dest", "dest/docs", "docs"]);
    await ctx.move(["docs"], "dest");

    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(paths(ctx)).toEqual(["dest/docs/new.md", "dest/docs/new.md"]);
    expect(ctx.stores.notes.deleted_items[0]?.proposal_ids).toEqual([
      "dest/docs/new.md",
    ]);
    expect(
      ctx.stores.assistant_proposals.proposals.map((p) => p.stale_reason),
    ).toEqual([undefined, "missing"]);
  });

  it("leave the proposal of an earlier note at the path out of the Undo entry of Replace", async () => {
    const ctx = setup({
      vault_paths: ["docs/new.md", "dest/docs/new.md"],
      root_folders: ["dest", "docs"],
    });
    ctx.stores.assistant_proposals.add(on_note("dest/docs/new.md"));
    ctx.stores.assistant_proposals.set_stale("dest/docs/new.md", "missing");
    ctx.stores.notes.set_folder_paths(["dest", "dest/docs", "docs"]);
    await ctx.move(["docs"], "dest");

    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.stores.notes.deleted_items[0]?.proposal_ids).toEqual([]);
  });
});

describe("the chat scopes after a move", () => {
  it("get the new path of the closed folder, and the old path after Undo", async () => {
    const ctx = setup({
      vault_paths: ["top/sub/a.md"],
      root_folders: ["dest", "top"],
    });

    await ctx.move(["top/sub"], "dest");
    expect(ctx.on_paths_moved.mock.calls).toEqual([
      [[{ from: "top/sub", to: "dest/sub" }], undefined],
    ]);

    const undo = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
      action: { onClick: () => void };
    };
    undo.action.onClick();
    await vi.waitFor(() => {
      expect(ctx.on_paths_moved.mock.calls[1]).toEqual([
        [{ from: "dest/sub", to: "top/sub" }],
        undefined,
      ]);
    });
  });
});

describe("the open files and the boards after a move", () => {
  function run_undo() {
    const undo = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
      action: { onClick: () => void };
    };
    undo.action.onClick();
  }

  it("follow the closed folder, and follow it back after Undo", async () => {
    const ctx = setup({
      vault_paths: ["top/sub/a.md"],
      root_folders: ["dest", "top"],
    });
    ctx.stores.tab.open_document_tab("top/sub/p.pdf", "p.pdf", "pdf");

    await ctx.move(["top/sub"], "dest");
    expect(ctx.repair_boards_after_moves.mock.calls).toEqual([
      [[{ from: "top/sub", to: "dest/sub" }]],
    ]);
    expect(ctx.stores.tab.active_tab_id).toBe("dest/sub/p.pdf");

    run_undo();
    await vi.waitFor(() => {
      expect(ctx.repair_boards_after_moves.mock.calls[1]).toEqual([
        [{ from: "dest/sub", to: "top/sub" }],
      ]);
    });
    expect(ctx.stores.tab.active_tab_id).toBe("top/sub/p.pdf");
  });

  it("follow two folders in one call", async () => {
    const ctx = setup({
      vault_paths: ["a/1.md", "b/2.md"],
      root_folders: ["a", "b", "dest"],
    });

    await ctx.move(["a", "b"], "dest");

    expect(ctx.repair_boards_after_moves.mock.calls).toEqual([
      [
        [
          { from: "a", to: "dest/a" },
          { from: "b", to: "dest/b" },
        ],
      ],
    ]);
  });
});

describe("the recent notes after a move of a note that is not loaded", () => {
  it("get the new path and keep their place", async () => {
    const ctx = setup({ vault_paths: [], root_folders: ["dest", "top"] });
    for (const path of ["top/a.md", "top/b.md"]) {
      ctx.stores.notes.add_recent_note(note_meta(path));
    }

    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items: [{ path: "top/a.md", is_folder: false }],
      target_folder: "dest",
      overwrite: false,
    });

    expect(
      ctx.stores.notes.recent_notes.map(({ id, path, name }) => ({
        id,
        path,
        name,
      })),
    ).toEqual([
      { id: "top/b.md", path: "top/b.md", name: "b" },
      { id: "dest/a.md", path: "dest/a.md", name: "a" },
    ]);
  });
});

describe("the move dialog", () => {
  const VAULT = {
    vault_paths: ["top/sub/a.md", "a/b/c/x.md"],
    root_folders: ["top", "a"],
    all_folders: ["a", "a/b", "a/b/c", "top", "top/sub"],
  };

  async function open_dialog(ctx: ReturnType<typeof setup>, items: MoveItem[]) {
    await ctx.registry.execute(ACTION_IDS.filetree_request_move, items);
    await vi.waitFor(() => {
      expect(ctx.stores.notes.folder_paths).toEqual(VAULT.all_folders);
    });
  }
  const choose = (ctx: ReturnType<typeof setup>, folder: string) =>
    ctx.registry.execute(ACTION_IDS.filetree_update_move_target, folder);
  const confirm = (ctx: ReturnType<typeof setup>) =>
    ctx.registry.execute(ACTION_IDS.filetree_confirm_move);

  it("moves the items into a folder that the tree did not load, with one Undo", async () => {
    const ctx = setup(VAULT);
    await open_dialog(ctx, [
      { path: "top/sub", is_folder: true },
      { path: "top/n.md", is_folder: false },
    ]);

    await choose(ctx, "a/b/c");
    await confirm(ctx);

    expect(ctx.stores.ui.move_items_dialog.open).toBe(false);
    expect(ctx.move_items.mock.calls.map((call) => call.slice(1))).toEqual([
      [
        [
          { path: "top/sub", is_folder: true },
          { path: "top/n.md", is_folder: false },
        ],
        "a/b/c",
        "fail",
      ],
    ]);
    expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe("Moved 2 items to c");
  });

  it("does not move to a folder that does not exist", async () => {
    const ctx = setup(VAULT);
    await open_dialog(ctx, [{ path: "top/sub", is_folder: true }]);

    await choose(ctx, "a/bb");
    await confirm(ctx);

    expect(ctx.stores.ui.move_items_dialog.open).toBe(true);
    expect(ctx.move_items).not.toHaveBeenCalled();
  });

  it("leaves out the items that are in the folder already", async () => {
    const ctx = setup(VAULT);
    await open_dialog(ctx, [
      { path: "a/y.md", is_folder: false },
      { path: "top/n.md", is_folder: false },
    ]);

    await choose(ctx, "a");
    await confirm(ctx);

    expect(ctx.move_items.mock.calls[0]?.[1]).toEqual([
      { path: "top/n.md", is_folder: false },
    ]);
  });

  it("takes the open file for the command of the palette", async () => {
    const ctx = setup(VAULT);
    ctx.stores.tab.open_document_tab("top/p.pdf", "p.pdf", "pdf");

    await ctx.registry.execute(ACTION_IDS.filetree_request_move);

    expect(ctx.stores.ui.move_items_dialog).toMatchObject({
      open: true,
      items: [{ path: "top/p.pdf", is_folder: false }],
    });
  });

  it("does not open for a draft or with no open file", async () => {
    const ctx = setup(VAULT);
    await ctx.registry.execute(ACTION_IDS.filetree_request_move);
    ctx.stores.tab.open_tab(as_note_path("draft:1:Untitled-1"), "Untitled-1");
    await ctx.registry.execute(ACTION_IDS.filetree_request_move);

    expect(ctx.stores.ui.move_items_dialog.open).toBe(false);
  });
});
