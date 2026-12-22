import { describe, it, expect, vi } from "vitest";
import { DailyNotesService } from "$lib/features/daily_notes/application/daily_notes_service";
import { DailyNotesStore } from "$lib/features/daily_notes";
import { VaultStore } from "$lib/features/vault";
import { NotesStore } from "$lib/features/note";
import type { NotesPort } from "$lib/features/note";
import { create_test_vault } from "../helpers/test_fixtures";
import type { NoteId, NotePath } from "$lib/shared/types/ids";

function make_notes_port_mock(): NotesPort {
  return {
    create_note: vi.fn().mockImplementation((_vid: unknown, path: string) => ({
      id: path as NoteId,
      path: path as NotePath,
      name: path.split("/").pop()?.replace(".md", "") ?? "",
      title: "",
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    })),
    create_folder: vi.fn().mockResolvedValue(undefined),
    list_notes: vi.fn(),
    list_folders: vi.fn(),
    read_note: vi.fn(),
    write_note: vi.fn(),
    write_and_index_note: vi.fn(),
    rename_note: vi.fn(),
    delete_note: vi.fn(),
    rename_folder: vi.fn(),
    delete_folder: vi.fn(),
    list_folder_contents: vi.fn(),
    get_file_info: vi.fn(),
    list_files: vi.fn(),
  } as unknown as NotesPort;
}

function make_service() {
  const vault_store = new VaultStore();
  const notes_store = new NotesStore();
  const notes_port = make_notes_port_mock();
  const now_ms = () => 1745452800000;
  const on_file_written = vi.fn();

  const service = new DailyNotesService(
    notes_port,
    vault_store,
    notes_store,
    now_ms,
    on_file_written,
    { list_note_paths_by_prefix: vi.fn().mockResolvedValue([]) },
    new DailyNotesStore(),
  );

  return { service, vault_store, notes_store, notes_port, on_file_written };
}

describe("DailyNotesService", () => {
  it("returns null when no vault is active", async () => {
    const { service } = make_service();
    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );
    expect(result).toBeNull();
  });

  it("creates note with flat layout by default", async () => {
    const { service, vault_store } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(result).toBe("Journal/2026-04-23.md");
  });

  // The watcher sees the create as an external change unless it is armed
  // first; on a slow (iCloud) vault that raised a false conflict card.
  it("arms the watcher before creating the note", async () => {
    const { service, vault_store, notes_port, on_file_written } =
      make_service();
    vault_store.vault = create_test_vault();

    await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(on_file_written).toHaveBeenCalledWith("Journal/2026-04-23.md");
    expect(on_file_written.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(notes_port.create_note).mock.invocationCallOrder[0]!,
    );
  });

  it("does not arm the watcher for a note already in the store", async () => {
    const { service, vault_store, notes_store, on_file_written } =
      make_service();
    vault_store.vault = create_test_vault();
    await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );
    on_file_written.mockClear();

    await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(notes_store.notes).toHaveLength(1);
    expect(on_file_written).not.toHaveBeenCalled();
  });

  it("creates note with year subfolder", async () => {
    const { service, vault_store } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "year",
    );

    expect(result).toBe("Journal/2026/2026-04-23.md");
  });

  it("creates note with year_month subfolder", async () => {
    const { service, vault_store } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "year_month",
    );

    expect(result).toBe("Journal/2026/04/2026-04-23.md");
  });

  it("returns existing path without creating", async () => {
    const { service, vault_store, notes_store } = make_service();
    vault_store.vault = create_test_vault();
    notes_store.add_note({
      id: "Journal/2026-04-23.md" as NoteId,
      path: "Journal/2026-04-23.md" as NotePath,
      name: "2026-04-23",
      title: "2026-04-23",
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    });

    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(result).toBe("Journal/2026-04-23.md");
  });

  it("returns path when note exists on disk but not in store", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();
    (notes_port.create_note as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("note already exists"),
    );

    const result = await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(result).toBe("Journal/2026-04-23.md");
  });

  it("creates year and month folders for year_month format", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();

    await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "year_month",
    );

    const create_folder = notes_port.create_folder as ReturnType<typeof vi.fn>;
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "",
      "Journal",
    );
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "Journal",
      "2026",
    );
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "Journal/2026",
      "04",
    );
  });

  it("does not create year subfolder for flat format", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();

    await service.ensure_daily_note(
      "Journal",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "none",
    );

    const create_folder = notes_port.create_folder as ReturnType<typeof vi.fn>;
    expect(create_folder).toHaveBeenCalledTimes(1);
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "",
      "Journal",
    );
  });

  it("creates note at vault root when folder is empty", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
    );

    expect(result).toBe("2026-04-23.md");
    const create_folder = notes_port.create_folder as ReturnType<typeof vi.fn>;
    expect(create_folder).not.toHaveBeenCalled();
  });

  it("creates year subfolder at vault root when folder is empty", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "year",
    );

    expect(result).toBe("2026/2026-04-23.md");
    const create_folder = notes_port.create_folder as ReturnType<typeof vi.fn>;
    expect(create_folder).toHaveBeenCalledTimes(1);
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "",
      "2026",
    );
  });

  it("creates year_month subfolders at vault root when folder is empty", async () => {
    const { service, vault_store, notes_port } = make_service();
    vault_store.vault = create_test_vault();

    const result = await service.ensure_daily_note(
      "",
      "%Y-%m-%d",
      new Date(2026, 3, 23),
      "year_month",
    );

    expect(result).toBe("2026/04/2026-04-23.md");
    const create_folder = notes_port.create_folder as ReturnType<typeof vi.fn>;
    expect(create_folder).toHaveBeenCalledTimes(2);
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "",
      "2026",
    );
    expect(create_folder).toHaveBeenCalledWith(
      vault_store.vault!.id,
      "2026",
      "04",
    );
  });
});
