import { describe, expect, it, vi } from "vitest";
import { TabService } from "$lib/features/tab/application/tab_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";
import { as_vault_id } from "$lib/shared/types/ids";
import type { PersistedTabState } from "$lib/features/tab";
import { create_test_vault } from "../../helpers/test_fixtures";

function create_setup() {
  const vault_settings_port = {
    get_vault_setting: vi.fn().mockResolvedValue(null),
    set_vault_setting: vi.fn().mockResolvedValue(undefined),
    get_local_setting: vi.fn().mockResolvedValue(null),
    set_local_setting: vi.fn().mockResolvedValue(undefined),
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
  const tab_store = new TabStore();
  const note_service = {
    open_note: vi.fn().mockResolvedValue({ status: "opened" }),
    read_note: vi.fn(),
  };
  const service = new TabService(
    vault_settings_port as never,
    vault_store,
    tab_store,
    new NotesStore(),
    note_service as never,
  );
  return { service, vault_settings_port, tab_store, note_service };
}

function open_settings(tab_store: TabStore) {
  return tab_store.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
}

async function saved_state(
  service: TabService,
  port: ReturnType<typeof create_setup>["vault_settings_port"],
): Promise<PersistedTabState> {
  await service.save_tabs();
  const [, , state] = port.set_local_setting.mock.calls[0] as unknown as [
    string,
    string,
    PersistedTabState,
  ];
  return state;
}

describe("opening the Settings tab", () => {
  it("creates one clean primary-pane Settings tab and activates it", () => {
    const tab_store = new TabStore();

    const tab = open_settings(tab_store);

    expect(tab).toMatchObject({
      kind: "settings",
      id: SETTINGS_TAB_ID,
      title: SETTINGS_TAB_TITLE,
      is_dirty: false,
      pane: "primary",
    });
    expect(tab_store.active_tab_id).toBe(SETTINGS_TAB_ID);
  });

  it("focuses the existing tab instead of opening a second one", () => {
    const tab_store = new TabStore();
    open_settings(tab_store);
    tab_store.open_bases_tab("__bases__", "Bases");

    open_settings(tab_store);

    expect(tab_store.tabs.filter((t) => t.kind === "settings")).toHaveLength(1);
    expect(tab_store.active_tab_id).toBe(SETTINGS_TAB_ID);
  });

  it("moves focus to the primary pane, where Settings lives", () => {
    const tab_store = new TabStore();
    tab_store.active_pane = "secondary";

    open_settings(tab_store);

    expect(tab_store.active_pane).toBe("primary");
  });
});

describe("Settings tab persistence", () => {
  it("persists the tab with a null cursor as the active tab", async () => {
    const { service, vault_settings_port, tab_store } = create_setup();
    open_settings(tab_store);

    const state = await saved_state(service, vault_settings_port);

    expect(state.tabs).toEqual([
      { kind: "settings", is_pinned: false, cursor: null },
    ]);
    expect(state.active_tab_path).toBe(SETTINGS_TAB_ID);
  });

  it("restores the singleton as the active, clean tab without opening a note", async () => {
    const { service, tab_store, note_service } = create_setup();

    await service.restore_tabs({
      tabs: [{ kind: "settings", is_pinned: true, cursor: null }],
      active_tab_path: SETTINGS_TAB_ID,
    });

    expect(tab_store.tabs).toEqual([
      {
        kind: "settings",
        id: SETTINGS_TAB_ID,
        title: SETTINGS_TAB_TITLE,
        is_pinned: true,
        is_dirty: false,
        pane: "primary",
      },
    ]);
    expect(tab_store.active_tab_id).toBe(SETTINGS_TAB_ID);
    expect(note_service.open_note).not.toHaveBeenCalled();
  });

  it("restores a Settings tab persisted in the secondary pane into the primary pane", async () => {
    const { service, tab_store } = create_setup();

    await service.restore_tabs({
      tabs: [
        { kind: "settings", is_pinned: false, cursor: null, pane: "secondary" },
      ],
      active_tab_path: null,
    });

    expect(tab_store.tabs[0]?.pane).toBe("primary");
  });
});
