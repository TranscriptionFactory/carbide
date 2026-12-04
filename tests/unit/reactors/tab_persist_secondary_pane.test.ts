// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import {
  TabStore,
  pane_tab_id,
} from "$lib/features/tab/state/tab_store.svelte";
import { create_tab_persist_reactor } from "$lib/reactors/tab_persist.reactor.svelte";
import type { TabService } from "$lib/features/tab";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

describe("tab_persist secondary pane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves again when the secondary pane switches its active tab", async () => {
    const vault_store = new VaultStore();
    const tab_store = new TabStore();
    const save_tabs = vi.fn().mockResolvedValue(undefined);
    vault_store.set_vault(create_test_vault());
    tab_store.open_tab(as_note_path("a.md"), "a");
    tab_store.open_tab(as_note_path("b.md"), "b", "secondary");
    tab_store.open_tab(as_note_path("c.md"), "c", "secondary");
    const cleanup = create_tab_persist_reactor(tab_store, vault_store, {
      save_tabs,
    } as unknown as TabService);
    flushSync();
    await vi.advanceTimersByTimeAsync(1100);
    save_tabs.mockClear();

    tab_store.activate_tab(pane_tab_id("secondary", "b.md"));
    tab_store.set_active_pane("secondary");
    flushSync();
    await vi.advanceTimersByTimeAsync(1100);

    expect(save_tabs).toHaveBeenCalledTimes(1);
    cleanup();
  });
});
