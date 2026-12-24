import { describe, it, expect, vi } from "vitest";
import { register_bases_actions } from "$lib/features/bases/application/bases_actions";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { BasesService } from "$lib/features/bases/application/bases_service";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { VaultStore } from "$lib/features/vault";
import type { TabStore } from "$lib/features/tab/state/tab_store.svelte";

function create_mock_tab_store() {
  return {
    open_bases_tab: vi.fn(),
  } as unknown as TabStore;
}

type MockAction = { id: string; execute: () => unknown };

function run(actions: Map<string, MockAction>, id: string) {
  const action = actions.get(id);
  if (!action) throw new Error(`action ${id} is not registered`);
  return action.execute();
}

function create_mock_registry() {
  const actions = new Map<string, MockAction>();
  const registry = {
    register(action: MockAction) {
      actions.set(action.id, action);
    },
    execute: vi.fn(),
  } as unknown as ActionRegistry;
  return { registry, actions };
}

function create_ui_store(visible_view: string | null = null): UIStore {
  const ui_store = new UIStore();
  if (visible_view) ui_store.show_view(visible_view);
  else ui_store.set_location_open(ui_store.view_location("bases"), false);
  return ui_store;
}

function create_mock_vault_store(vault_id: string | null = "vault-1") {
  return {
    active_vault_id: vault_id,
  } as unknown as VaultStore;
}

function create_mock_bases_service() {
  const mocks = {
    refresh_properties: vi.fn().mockResolvedValue(undefined),
    run_query: vi.fn().mockResolvedValue(undefined),
  };
  return mocks as unknown as BasesService & typeof mocks;
}

describe("register_bases_actions", () => {
  it("registers toggle_panel and refresh actions", () => {
    const { registry, actions } = create_mock_registry();
    const store = new BasesStore();
    const ui_store = create_ui_store();
    const vault_store = create_mock_vault_store();
    const service = create_mock_bases_service();

    register_bases_actions(
      registry,
      service,
      store,
      vault_store,
      ui_store,
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    expect(actions.has(ACTION_IDS.bases_toggle_panel)).toBe(true);
    expect(actions.has(ACTION_IDS.bases_refresh)).toBe(true);
  });

  it("toggle_panel opens sidebar to bases when closed", () => {
    const { registry, actions } = create_mock_registry();
    const ui_store = create_ui_store();
    register_bases_actions(
      registry,
      create_mock_bases_service(),
      new BasesStore(),
      create_mock_vault_store(),
      ui_store,
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    run(actions, ACTION_IDS.bases_toggle_panel);

    expect(ui_store.is_view_visible("bases")).toBe(true);
  });

  it("toggle_panel closes sidebar when already showing bases", () => {
    const { registry, actions } = create_mock_registry();
    const ui_store = create_ui_store("bases");
    register_bases_actions(
      registry,
      create_mock_bases_service(),
      new BasesStore(),
      create_mock_vault_store(),
      ui_store,
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    run(actions, ACTION_IDS.bases_toggle_panel);

    expect(ui_store.is_view_visible("bases")).toBe(false);
    expect(ui_store.is_location_open(ui_store.view_location("bases"))).toBe(
      false,
    );
  });

  it("refresh calls service methods with vault_id", async () => {
    const { registry, actions } = create_mock_registry();
    const service = create_mock_bases_service();
    register_bases_actions(
      registry,
      service,
      new BasesStore(),
      create_mock_vault_store("v1"),
      create_ui_store(),
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    await run(actions, ACTION_IDS.bases_refresh);

    expect(service.refresh_properties).toHaveBeenCalledWith("v1");
    expect(service.run_query).toHaveBeenCalledWith("v1");
  });

  it("refresh_properties reloads properties without running the query", async () => {
    const { registry, actions } = create_mock_registry();
    const service = create_mock_bases_service();
    register_bases_actions(
      registry,
      service,
      new BasesStore(),
      create_mock_vault_store("v1"),
      create_ui_store(),
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    await run(actions, ACTION_IDS.bases_refresh_properties);

    expect(service.refresh_properties).toHaveBeenCalledWith("v1");
    expect(service.run_query).not.toHaveBeenCalled();
  });

  it("refresh does nothing when no vault is active", async () => {
    const { registry, actions } = create_mock_registry();
    const service = create_mock_bases_service();
    register_bases_actions(
      registry,
      service,
      new BasesStore(),
      create_mock_vault_store(null),
      create_ui_store(),
      create_mock_tab_store(),
      { keep_unsaved_open_note: vi.fn() },
    );

    await run(actions, ACTION_IDS.bases_refresh);

    expect(service.refresh_properties).not.toHaveBeenCalled();
  });
});
