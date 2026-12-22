/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { tick } from "svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_mcp_autostart_reactor } from "$lib/reactors/mcp_autostart.reactor.svelte";
import { create_test_vault } from "../helpers/test_fixtures";

async function mount_reactor() {
  const vault = new VaultStore();
  const ui = new UIStore();
  const start = vi.fn(() => Promise.resolve());
  const stop = vi.fn(() => Promise.resolve());
  const unmount = create_mcp_autostart_reactor(vault, ui, {
    start,
    stop,
  } as never);
  await tick();
  const set_enabled = async (mcp_enabled: boolean) => {
    ui.set_editor_settings({ ...ui.editor_settings, mcp_enabled });
    await tick();
  };
  return { vault, ui, start, stop, unmount, set_enabled };
}

it("reads the server state at launch, before a vault is open", async () => {
  const { start, unmount } = await mount_reactor();
  expect(start).toHaveBeenCalledOnce();
  unmount();
});

it("tries the port again when a vault opens and when the setting changes", async () => {
  const { vault, start, unmount, set_enabled } = await mount_reactor();
  vault.set_vault(create_test_vault());
  await tick();
  expect(start).toHaveBeenCalledTimes(2);
  await set_enabled(false);
  await set_enabled(true);
  expect(start).toHaveBeenCalledTimes(4);
  unmount();
});

it("keeps the server for in-app agents when the setting goes off or the vault closes", async () => {
  const { vault, stop, unmount, set_enabled } = await mount_reactor();
  vault.set_vault(create_test_vault());
  await tick();
  await set_enabled(false);
  vault.clear();
  await tick();
  expect(stop).not.toHaveBeenCalled();
  unmount();
});

it("ignores a change of another setting", async () => {
  const { ui, start, unmount } = await mount_reactor();
  ui.set_editor_settings({ ...ui.editor_settings, close_to_tray: true });
  await tick();
  expect(start).toHaveBeenCalledOnce();
  unmount();
});
