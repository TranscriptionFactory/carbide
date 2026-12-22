import type { NotesPort } from "$lib/features/note";
import type { WorkspaceIndexPort } from "$lib/features/search";
import type { DailyNotesStore } from "$lib/features/daily_notes/state/daily_notes_store.svelte";
import type { VaultStore } from "$lib/features/vault";
import type { NotesStore } from "$lib/features/note";
import { daily_note_path } from "$lib/features/daily_notes/domain/daily_note_path";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { create_logger } from "$lib/shared/utils/logger";
import { local_date_key } from "$lib/shared/utils/local_date";
import type { DailyNoteSubfolderFormat } from "$lib/shared/types/editor_settings";

function build_daily_frontmatter(title: string, now_ms: number): string {
  const date = local_date_key(new Date(now_ms));
  return `---\ntitle: "${title}"\ndate_created: ${date}\n---\n\n`;
}

const log = create_logger("daily_notes_service");

export class DailyNotesService {
  private refresh_revision = 0;

  constructor(
    private notes_port: NotesPort,
    private vault_store: VaultStore,
    private notes_store: NotesStore,
    private now_ms: () => number,
    private on_file_written: (path: string) => void,
    private index_port: Pick<WorkspaceIndexPort, "list_note_paths_by_prefix">,
    private daily_notes_store: DailyNotesStore,
  ) {}

  async refresh_indexed_notes(folder: string): Promise<void> {
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    const revision = ++this.refresh_revision;
    try {
      const paths = await this.index_port.list_note_paths_by_prefix(
        vault_id,
        folder ? `${folder}/` : "",
      );
      if (revision !== this.refresh_revision) return;
      this.daily_notes_store.set_indexed({ vault_id, folder, paths });
    } catch (error) {
      log.from_error("Failed to list daily notes", error);
    }
  }

  async ensure_daily_note(
    folder: string,
    name_format: string,
    date: Date,
    subfolder_format: DailyNoteSubfolderFormat = "none",
  ): Promise<string | null> {
    const vault = this.vault_store.vault;
    if (!vault) return null;

    const path = daily_note_path(folder, name_format, date, subfolder_format);
    const existing = this.notes_store.notes.find((n) => n.path === path);
    if (existing) return path;

    if (folder) {
      try {
        await this.notes_port.create_folder(vault.id, "", folder);
      } catch {
        // folder may already exist
      }
    }

    if (subfolder_format === "year" || subfolder_format === "year_month") {
      const year_parent = folder || "";
      try {
        await this.notes_port.create_folder(
          vault.id,
          year_parent,
          String(date.getFullYear()),
        );
      } catch {
        // folder may already exist
      }
    }

    if (subfolder_format === "year_month") {
      const year_dir = folder
        ? `${folder}/${String(date.getFullYear())}`
        : String(date.getFullYear());
      try {
        await this.notes_port.create_folder(
          vault.id,
          year_dir,
          String(date.getMonth() + 1).padStart(2, "0"),
        );
      } catch {
        // folder may already exist
      }
    }

    const title = path.replace(/\.md$/, "").split("/").pop() ?? "";
    const markdown = build_daily_frontmatter(title, this.now_ms());
    try {
      this.on_file_written(path);
      const note = await this.notes_port.create_note(
        vault.id,
        as_note_path(path),
        as_markdown_text(markdown),
      );
      this.notes_store.add_note(note);
    } catch (e) {
      if (String(e).includes("already exists")) {
        return path;
      }
      throw e;
    }

    return path;
  }
}
