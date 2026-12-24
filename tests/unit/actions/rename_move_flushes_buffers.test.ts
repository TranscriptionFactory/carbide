import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import type { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import { toast } from "$lib/shared/ui/toast";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import {
  as_markdown_text,
  as_note_path,
  type NotePath,
  type VaultId,
} from "$lib/shared/types/ids";
import {
  OLD_PATH,
  create_rename_services,
  create_vault_fixture,
  editor_callbacks,
  note_meta,
} from "../helpers/open_note_rename_harness";

vi.mock("$lib/shared/ui/toast", () => {
  const toast_mock = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast: toast_mock };
});

type VaultFixture = ReturnType<typeof create_vault_fixture>;

function unmounted_editor(store: EditorStore, fixture: VaultFixture) {
  return new EditorService(
    create_prosemirror_editor_port(),
    fixture.vault_store,
    store,
    new OpStore(),
    editor_callbacks,
  );
}

function setup() {
  const fixture = create_vault_fixture();
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: fixture.vault_store,
    notes: fixture.notes_store,
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    assistant_proposals: new AssistantProposalStore(),
    git: new GitStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });

  const secondary_store = new EditorStore();
  const secondary_editor = unmounted_editor(secondary_store, fixture);
  const secondary_editor_manager = {
    get_open_note: () => secondary_store.open_note,
    get_editor: () => secondary_editor,
    get_editor_store: () => secondary_store,
    propagate_mtime: vi.fn(),
    is_active: () => stores.tab.is_split,
    get_active_pane: () => stores.tab.active_pane,
  } as unknown as SecondaryEditorManager;

  const services = create_rename_services({
    fixture,
    editor_store: stores.editor,
    editor_service: unmounted_editor(stores.editor, fixture),
    tab_store: stores.tab,
    secondary_editor_manager,
  });

  const events: string[] = [];
  const port = fixture.notes_port;
  const record = <A extends [VaultId, unknown, ...unknown[]], R>(
    fn: (...args: A) => Promise<R>,
    label: (target: A[1]) => string,
  ) => {
    return (...args: A) => {
      events.push(label(args[1]));
      return fn(...args);
    };
  };
  port.write_note = record(port.write_note.bind(port), (id) => `write ${id}`);
  port.write_and_index_note = record(
    port.write_and_index_note.bind(port),
    (id) => `write ${id}`,
  );
  port.rename_note = record(
    port.rename_note.bind(port),
    (from) => `rename ${from}`,
  );
  port.rename_folder = record(
    port.rename_folder.bind(port),
    (from) => `rename ${from}`,
  );
  port.move_items = record(
    port.move_items.bind(port),
    (items) => `move ${items.map((item) => item.path).join(",")}`,
  );

  const input = {
    registry,
    stores,
    services: {
      note: services.note_service,
      folder: services.folder_service,
      tab: { clear_conflict: vi.fn(), mark_conflict: vi.fn() },
    } as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never;
  registry.register({
    id: ACTION_IDS.canvas_repair_refs,
    label: "stub",
    execute: vi.fn(),
  });
  register_note_actions(input);
  register_folder_actions(input);

  return { registry, stores, secondary_store, services, events, port };
}

type Ctx = ReturnType<typeof setup>;

function dirty_note(path: NotePath) {
  return {
    meta: note_meta(path),
    markdown: as_markdown_text(`unsaved ${path}`),
    buffer_id: path,
    is_dirty: true,
  };
}

const HOLDERS: { name: string; arrange: (ctx: Ctx) => void }[] = [
  {
    name: "primary pane",
    arrange: (ctx) => {
      ctx.stores.tab.open_tab(OLD_PATH, "old");
      ctx.stores.editor.set_open_note(dirty_note(OLD_PATH));
      ctx.stores.tab.set_dirty(OLD_PATH, true);
    },
  },
  {
    name: "secondary pane",
    arrange: (ctx) => {
      ctx.stores.tab.open_tab(OLD_PATH, "old", "secondary");
      ctx.secondary_store.set_open_note(dirty_note(OLD_PATH));
    },
  },
  {
    name: "background tab",
    arrange: (ctx) => {
      ctx.stores.tab.open_tab(OLD_PATH, "old");
      ctx.stores.tab.open_tab(as_note_path("other.md"), "other");
      ctx.stores.tab.set_cached_note(OLD_PATH, dirty_note(OLD_PATH));
      ctx.stores.tab.set_dirty(OLD_PATH, true);
    },
  },
];

