/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  create_app_context,
  type AppContext,
} from "$lib/app/di/create_app_context";
import type { PersistedTabState } from "$lib/features/tab";
import {
  as_markdown_text,
  as_note_path,
  as_vault_id,
} from "$lib/shared/types/ids";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { create_test_ports } from "../../../adapters/test_ports";

vi.setConfig({ testTimeout: 30_000 });

const A = as_vault_id("test_vault_001");
const B = as_vault_id("test_vault_002");
const SAVE_DELAY_MS = 1100;

const FILES: Record<string, string[]> = {
  [A]: ["one.md", "two.md", "sub/deep.md", "sub/other.md"],
  [B]: ["b1.md", "b2.md"],
};

let app: AppContext | null = null;

afterEach(() => {
  app?.destroy();
  app = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function persisted(paths: string[]): PersistedTabState {
  return {
    tabs: paths.map((path) => ({
      kind: "note",
      note_path: as_note_path(path),
      is_pinned: false,
      cursor: null,
    })),
    active_tab_path: paths[0] ?? null,
  };
}

async function open_app() {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  mockWindows("main");
  mockIPC(() => null, { shouldMockEvents: true });

  const ports = create_test_ports();
  for (const [vault_id, paths] of Object.entries(FILES)) {
    for (const path of paths) {
      await ports.notes.write_note(
        as_vault_id(vault_id),
        as_note_path(path),
        as_markdown_text(`text of ${path}\n`),
      );
    }
  }
  const open_by_id = ports.vault.open_vault_by_id.bind(ports.vault);
  ports.vault.open_vault_by_id = async (id) => ({
    ...(await open_by_id(id)),
    mode: "vault",
  });

  const context = create_app_context({
    ports,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  app = context;
  const { stores } = context;

  async function pass(ms: number) {
    await tick();
    await vi.advanceTimersByTimeAsync(ms);
    await tick();
  }

  return {
    context,
    stores,
    ports,
    pass,
    run: async (id: string, ...args: unknown[]) => {
      let is_done = false;
      const done = context.action_registry
        .execute(id, ...args)
        .finally(() => (is_done = true));
      for (let turn = 0; turn < 50 && !is_done; turn++) await pass(10);
      expect(is_done).toBe(true);
      await done;
    },
    saved: async (vault_id: string) => {
      const state = await ports.vault_settings.get_local_setting<
        PersistedTabState | undefined
      >(as_vault_id(vault_id), "open_tabs");
      return state?.tabs.map((tab) =>
        tab.kind === "note" ? tab.note_path : tab.kind,
      );
    },
    open_paths: () =>
      stores.tab.tabs.map((tab) =>
        tab.kind === "note" ? tab.note_path : tab.kind,
      ),
  };
}

type OpenApp = Awaited<ReturnType<typeof open_app>>;

async function app_on_a(...paths: string[]): Promise<OpenApp> {
  const ws = await open_app();
  await ws.run(ACTION_IDS.vault_select, A);
  for (const path of paths) await ws.run(ACTION_IDS.note_open, path);
  return ws;
}

describe("the saved tabs of each vault after a vault change", () => {
  it("does not save the tabs of the old vault under the new vault", async () => {
    const ws = await app_on_a("one.md", "two.md");
    await ws.pass(SAVE_DELAY_MS);
    const write = vi.spyOn(ws.ports.vault_settings, "set_local_setting");

    await ws.run(ACTION_IDS.vault_select, B);
    await ws.pass(SAVE_DELAY_MS);

    const saved_for_b = write.mock.calls
      .filter(([vault_id, key]) => vault_id === B && key === "open_tabs")
      .map(([, , state]) => (state as PersistedTabState).tabs);
    expect(saved_for_b.flat()).toEqual([]);
    expect(ws.open_paths()).toEqual([]);
    expect(await ws.saved(A)).toEqual(["one.md", "two.md"]);
  });

  it("opens the saved tabs of the new vault", async () => {
    const ws = await app_on_a("one.md");
    await ws.ports.vault_settings.set_local_setting(
      B,
      "open_tabs",
      persisted(["b1.md", "b2.md"]),
    );

    await ws.run(ACTION_IDS.vault_select, B);

    expect(ws.open_paths()).toEqual(["b1.md", "b2.md"]);
    await ws.pass(SAVE_DELAY_MS);
    expect(await ws.saved(B)).toEqual(["b1.md", "b2.md"]);
  });

  it("saves a tab that opened right before the vault change", async () => {
    const ws = await app_on_a("one.md");
    await ws.pass(SAVE_DELAY_MS);
    await ws.run(ACTION_IDS.note_open, "two.md");

    await ws.run(ACTION_IDS.vault_select, B);

    expect(await ws.saved(A)).toEqual(["one.md", "two.md"]);
  });

  it("keeps the saved tabs when they take longer to load than the save delay", async () => {
    const ws = await app_on_a("one.md");
    const settings = ws.ports.vault_settings;
    await settings.set_local_setting(B, "open_tabs", persisted(["b1.md"]));
    const load = settings.get_local_setting.bind(settings);
    settings.get_local_setting = async <T>(vault_id: typeof A, key: string) => {
      const value = await load<T>(vault_id, key);
      await new Promise((resolve) => setTimeout(resolve, 3 * SAVE_DELAY_MS));
      return value;
    };

    const change = ws.context.action_registry.execute(
      ACTION_IDS.vault_select,
      B,
    );
    await ws.pass(2 * SAVE_DELAY_MS);
    settings.get_local_setting = load;
    expect(await ws.saved(B)).toEqual(["b1.md"]);
    await ws.pass(20 * SAVE_DELAY_MS);
    await change;

    expect(ws.open_paths()).toEqual(["b1.md"]);
  });

  it("does not show late tabs of a vault that the user left", async () => {
    const ws = await app_on_a("one.md");
    const settings = ws.ports.vault_settings;
    await settings.set_local_setting(B, "open_tabs", persisted(["b1.md"]));
    const load = settings.get_local_setting.bind(settings);
    settings.get_local_setting = async <T>(vault_id: typeof A, key: string) => {
      const value = await load<T>(vault_id, key);
      if (vault_id === B && key === "open_tabs") {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return value;
    };

    const to_b = ws.context.action_registry.execute(ACTION_IDS.vault_select, B);
    await ws.pass(100);
    expect(ws.stores.vault.vault?.id).toBe(B);
    await ws.run(ACTION_IDS.vault_select, A);
    await ws.pass(SAVE_DELAY_MS);
    await to_b;
    settings.get_local_setting = load;

    expect(ws.stores.vault.vault?.id).toBe(A);
    expect(ws.open_paths()).toEqual(["one.md"]);
    expect(await ws.saved(A)).toEqual(["one.md"]);
    expect(await ws.saved(B)).toEqual(["b1.md"]);
  });

  it("keeps a background tab of a folder that is not loaded, over two changes", async () => {
    const ws = await app_on_a();
    await ws.ports.vault_settings.set_local_setting(
      A,
      "open_tabs",
      persisted(["one.md", "sub/deep.md"]),
    );
    await ws.run(ACTION_IDS.vault_select, B);
    await ws.ports.vault_settings.set_local_setting(
      A,
      "open_tabs",
      persisted(["one.md", "sub/deep.md"]),
    );

    await ws.run(ACTION_IDS.vault_select, A);
    ws.stores.notes.set_notes(
      ws.stores.notes.notes.filter((note) => !note.path.startsWith("sub/")),
    );
    await ws.run(ACTION_IDS.vault_select, B);
    await ws.run(ACTION_IDS.vault_select, A);

    expect(ws.open_paths()).toEqual(["one.md", "sub/deep.md"]);
  });
});
