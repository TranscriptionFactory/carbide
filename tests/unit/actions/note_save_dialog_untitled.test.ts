import { describe, expect, it, vi } from "vitest";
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
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());

  const notes_port = create_mock_notes_port();
  const index_port = create_mock_index_port();
  const editor_service = {
    flush: vi.fn().mockReturnValue(null),
    mark_clean: vi.fn(),
    rename_buffer: vi.fn(),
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

  register_note_actions({
    registry,
    stores,
    services: { note: note_service } as never,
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
