import { describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { NoteService } from "$lib/features/note/application/note_service";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { EditorService } from "$lib/features/editor/application/editor_service";
import type { AssetsPort } from "$lib/features/note/ports";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";

const DRAFT_PATH = as_note_path("draft:1:Beta");
const TARGET_PATH = as_note_path("docs/beta.md");

function note_meta(path = TARGET_PATH) {
  return {
    id: path,
    path,
    name: "beta",
    title: "beta",
    blurb: "",
    mtime_ms: 700,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function setup() {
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
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());

  const notes_port = create_mock_notes_port();
  const index_port = create_mock_index_port();
  const editor_service = {
    flush: vi.fn().mockReturnValue(null),
    mark_clean: vi.fn(),
    rename_buffer: vi.fn(),
    is_mounted: vi.fn().mockReturnValue(true),
    get_position: vi.fn().mockReturnValue({
      scroll_fraction: 0,
      cursor: null,
      cursor_offset: 0,
      markdown_cursor_offset: 0,
    }),
  } as unknown as EditorService;
  const on_file_written =
    vi.fn<(path: string, detail?: { mtime_ms?: number }) => void>();

  const note_service = new NoteService(
    notes_port,
    index_port,
    {} as AssetsPort,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    editor_service,
    () => 1,
    null,
    on_file_written,
  );

  const on_paths_moved = vi.fn();
  register_note_actions({
    on_paths_moved,
    registry,
    stores,
    services: { note: note_service, editor: editor_service } as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });

  stores.editor.set_open_note({
    meta: { ...note_meta(DRAFT_PATH), mtime_ms: 0 },
    markdown: as_markdown_text("# Beta"),
    buffer_id: "beta-buffer",
    is_dirty: true,
  });
  stores.ui.save_note_dialog = {
    open: true,
    folder_path: "docs",
    new_path: TARGET_PATH,
    show_overwrite_confirm: false,
    is_checking_existence: false,
    source: "manual",
  };

  return {
    registry,
    stores,
    notes_port,
    index_port,
    note_service,
    on_file_written,
    on_paths_moved,
  };
}

function never_resolves(): Promise<void> {
  return new Promise<void>(() => {});
}

describe("saving an untitled note from the save dialog", () => {
  it("closes the dialog while the index upsert is still pending", async () => {
    const { registry, stores, notes_port, index_port, on_file_written } =
      setup();
    notes_port.create_note = vi.fn().mockResolvedValue(note_meta());
    const upsert_note = vi.fn().mockImplementation(never_resolves);
    index_port.upsert_note = upsert_note;

    await registry.execute(ACTION_IDS.note_confirm_save);

    expect(stores.ui.save_note_dialog.open).toBe(false);
    expect(stores.editor.open_note?.meta.path).toBe(TARGET_PATH);
    expect(stores.editor.open_note?.is_dirty).toBe(false);
    expect(upsert_note).toHaveBeenCalledWith(
      stores.vault.vault?.id,
      TARGET_PATH,
    );
    expect(on_file_written).toHaveBeenCalledWith(TARGET_PATH, {
      mtime_ms: 700,
    });
  });

  it.each([
    ACTION_IDS.note_confirm_save,
    ACTION_IDS.note_confirm_save_overwrite,
    ACTION_IDS.note_retry_save,
  ])("reports the new path of the note (%s)", async (action_id) => {
    const { registry, notes_port, on_paths_moved } = setup();
    notes_port.create_note = vi.fn().mockResolvedValue(note_meta());

    await registry.execute(action_id);

    expect(on_paths_moved.mock.calls).toEqual([
      [[{ from: DRAFT_PATH, to: TARGET_PATH }]],
    ]);
  });

  it("reports no new path when the save fails", async () => {
    const { registry, notes_port, on_paths_moved } = setup();
    notes_port.create_note = vi.fn().mockRejectedValue(new Error("disk full"));

    await registry.execute(ACTION_IDS.note_confirm_save);

    expect(on_paths_moved).not.toHaveBeenCalled();
  });

  it("returns saved from the service without waiting for the upsert", async () => {
    const { note_service, notes_port, index_port } = setup();
    notes_port.create_note = vi.fn().mockResolvedValue(note_meta());
    index_port.upsert_note = vi.fn().mockImplementation(never_resolves);

    const result = await note_service.save_note(TARGET_PATH, false);

    expect(result).toEqual({ status: "saved", saved_path: TARGET_PATH });
  });

  it("stays saved when the background upsert rejects", async () => {
    const { note_service, notes_port, index_port, stores } = setup();
    notes_port.create_note = vi.fn().mockResolvedValue(note_meta());
    index_port.upsert_note = vi.fn().mockRejectedValue(new Error("db busy"));

    const result = await note_service.save_note(TARGET_PATH, false);
    await Promise.resolve();

    expect(result.status).toBe("saved");
    expect(stores.op.get("note.save").status).toBe("success");
  });

  it("closes the dialog on overwrite while the upsert is still pending", async () => {
    const { registry, stores, notes_port, index_port } = setup();
    notes_port.create_note = vi
      .fn()
      .mockRejectedValue(new Error("note already exists"));
    notes_port.write_note = vi.fn().mockResolvedValue(800);
    notes_port.read_note = vi.fn().mockResolvedValue({
      meta: { ...note_meta(), mtime_ms: 800 },
      markdown: as_markdown_text("# Beta"),
    });
    index_port.upsert_note = vi.fn().mockImplementation(never_resolves);

    await registry.execute(ACTION_IDS.note_confirm_save_overwrite);

    expect(stores.ui.save_note_dialog.open).toBe(false);
    expect(stores.editor.open_note?.meta.path).toBe(TARGET_PATH);
  });

  it("keeps the dialog open and reports failed when the create fails", async () => {
    const { registry, stores, notes_port, index_port, note_service } = setup();
    notes_port.create_note = vi.fn().mockRejectedValue(new Error("disk full"));
    const upsert_note = vi.fn().mockResolvedValue(undefined);
    index_port.upsert_note = upsert_note;

    await registry.execute(ACTION_IDS.note_confirm_save);

    expect(stores.ui.save_note_dialog.open).toBe(true);
    expect(stores.op.get("note.save").status).toBe("error");
    expect(stores.editor.open_note?.meta.path).toBe(DRAFT_PATH);
    expect(upsert_note).not.toHaveBeenCalled();

    const result = await note_service.save_note(TARGET_PATH, false);
    expect(result).toEqual({ status: "failed", error: "disk full" });
  });
});

describe("a new note for a folder", () => {
  function setup_new_note() {
    const ctx = setup();
    ctx.stores.editor.clear_open_note();
    ctx.stores.ui.save_note_dialog = {
      ...ctx.stores.ui.save_note_dialog,
      open: false,
      folder_path: "",
      new_path: null,
    };
    const folders = ["docs", "archive"];
    ctx.notes_port._mock_folders.set(create_test_vault().id, folders);
    ctx.stores.notes.set_folder_paths(folders);
    ctx.stores.ui.set_selected_folder_path("docs");
    return ctx;
  }

  async function save_dialog_folder(ctx: ReturnType<typeof setup>) {
    await ctx.registry.execute(ACTION_IDS.note_request_save);
    const { open, folder_path, new_path } = ctx.stores.ui.save_note_dialog;
    expect(open).toBe(true);
    return { folder_path, new_path };
  }

  it("suggests that folder, also after the selected folder changes", async () => {
    const ctx = setup_new_note();

    await ctx.registry.execute(ACTION_IDS.note_create, "archive");
    ctx.stores.ui.set_selected_folder_path("docs");

    expect(await save_dialog_folder(ctx)).toEqual({
      folder_path: "archive",
      new_path: "archive/Untitled-1.md",
    });
  });

  it("keeps the folder of each draft", async () => {
    const ctx = setup_new_note();

    await ctx.registry.execute(ACTION_IDS.note_create, "archive");
    const archive_draft = ctx.stores.editor.open_note;
    await ctx.registry.execute(ACTION_IDS.note_create);
    expect((await save_dialog_folder(ctx)).folder_path).toBe("docs");

    const cached = ctx.stores.tab.get_cached_note(
      String(archive_draft?.meta.path),
    );
    if (!cached) throw new Error("the first draft is not cached");
    ctx.stores.editor.set_open_note(cached);
    expect((await save_dialog_folder(ctx)).folder_path).toBe("archive");
  });

  it("saves the note in that folder", async () => {
    const ctx = setup_new_note();

    await ctx.registry.execute(ACTION_IDS.note_create, "archive");
    await ctx.registry.execute(ACTION_IDS.note_request_save);
    await ctx.registry.execute(ACTION_IDS.note_confirm_save);

    expect(ctx.stores.editor.open_note?.meta.path).toBe(
      "archive/Untitled-1.md",
    );
  });

  it("uses the selected folder when the folder of the draft is gone", async () => {
    const ctx = setup_new_note();

    await ctx.registry.execute(ACTION_IDS.note_create, "archive");
    ctx.stores.notes.remove_folder("archive");

    expect((await save_dialog_folder(ctx)).folder_path).toBe("docs");
  });

  it("uses the selected folder when the command gives no folder", async () => {
    const ctx = setup_new_note();

    await ctx.registry.execute(ACTION_IDS.note_create);

    expect((await save_dialog_folder(ctx)).folder_path).toBe("docs");
  });
});
