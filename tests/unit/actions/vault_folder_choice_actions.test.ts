import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { register_vault_actions } from "$lib/features/vault";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_vault_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const FOLDER = as_vault_path("/home/user/Notes");
const OPENED = {
  status: "opened" as const,
  editor_settings: { ...DEFAULT_EDITOR_SETTINGS },
  opened_from_vault_switch: true,
  root_total_count: 0,
};

function create_harness() {
  const registry = new ActionRegistry();
  const stores = create_app_stores();
  const vault = {
    choose_vault_path: vi
      .fn()
      .mockResolvedValue({ status: "selected", path: FOLDER }),
    is_vault_folder: vi
      .fn()
      .mockResolvedValue({ status: "checked", is_vault: false }),
    change_folder_by_path: vi.fn().mockResolvedValue(OPENED),
    change_vault_by_path: vi.fn().mockResolvedValue(OPENED),
    promote_current_to_vault: vi.fn().mockResolvedValue(OPENED),
    reset_change_operation: vi.fn(),
    answer_link_question: vi.fn(),
  };
  const services = {
    vault,
    editor: { flush: vi.fn() },
    tab: {
      load_tabs: vi.fn().mockResolvedValue(null),
      save_tabs: vi.fn().mockResolvedValue(undefined),
      capture_tabs: vi
        .fn()
        .mockReturnValue({ tabs: [], active_tab_path: null }),
    },
  };
  register_vault_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  registry.register({
    id: ACTION_IDS.git_check_repo,
    label: "Check Git Repo",
    execute: () => {},
  });

  function edit_a_note() {
    const note = create_test_note("draft", "Draft");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);
  }

  return { registry, stores, vault, edit_a_note };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Open Folder on a folder that is not a vault", () => {
  it("asks before it opens the folder", async () => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(ACTION_IDS.vault_choose);

    expect(stores.ui.folder_open_choice).toEqual({ path: FOLDER });
    expect(stores.ui.change_vault.is_loading).toBe(false);
    expect(vault.change_folder_by_path).not.toHaveBeenCalled();
    expect(vault.change_vault_by_path).not.toHaveBeenCalled();
  });

  it("opens it as a vault on Use as a vault", async () => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(ACTION_IDS.vault_choose);
    await registry.execute(ACTION_IDS.vault_use_folder_as_vault);

    expect(vault.change_vault_by_path).toHaveBeenCalledWith(FOLDER);
    expect(vault.change_folder_by_path).not.toHaveBeenCalled();
    expect(stores.ui.folder_open_choice).toBeNull();
  });

  it("opens it in Browse mode on Just browse", async () => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(ACTION_IDS.vault_choose);
    await registry.execute(ACTION_IDS.vault_browse_folder);

    expect(vault.change_folder_by_path).toHaveBeenCalledWith(FOLDER);
    expect(vault.change_vault_by_path).not.toHaveBeenCalled();
    expect(stores.ui.folder_open_choice).toBeNull();
  });

  it("opens nothing on Cancel, also when a button fires late", async () => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(ACTION_IDS.vault_choose);
    await registry.execute(ACTION_IDS.vault_cancel_folder_choice);
    await registry.execute(ACTION_IDS.vault_use_folder_as_vault);

    expect(stores.ui.folder_open_choice).toBeNull();
    expect(vault.change_vault_by_path).not.toHaveBeenCalled();
    expect(vault.change_folder_by_path).not.toHaveBeenCalled();
  });

  it("asks about unsaved changes before the folder picker", async () => {
    const { registry, stores, vault, edit_a_note } = create_harness();
    edit_a_note();
    await registry.execute(ACTION_IDS.vault_choose);
    expect(vault.choose_vault_path).not.toHaveBeenCalled();

    await registry.execute(ACTION_IDS.vault_confirm_discard_change);
    expect(stores.ui.folder_open_choice).toEqual({ path: FOLDER });
  });
});

