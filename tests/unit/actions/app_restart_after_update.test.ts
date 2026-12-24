/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_app_actions } from "$lib/app/orchestration/app_actions";
import { register_tab_actions } from "$lib/features/tab/application/tab_actions";
import { create_update_check_reactor } from "$lib/reactors/update_check.reactor.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { create_test_vault } from "../helpers/test_fixtures";

type ToastOptions = {
  action?: { label: string; onClick: () => void };
};

const { events, relaunch, tauri_invoke, toast_mock } = vi.hoisted(() => {
  const events: string[] = [];
  return {
    events,
    relaunch: vi.fn(() => {
      events.push("relaunch");
      return Promise.resolve();
    }),
    tauri_invoke: vi.fn().mockResolvedValue(undefined),
    toast_mock: {
      success: vi.fn<(message: string, options?: ToastOptions) => void>(),
      info: vi.fn<(message: string, options?: ToastOptions) => void>(),
      error: vi.fn<(message: string) => void>(),
      warning: vi.fn(),
      loading: vi.fn(() => "loading-toast"),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("svelte-sonner", () => ({ toast: toast_mock }));
vi.mock("$lib/shared/utils/detect_platform", async (import_original) => ({
  ...(await import_original<object>()),
  is_tauri: true,
}));
vi.mock("$lib/shared/adapters/tauri_invoke", () => ({ tauri_invoke }));
vi.mock("$lib/shared/utils/logger", () => ({
  create_logger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));
vi.mock("@tauri-apps/plugin-updater", () => ({
  check: () =>
    Promise.resolve({
      version: "9.9.9",
      downloadAndInstall: () => Promise.resolve(),
    }),
}));

function open_note(path: string, is_dirty = true): OpenNoteState {
  const note_path = as_note_path(path);
  return {
    meta: {
      id: note_path,
      path: note_path,
      name: path,
      title: path.replace(".md", ""),
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(path),
    buffer_id: path,
    is_dirty,
  };
}

function create_harness() {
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
    bases: new BasesStore(),
    task: new TaskStore(),
    graph: new GraphStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  stores.vault.set_vault(create_test_vault());

  const panes: { secondary: OpenNoteState | null } = { secondary: null };
  const services = {
    note: {
      save_note: vi.fn(
        (
          _path: unknown,
          _overwrite: boolean,
          pane: "primary" | "secondary",
        ) => {
          events.push(`save:${pane}`);
          const note =
            pane === "primary" ? stores.editor.open_note : panes.secondary;
          if (pane === "primary" && note) {
            stores.editor.set_open_note({ ...note, is_dirty: false });
          }
          if (pane === "secondary" && note) {
            panes.secondary = { ...note, is_dirty: false };
          }
          return Promise.resolve<{ status: string }>({ status: "saved" });
        },
      ),
      secondary_open_note: () => panes.secondary,
      skip_mtime_guard: vi.fn(),
      write_note_content: vi.fn((path: string) => {
        events.push(`write:${path}`);
        return Promise.resolve(1);
      }),
    },
    editor: {
      flush: vi.fn(() => {
        events.push("flush");
        return null;
      }),
    },
    tab: { mark_conflict: vi.fn(), clear_conflict: vi.fn() },
  };
  const input = {
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  };
  register_app_actions(input);
  register_tab_actions(input);

  const request_save_dialog = vi.fn();
  registry.register({
    id: ACTION_IDS.note_request_save,
    label: "Save",
    execute: request_save_dialog,
  });

  function open_dirty_active_note(path: string) {
    const tab = stores.tab.open_tab(as_note_path(path), path);
    stores.tab.set_dirty(tab.id, true);
    stores.editor.set_open_note(open_note(path));
    return tab;
  }

  return {
    registry,
    stores,
    services,
    panes,
    request_save_dialog,
    open_dirty_active_note,
  };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function click_toast_action(kind: "info" | "success", label: string) {
  await vi.waitFor(() => {
    expect(toast_mock[kind].mock.lastCall?.[1]?.action?.label).toBe(label);
  });
  toast_mock[kind].mock.lastCall?.[1]?.action?.onClick();
  await settle();
}

async function click_restart(registry: ActionRegistry) {
  await registry.execute(ACTION_IDS.app_check_for_updates);
  await click_toast_action("info", "Update");
  await click_toast_action("success", "Restart");
}

describe("restart after an update", () => {
  beforeEach(() => {
    events.length = 0;
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("flushes the editor and relaunches with no prompt when no tab is dirty", async () => {
    const { registry, stores } = create_harness();
    stores.tab.open_tab(as_note_path("a.md"), "a");

    await click_restart(registry);

    await vi.waitFor(() => {
      expect(events).toEqual(["flush", "relaunch"]);
    });
    expect(stores.ui.tab_close_confirm.open).toBe(false);
    expect(tauri_invoke).not.toHaveBeenCalledWith("confirm_window_close");
  });

  it("prompts instead of relaunching when a tab is dirty", async () => {
    const { registry, stores, open_dirty_active_note } = create_harness();
    const tab = open_dirty_active_note("a.md");

    await click_restart(registry);

    expect(events).toEqual(["flush"]);
    expect(stores.ui.tab_close_confirm).toMatchObject({
      open: true,
      tab_id: tab.id,
    });
  });

  it("prompts for an edit that only the flush reveals", async () => {
    const { registry, stores, services } = create_harness();
    stores.tab.open_tab(as_note_path("a.md"), "a");
    stores.editor.set_open_note(open_note("a.md", false));
    services.editor.flush.mockImplementationOnce(() => {
      stores.editor.set_open_note(open_note("a.md"));
      return null;
    });

    await click_restart(registry);

    expect(relaunch).not.toHaveBeenCalled();
    expect(stores.ui.tab_close_confirm.open).toBe(true);
  });

  it("saves every dirty tab before relaunching", async () => {
    const { registry, stores, open_dirty_active_note } = create_harness();
    const background = stores.tab.open_tab(as_note_path("b.md"), "b");
    stores.tab.set_dirty(background.id, true);
    stores.tab.set_cached_note(background.id, open_note("b.md"));
    open_dirty_active_note("a.md");

    await click_restart(registry);
    stores.ui.tab_close_confirm.apply_to_all = true;
    await registry.execute(ACTION_IDS.tab_confirm_close_save);

    expect([...events].sort()).toEqual(
      ["flush", "save:primary", "write:b.md", "relaunch"].sort(),
    );
    expect(events.at(-1)).toBe("relaunch");
    expect(tauri_invoke).not.toHaveBeenCalledWith("confirm_window_close");
  });

  it("saves both buffers of a note that is dirty in two panes", async () => {
    const { registry, stores, panes, open_dirty_active_note } =
      create_harness();
    open_dirty_active_note("a.md");
    const secondary = stores.tab.open_tab(
      as_note_path("a.md"),
      "a",
      "secondary",
    );
    stores.tab.set_dirty(secondary.id, true);
    panes.secondary = open_note("a.md");

    await click_restart(registry);
    stores.ui.tab_close_confirm.apply_to_all = true;
    await registry.execute(ACTION_IDS.tab_confirm_close_save);

    expect(events).toContain("save:primary");
    expect(events).toContain("save:secondary");
    expect(events.at(-1)).toBe("relaunch");
  });

  it("relaunches after the user discards the changes", async () => {
    const { registry, services, open_dirty_active_note } = create_harness();
    open_dirty_active_note("a.md");

    await click_restart(registry);
    await registry.execute(ACTION_IDS.tab_confirm_close_discard);

    expect(services.note.save_note).not.toHaveBeenCalled();
    expect(events).toEqual(["flush", "relaunch"]);
  });

  it("does not relaunch after a cancel, and a later quit only closes the window", async () => {
    const { registry, stores, open_dirty_active_note } = create_harness();
    open_dirty_active_note("a.md");

    await click_restart(registry);
    await registry.execute(ACTION_IDS.tab_cancel_close);
    expect(stores.ui.tab_close_confirm.open).toBe(false);

    await registry.execute(ACTION_IDS.app_close_requested);
    await registry.execute(ACTION_IDS.tab_confirm_close_discard);

    expect(relaunch).not.toHaveBeenCalled();
    expect(tauri_invoke).toHaveBeenCalledWith("confirm_window_close");
  });

  it("keeps the prompt and shows an error when a save fails", async () => {
    const { registry, stores, services, open_dirty_active_note } =
      create_harness();
    open_dirty_active_note("a.md");
    services.note.save_note.mockResolvedValueOnce({ status: "failed" });

    await click_restart(registry);
    await registry.execute(ACTION_IDS.tab_confirm_close_save);

    expect(relaunch).not.toHaveBeenCalled();
    expect(stores.ui.tab_close_confirm.open).toBe(true);
    expect(toast_mock.error).toHaveBeenCalledWith('Could not save "a.md"');
  });

  it("names the background tab whose save fails in a batch", async () => {
    const { registry, stores, services, open_dirty_active_note } =
      create_harness();
    open_dirty_active_note("a.md");
    const background = stores.tab.open_tab(as_note_path("b.md"), "b");
    stores.tab.set_dirty(background.id, true);
    stores.tab.set_cached_note(background.id, open_note("b.md"));
    stores.tab.activate_tab("a.md");
    services.note.write_note_content.mockRejectedValueOnce(
      new Error("disk full"),
    );

    await click_restart(registry);
    stores.ui.tab_close_confirm.apply_to_all = true;
    await registry.execute(ACTION_IDS.tab_confirm_close_save);

    expect(relaunch).not.toHaveBeenCalled();
    expect(stores.ui.tab_close_confirm.tab_id).toBe(background.id);
    expect(toast_mock.error).toHaveBeenCalledWith('Could not save "b"');
  });

  it("holds the relaunch on a conflict until the user overwrites the disk", async () => {
    const { registry, stores, services, open_dirty_active_note } =
      create_harness();
    open_dirty_active_note("a.md");
    services.note.save_note.mockResolvedValueOnce({ status: "conflict" });

    await click_restart(registry);
    await registry.execute(ACTION_IDS.tab_confirm_close_save);
    expect(relaunch).not.toHaveBeenCalled();
    expect(stores.ui.tab_close_confirm.has_conflict).toBe(true);

    await registry.execute(ACTION_IDS.tab_confirm_close_overwrite);
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("asks for a path instead of relaunching when the dirty tab is a draft", async () => {
    const { registry, request_save_dialog, open_dirty_active_note } =
      create_harness();
    open_dirty_active_note("draft:1:Untitled-1");

    await click_restart(registry);
    await registry.execute(ACTION_IDS.tab_confirm_close_save);

    expect(request_save_dialog).toHaveBeenCalledWith({ source: "tab_close" });
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("sends the restart of the automatic update check to the given callback", async () => {
    const setTimeout_real = globalThis.setTimeout;
    const timer = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((run: () => void) =>
        setTimeout_real(run, 0)) as never);
    const restart = vi.fn();
    const stop = create_update_check_reactor(restart);
    flushSync();

    await click_toast_action("info", "Update");
    await click_toast_action("success", "Restart");
    stop();
    timer.mockRestore();

    expect(restart).toHaveBeenCalledTimes(1);
    expect(relaunch).not.toHaveBeenCalled();
  });
});
