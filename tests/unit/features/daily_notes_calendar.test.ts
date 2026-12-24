/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import {
  clear_mock_app_context,
  set_mock_app_context,
} from "../helpers/mock_app_context";
import { create_test_vault, vault_store_for } from "../helpers/test_fixtures";
import { use_time_zone } from "../helpers/time_zone";
import type { AppContext } from "$lib/app/di/create_app_context";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import { DailyNotesService, DailyNotesStore } from "$lib/features/daily_notes";
import { NotesStore } from "$lib/features/note";
import type { NotesPort } from "$lib/features/note";
import { SearchStore } from "$lib/features/search";
import { create_daily_notes_dates_reactor } from "$lib/reactors/daily_notes_dates.reactor.svelte";
import { as_note_path } from "$lib/shared/types/ids";
import type { VaultId } from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import DailyNotesPanel from "$lib/features/daily_notes/ui/daily_notes_panel.svelte";

const EMPTY_TEXT = "No daily notes yet";

function note_at(path: string): NoteMeta {
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name: path,
    title: path,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function create_harness(indexed: Record<string, string[]>) {
  const vault = vault_store_for("v1");
  const ui = new UIStore();
  ui.set_editor_settings({
    ...ui.editor_settings,
    daily_notes_folder: "Journal",
    daily_note_name_format: "%Y-%m-%d",
    daily_note_subfolder_format: "none",
  });
  const search = new SearchStore();
  const notes = new NotesStore();
  const daily_notes = new DailyNotesStore();
  const list_note_paths_by_prefix = vi.fn((vault_id: string, prefix: string) =>
    Promise.resolve(
      (indexed[vault_id] ?? []).filter((path) => path.startsWith(prefix)),
    ),
  );
  const service = new DailyNotesService(
    {} as NotesPort,
    vault,
    notes,
    () => Date.now(),
    vi.fn(),
    { list_note_paths_by_prefix },
    daily_notes,
  );
  set_mock_app_context({
    stores: { ui, notes, vault, daily_notes },
    action_registry: { execute: vi.fn() },
  } as unknown as Partial<AppContext>);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(DailyNotesPanel, { target });
  const stop = create_daily_notes_dates_reactor(
    vault,
    ui,
    search,
    notes,
    service,
  );
  cleanups.push(() => {
    stop();
    void unmount(app);
  });
  return { vault, ui, search, notes, target, list_note_paths_by_prefix };
}

const cleanups: (() => void)[] = [];

async function settle() {
  flushSync();
  await vi.advanceTimersByTimeAsync(1000);
  flushSync();
}

function marked_days(target: HTMLElement): string[] {
  return [...target.querySelectorAll(".DailyNotesCalendar__day--has-note")].map(
    (day) => day.textContent.trim(),
  );
}

describe("daily notes calendar", () => {
  use_time_zone("America/New_York");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 12, 0));
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    document.body.innerHTML = "";
    clear_mock_app_context();
    vi.useRealTimers();
  });

  it("moves the mark of today at midnight, also after the computer sleeps", async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    const { ui, target } = create_harness({ v1: [] });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    flushSync();
    const today = () =>
      [...target.querySelectorAll(".DailyNotesCalendar__day--today")].map(
        (day) => day.textContent.trim(),
      );
    expect(today()).toEqual(["22"]);

    await vi.advanceTimersByTimeAsync(90_000);
    flushSync();
    expect(today()).toEqual(["23"]);

    vi.setSystemTime(new Date(2026, 11, 25, 8, 0));
    await vi.advanceTimersByTimeAsync(60_000);
    flushSync();
    expect(today()).toEqual(["25"]);
  });

  it("marks each daily note of a folder that the tree did not load", async () => {
    const { ui, target } = create_harness({
      v1: ["Journal/2026-12-01.md", "Journal/2026-12-15.md", "Other/a.md"],
    });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    expect(marked_days(target)).toEqual(["1", "15"]);
    expect(target.textContent).not.toContain(EMPTY_TEXT);
  });

  it("marks daily notes in year and month folders", async () => {
    const { ui, target } = create_harness({
      v1: ["Journal/2026/12/2026-12-09.md"],
    });
    ui.set_editor_settings({
      ...ui.editor_settings,
      daily_note_subfolder_format: "year_month",
    });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    expect(marked_days(target)).toEqual(["9"]);
  });

  it("marks daily notes at the vault root", async () => {
    const { ui, target } = create_harness({ v1: ["2026-12-09.md"] });
    ui.set_editor_settings({ ...ui.editor_settings, daily_notes_folder: "" });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    expect(marked_days(target)).toEqual(["9"]);
  });

  it("marks a new note before the index has it", async () => {
    const { ui, notes, target } = create_harness({ v1: [] });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();
    expect(target.textContent).toContain(EMPTY_TEXT);

    notes.add_note(note_at("Journal/2026-12-22.md"));
    flushSync();

    expect(marked_days(target)).toEqual(["22"]);
    expect(target.textContent).not.toContain(EMPTY_TEXT);
  });

  it("removes the mark of a deleted note", async () => {
    const indexed = { v1: ["Journal/2026-12-22.md"] };
    const { ui, notes, target } = create_harness(indexed);
    notes.add_note(note_at("Journal/2026-12-22.md"));
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();
    expect(marked_days(target)).toEqual(["22"]);

    indexed.v1 = [];
    notes.remove_note(as_note_path("Journal/2026-12-22.md"));
    await settle();

    expect(marked_days(target)).toEqual([]);
  });

  it("marks the notes that an index run adds", async () => {
    const indexed: Record<string, string[]> = { v1: [] };
    const { ui, search, target } = create_harness(indexed);
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    indexed["v1"] = ["Journal/2026-12-03.md"];
    search.index_completions += 1;
    await settle();

    expect(marked_days(target)).toEqual(["3"]);
  });

  it("uses a changed folder setting", async () => {
    const { ui, target } = create_harness({
      v1: ["Journal/2026-12-01.md", "Diary/2026-12-02.md"],
    });
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    ui.set_editor_settings({
      ...ui.editor_settings,
      daily_notes_folder: "Diary",
    });
    await settle();

    expect(marked_days(target)).toEqual(["2"]);
  });

  it("shows no mark of the previous vault, also when its answer is late", async () => {
    const { vault, ui, target, list_note_paths_by_prefix } = create_harness({
      v2: ["Journal/2026-12-07.md"],
    });
    let answer_late: (paths: string[]) => void = () => {};
    list_note_paths_by_prefix.mockReturnValueOnce(
      new Promise((resolve) => {
        answer_late = resolve;
      }),
    );
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    vault.set_vault(create_test_vault({ id: "v2" as VaultId }));
    await settle();
    answer_late(["Journal/2026-12-01.md"]);
    await settle();

    expect(marked_days(target)).toEqual(["7"]);
  });

  it("does not say that there are no notes when the index fails", async () => {
    const { ui, target, list_note_paths_by_prefix } = create_harness({});
    list_note_paths_by_prefix.mockRejectedValueOnce(new Error("index locked"));
    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();

    expect(target.textContent).not.toContain(EMPTY_TEXT);
  });

  it("reads the index only while the view is visible", async () => {
    const { ui, search, list_note_paths_by_prefix } = create_harness({});
    search.index_completions += 1;
    await settle();
    expect(list_note_paths_by_prefix).not.toHaveBeenCalled();

    ui.show_view(SIDEBAR_VIEWS.daily_notes);
    await settle();
    expect(list_note_paths_by_prefix).toHaveBeenCalledTimes(1);

    ui.hide_view(SIDEBAR_VIEWS.daily_notes);
    search.index_completions += 1;
    await settle();
    expect(list_note_paths_by_prefix).toHaveBeenCalledTimes(1);
  });
});
