/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  create_watcher_reactor,
  resolve_shown_note,
} from "$lib/reactors/watcher.reactor.svelte";
import type { VaultFsEvent } from "$lib/features/watcher";
import { WatcherService } from "$lib/features/watcher/application/watcher_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { create_mock_watcher_port } from "../helpers/mock_ports";
import { create_test_vault } from "../helpers/test_fixtures";
import { flush_effects } from "../helpers/tauri_event_mock";
import { create_secondary_editor_manager } from "../helpers/secondary_editor_manager_fixture";

const PRIMARY = "notes/primary.md";
const SIDE = "notes/side.md";

function open_note(
  path: string,
  is_dirty = false,
  mtime_ms = 0,
): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: path,
      title: path,
      blurb: "",
      mtime_ms,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text("# body"),
    buffer_id: path,
    is_dirty,
  };
}

function changed_event(vault_id: string, note_path: string): VaultFsEvent {
  return {
    type: "note_changed_externally",
    vault_id,
    note_path,
    mtime_ms: 1_000,
  };
}

function mount(options: { primary_path: string; side_dirty: boolean }) {
  const vault_store = new VaultStore();
  const vault = create_test_vault();
  vault_store.set_vault(vault);
  const editor_store = new EditorStore();
  editor_store.set_open_note(open_note(options.primary_path));
  const tab_store = new TabStore();
  tab_store.open_tab(as_note_path(options.primary_path), "primary");
  tab_store.open_tab(as_note_path(SIDE), "side", "secondary");
  const watcher_port = create_mock_watcher_port();
  const note_service = {
    open_note: vi.fn(),
    clear_open_note: vi.fn(),
    secondary_open_note: () => open_note(SIDE, options.side_dirty),
  };
  const tab_service = {
    invalidate_cache: vi.fn(),
    mark_conflict: vi.fn(),
    remove_tab: vi.fn(),
    reload_secondary_note: vi.fn().mockResolvedValue(undefined),
  };
  const unmount = create_watcher_reactor(
    vault_store,
    editor_store,
    tab_store,
    tab_service as never,
    note_service as never,
    new WatcherService(watcher_port),
    { execute: vi.fn() } as never,
    { invalidate_cache: vi.fn().mockResolvedValue(undefined) } as never,
    vi.fn().mockResolvedValue(undefined),
    { find_open_document: () => null, reload_document: vi.fn() } as never,
    { follow_move: vi.fn() },
  );
  return {
    vault_id: vault.id,
    watcher_port,
    note_service,
    tab_service,
    unmount,
  };
}

describe("watcher_reactor with a note shown only in the secondary pane", () => {
  let unmount: (() => void) | null = null;

  afterEach(() => {
    unmount?.();
    unmount = null;
  });

  it("reloads the secondary pane when its clean note changes on disk", async () => {
    const t = mount({ primary_path: PRIMARY, side_dirty: false });
    unmount = t.unmount;
    await flush_effects();

    t.watcher_port._emit(changed_event(t.vault_id, SIDE));
    await flush_effects();

    expect(t.tab_service.reload_secondary_note).toHaveBeenCalledWith(
      as_note_path(SIDE),
    );
    expect(t.tab_service.invalidate_cache).not.toHaveBeenCalled();
    expect(t.note_service.open_note).not.toHaveBeenCalled();
  });

  it("raises the conflict for a dirty secondary buffer instead of reloading", async () => {
    const t = mount({ primary_path: PRIMARY, side_dirty: true });
    unmount = t.unmount;
    await flush_effects();

    t.watcher_port._emit(changed_event(t.vault_id, SIDE));
    await flush_effects();

    expect(t.tab_service.mark_conflict).toHaveBeenCalledWith(
      as_note_path(SIDE),
    );
    expect(t.tab_service.reload_secondary_note).not.toHaveBeenCalled();
  });

  it("leaves a note shown in both panes to the primary reload", async () => {
    const t = mount({ primary_path: SIDE, side_dirty: false });
    unmount = t.unmount;
    await flush_effects();

    t.watcher_port._emit(changed_event(t.vault_id, SIDE));
    await flush_effects();

    expect(t.note_service.open_note).toHaveBeenCalledWith(
      as_note_path(SIDE),
      false,
      { force_reload: true },
    );
    expect(t.tab_service.reload_secondary_note).not.toHaveBeenCalled();
  });
});

describe("resolve_shown_note", () => {
  const removed: VaultFsEvent = {
    type: "note_removed",
    vault_id: "v",
    note_path: SIDE,
  };

  it("keeps removals on the primary decision path", () => {
    const shown = resolve_shown_note(
      removed,
      open_note(PRIMARY),
      open_note(SIDE),
    );

    expect(shown.pane).toBe("primary");
  });
});

describe("SecondaryEditorManager reload", () => {
  it("remounts on a newer copy of the shown note and ignores an equal one", async () => {
    const manager = create_secondary_editor_manager(new TabStore());
    const root = document.createElement("div");
    await manager.mount(open_note(SIDE, false, 5), root);
    const editor = manager.get_editor();
    if (!editor) throw new Error("secondary editor did not mount");
    const mount_spy = vi.spyOn(editor, "mount");

    await manager.mount(open_note(SIDE, false, 5), root);
    expect(mount_spy).not.toHaveBeenCalled();

    await manager.mount(open_note(SIDE, false, 9), root);
    expect(mount_spy).toHaveBeenCalledTimes(1);
    expect(manager.get_open_note()?.meta.mtime_ms).toBe(9);
  });
});