const FLOWS: {
  name: string;
  disk_event: string;
  start: (ctx: Ctx) => Promise<void>;
}[] = [
  {
    name: "note rename",
    disk_event: `rename ${OLD_PATH}`,
    start: async ({ registry }) => {
      await registry.execute(
        ACTION_IDS.file_start_inline_rename,
        "note",
        OLD_PATH,
        "x",
      );
      await registry.execute(ACTION_IDS.file_update_inline_rename, "new");
      await registry.execute(ACTION_IDS.note_commit_inline_rename);
    },
  },
  {
    name: "folder rename",
    disk_event: "rename docs",
    start: async ({ registry }) => {
      await registry.execute(
        ACTION_IDS.file_start_inline_rename,
        "folder",
        "docs",
        "x",
      );
      await registry.execute(ACTION_IDS.file_update_inline_rename, "papers");
      await registry.execute(ACTION_IDS.folder_commit_inline_rename);
    },
  },
  {
    name: "note drag-move",
    disk_event: `move ${OLD_PATH}`,
    start: async ({ registry }) => {
      await registry.execute(ACTION_IDS.filetree_move_items, {
        items: [{ path: OLD_PATH, is_folder: false }],
        target_folder: "archive",
        overwrite: false,
      });
    },
  },
  {
    name: "folder drag-move",
    disk_event: "move docs",
    start: async ({ registry }) => {
      await registry.execute(ACTION_IDS.filetree_move_items, {
        items: [{ path: "docs", is_folder: true }],
        target_folder: "archive",
        overwrite: false,
      });
    },
  },
];

const CASES = FLOWS.flatMap((flow) =>
  HOLDERS.map((holder) => ({ flow, holder })),
);

describe("rename and move write unsaved buffers first", () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
  });

  it.each(CASES)(
    "$flow.name writes a dirty $holder.name note to the old path before the disk operation",
    async ({ flow, holder }) => {
      const ctx = setup();
      holder.arrange(ctx);

      await flow.start(ctx);

      const write_index = ctx.events.indexOf(`write ${OLD_PATH}`);
      const disk_index = ctx.events.indexOf(flow.disk_event);
      expect(write_index).toBeGreaterThanOrEqual(0);
      expect(disk_index).toBeGreaterThan(write_index);
      expect(
        ctx.port._calls.write_note.find((call) => call.note_id === OLD_PATH)
          ?.markdown,
      ).toBe(`unsaved ${OLD_PATH}`);
    },
  );

  it.each(CASES)(
    "$flow.name moves nothing when the $holder.name write fails",
    async ({ flow, holder }) => {
      const ctx = setup();
      holder.arrange(ctx);
      const failing_write = () => Promise.reject(new Error("disk full"));
      ctx.port.write_note = failing_write;
      ctx.port.write_and_index_note = failing_write;

      await flow.start(ctx);

      expect(ctx.events).not.toContain(flow.disk_event);
      expect(ctx.port._calls.rename_note).toEqual([]);
      expect(ctx.port._calls.rename_folder).toEqual([]);
      expect(ctx.port._calls.move_items).toEqual([]);
      const tab_paths = ctx.stores.tab.tabs.map((tab) =>
        tab.kind === "note" ? tab.note_path : tab.id,
      );
      expect(tab_paths).toContain(OLD_PATH);
      expect(ctx.stores.notes.notes.map((note) => note.path)).toContain(
        OLD_PATH,
      );
      for (const store of [ctx.stores.editor, ctx.secondary_store]) {
        if (store.open_note) expect(store.open_note.meta.path).toBe(OLD_PATH);
      }
      const [, options] = vi.mocked(toast.error).mock.calls.at(-1) ?? [];
      expect(options?.description).toMatch(/\bold\b/);
    },
  );
});

describe("rename and move re-path the open editors through the note service", () => {
  it.each(FLOWS)("$name calls repath_open_notes", async (flow) => {
    const ctx = setup();
    HOLDERS[0]?.arrange(ctx);
    const repath = vi.spyOn(ctx.services.note_service, "repath_open_notes");

    await flow.start(ctx);

    expect(repath).toHaveBeenCalled();
    expect(ctx.stores.editor.open_note?.meta.path).not.toBe(OLD_PATH);
  });
});