describe("Open Folder without a question", () => {
  it("opens a folder that is a vault", async () => {
    const { registry, stores, vault } = create_harness();
    vault.is_vault_folder.mockResolvedValue({
      status: "checked",
      is_vault: true,
    });
    await registry.execute(ACTION_IDS.vault_choose);

    expect(vault.is_vault_folder).toHaveBeenCalledWith(FOLDER);
    expect(vault.change_folder_by_path).toHaveBeenCalledWith(FOLDER);
    expect(stores.ui.folder_open_choice).toBeNull();
  });

  it("shows the error when the folder check fails", async () => {
    const { registry, stores, vault } = create_harness();
    vault.is_vault_folder.mockResolvedValue({
      status: "failed",
      error: "permission denied",
    });
    await registry.execute(ACTION_IDS.vault_choose);

    expect(stores.ui.change_vault.error).toBe("permission denied");
    expect(stores.ui.change_vault.is_loading).toBe(false);
    expect(stores.ui.folder_open_choice).toBeNull();
    expect(vault.change_folder_by_path).not.toHaveBeenCalled();
  });

  it("shows a toast for a failed open when no dialog can show the error", async () => {
    const { registry, stores, vault } = create_harness();
    stores.vault.set_vault(create_test_vault());
    vault.change_vault_by_path.mockResolvedValue({
      status: "failed",
      error: "disk error",
    });
    await registry.execute(ACTION_IDS.vault_choose);
    await registry.execute(ACTION_IDS.vault_use_folder_as_vault);

    expect(stores.ui.change_vault.error).toBe("disk error");
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe("a vault with links that lead out of it", () => {
  it("leaves the present vault and its note as they are after Cancel", async () => {
    const { registry, stores, vault } = create_harness();
    stores.vault.set_vault(create_test_vault());
    const note = create_test_note("draft", "Draft");
    stores.editor.set_open_note(create_open_note_state(note));
    vault.change_vault_by_path.mockResolvedValue({ status: "cancelled" });

    await registry.execute(ACTION_IDS.vault_create);

    expect(stores.editor.open_note?.meta.id).toBe(note.id);
    expect(stores.ui.change_vault.is_loading).toBe(false);
    expect(stores.ui.change_vault.error).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    [ACTION_IDS.vault_approve_links, true],
    [ACTION_IDS.vault_refuse_links, false],
  ])("answers the open question only: %s", async (action, answer) => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(action);
    expect(vault.answer_link_question).not.toHaveBeenCalled();

    stores.vault.set_link_question({
      vault_id: "a",
      vault_path: "/a",
      links_hash: "h",
      links: [],
    });
    await registry.execute(action);
    expect(vault.answer_link_question.mock.calls).toEqual([[answer]]);
  });
});

describe("Create Vault", () => {
  it("opens the chosen folder as a vault with no question", async () => {
    const { registry, stores, vault } = create_harness();
    await registry.execute(ACTION_IDS.vault_create);

    expect(vault.change_vault_by_path).toHaveBeenCalledWith(FOLDER);
    expect(vault.is_vault_folder).not.toHaveBeenCalled();
    expect(stores.ui.folder_open_choice).toBeNull();
  });

  it("changes nothing when the picker is cancelled", async () => {
    const { registry, stores, vault } = create_harness();
    vault.choose_vault_path.mockResolvedValue({ status: "cancelled" });
    await registry.execute(ACTION_IDS.vault_create);

    expect(vault.change_vault_by_path).not.toHaveBeenCalled();
    expect(stores.ui.change_vault.is_loading).toBe(false);
  });

  it("asks about unsaved changes first", async () => {
    const { registry, stores, vault, edit_a_note } = create_harness();
    edit_a_note();
    await registry.execute(ACTION_IDS.vault_create);

    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
    expect(vault.choose_vault_path).not.toHaveBeenCalled();
  });
});

describe("promoting a browsed folder", () => {
  function create_browse_harness() {
    const harness = create_harness();
    harness.stores.vault.set_vault(create_test_vault({ mode: "browse" }));
    return harness;
  }

  it("asks about unsaved changes before it promotes", async () => {
    const { registry, stores, vault, edit_a_note } = create_browse_harness();
    edit_a_note();
    await registry.execute(ACTION_IDS.vault_promote);

    expect(vault.promote_current_to_vault).not.toHaveBeenCalled();
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);

    await registry.execute(ACTION_IDS.vault_confirm_discard_change);
    expect(vault.promote_current_to_vault).toHaveBeenCalledTimes(1);
  });

  it("returns to the note, not to Manage Vaults, on cancel", async () => {
    const { registry, stores, edit_a_note } = create_browse_harness();
    edit_a_note();
    await registry.execute(ACTION_IDS.vault_promote);
    await registry.execute(ACTION_IDS.vault_cancel_discard_change);

    expect(stores.ui.change_vault.confirm_discard_open).toBe(false);
    expect(stores.ui.change_vault.open).toBe(false);
    expect(stores.editor.open_note?.is_dirty).toBe(true);
  });

  it("promotes at once when nothing is unsaved", async () => {
    const { registry, vault } = create_browse_harness();
    await registry.execute(ACTION_IDS.vault_promote);
    expect(vault.promote_current_to_vault).toHaveBeenCalledTimes(1);
  });
});
