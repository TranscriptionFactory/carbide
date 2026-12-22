import { describe, expect, it, vi } from "vitest";
import { create_untitled_open_note, NotesStore } from "$lib/features/note";
import type { NotesPort } from "$lib/features/note";
import { DailyNotesService, DailyNotesStore } from "$lib/features/daily_notes";
import { build_clip_frontmatter } from "$lib/features/clip";
import { VaultStore } from "$lib/features/vault";
import { create_test_vault } from "../helpers/test_fixtures";
import { TEST_TIME_ZONES, use_time_zone } from "../helpers/time_zone";

const TIMES_OF_DAY = [
  [0, 5],
  [23, 55],
] as const;

async function daily_note_markdown(now: Date): Promise<string> {
  const vault_store = new VaultStore();
  vault_store.vault = create_test_vault();
  const create_note = vi.fn((_vault_id, path: string, _markdown: string) =>
    Promise.resolve({ id: path, path }),
  );
  const service = new DailyNotesService(
    { create_note, create_folder: vi.fn() } as unknown as NotesPort,
    vault_store,
    new NotesStore(),
    () => now.getTime(),
    vi.fn(),
    { list_note_paths_by_prefix: vi.fn() },
    new DailyNotesStore(),
  );
  await service.ensure_daily_note("Journal", "%Y-%m-%d", now);
  return create_note.mock.calls[0]?.[2] ?? "";
}

describe.each(TEST_TIME_ZONES)("date_created in %s", (time_zone) => {
  use_time_zone(time_zone);

  it.each(TIMES_OF_DAY)(
    "a new note at %i:%i has the local day",
    (hour, minute) => {
      const note = create_untitled_open_note({
        open_titles: [],
        now_ms: new Date(2026, 11, 22, hour, minute).getTime(),
      });
      expect(note.markdown).toContain("date_created: 2026-12-22\n");
    },
  );

  it.each(TIMES_OF_DAY)(
    "a daily note at %i:%i has the same day in its name and its date_created",
    async (hour, minute) => {
      const markdown = await daily_note_markdown(
        new Date(2026, 11, 22, hour, minute),
      );
      expect(markdown).toContain('title: "2026-12-22"\n');
      expect(markdown).toContain("date_created: 2026-12-22\n");
    },
  );

  it.each(TIMES_OF_DAY)(
    "a clipped note at %i:%i has the local day",
    (hour, minute) => {
      const markdown = build_clip_frontmatter(
        "Page",
        "https://example.com",
        new Date(2026, 11, 22, hour, minute),
      );
      expect(markdown).toContain("date_created: 2026-12-22\n");
    },
  );
});
