import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { register_omnibar_actions } from "$lib/features/search/application/omnibar_actions";
import { SearchService } from "$lib/features/search/application/search_service";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { CommandDefinition } from "$lib/features/search";
import type { OmnibarItem } from "$lib/shared/types/search";
import { create_test_note, create_test_vault } from "../helpers/test_fixtures";

const DEBOUNCE_MS = 150;

function harness(is_command_enabled: (c: CommandDefinition) => boolean) {
  const registry = new ActionRegistry();
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  const search_notes = vi.fn().mockResolvedValue([]);
  const suggest_planned_links = vi.fn().mockResolvedValue([]);
  const list_all_tags = vi.fn().mockResolvedValue([]);
  const search = new SearchService(
    { search_notes, suggest_planned_links } as never,
    stores.vault,
    new OpStore(),
    () => 1,
    is_command_enabled,
    { list_note_paths_by_prefix: vi.fn().mockResolvedValue([]) } as never,
    undefined,
    undefined,
    { list_all_tags } as never,
    {} as never,
  );
  stores.ui.set_editor_settings({
    ...stores.ui.editor_settings,
    semantic_omnibar_enabled: false,
  });
  register_omnibar_actions({
    registry,
    stores,
    services: { search } as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });
  const spy = (id: string) => {
    const execute = vi.fn();
    registry.register({ id, label: id, execute });
    return execute;
  };
  const note_create = spy(ACTION_IDS.note_create);
  const git_push = spy(ACTION_IDS.git_push);
  const run = (id: string, ...args: unknown[]) => registry.execute(id, ...args);
  const type = async (query: string) => {
    await run(ACTION_IDS.omnibar_set_query, query);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
  };
  const found = (...titles: string[]) => {
    search_notes.mockResolvedValue(
      titles.map((title) => ({
        note: create_test_note(`notes/${title}`, title),
        score: 1,
      })),
    );
  };
  const created_titles = () =>
    stores.search.omnibar_items.flatMap((item) =>
      item.kind === "create_note" ? [item.title] : [],
    );
  return {
    stores,
    run,
    type,
    found,
    created_titles,
    search_notes,
    suggest_planned_links,
    list_all_tags,
    note_create,
    git_push,
  };
}

const without_commands = () => harness(() => false);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Create note row", () => {
  it("is the only row when nothing matches", async () => {
    const h = without_commands();
    await h.type("  Garden plan ");
    expect(h.stores.search.omnibar_items).toEqual([
      { kind: "create_note", title: "Garden plan" },
    ]);
  });

  it.each(["relevance", "name", "recency"])(
    "comes after the hits in the %s order",
    async (mode) => {
      const h = without_commands();
      h.found("Garden plan 2025", "Zebra garden");
      await h.type("garden");
      await h.run(ACTION_IDS.omnibar_set_sort_mode, mode);
      const kinds = h.stores.search.omnibar_items.map((item) => item.kind);
      expect(kinds).toEqual(["note", "note", "create_note"]);
    },
  );

  it("is not shown when a hit has the same title", async () => {
    const h = without_commands();
    h.found("Garden Plan");
    await h.type("garden plan");
    expect(h.created_titles()).toEqual([]);
  });

  it("is not shown when a loaded note that is no hit has the same name", async () => {
    const h = without_commands();
    h.stores.notes.add_note(create_test_note("deep/Garden", "Other title"));
    await h.type("garden");
    expect(h.created_titles()).toEqual([]);
  });

  it.each([
    ">zen",
    "#tag",
    "#planned x",
    "@heading",
    ":12",
    "title:garden",
    "content:garden",
    "path:work garden",
    'with "garden"',
    "notes with #garden",
    "",
  ])("is not shown for %j", async (query) => {
    const h = without_commands();
    await h.type(query);
    expect(h.created_titles()).toEqual([]);
  });

  it("is not shown in All Vaults", async () => {
    const h = without_commands();
    await h.run(ACTION_IDS.omnibar_set_scope, "all_vaults");
    await h.type("garden");
    expect(h.created_titles()).toEqual([]);
  });

  it("is not shown without a vault", async () => {
    const h = without_commands();
    h.stores.vault.clear();
    await h.type("garden");
    expect(h.created_titles()).toEqual([]);
  });

  it("follows the kind filter", async () => {
    const h = without_commands();
    await h.type("garden");
    await h.run(ACTION_IDS.omnibar_toggle_kind_filter, "settings");
    expect(h.created_titles()).toEqual([]);
    await h.run(ACTION_IDS.omnibar_toggle_kind_filter, "notes");
    expect(h.created_titles()).toEqual(["garden"]);
  });

  it("opens a new note with the typed title and closes the omnibar", async () => {
    const h = without_commands();
    await h.run(ACTION_IDS.omnibar_open);
    await h.type("Garden plan");
    await h.run(
      ACTION_IDS.omnibar_confirm_item,
      h.stores.search.omnibar_items[0],
    );
    expect(h.note_create.mock.calls).toEqual([[{ title: "Garden plan" }]]);
    expect(h.stores.ui.omnibar.open).toBe(false);
  });

  it("creates the note in the folder of the search", async () => {
    const h = without_commands();
    await h.run(ACTION_IDS.omnibar_set_folder_scope, "Work");
    await h.type("Garden plan");
    await h.run(
      ACTION_IDS.omnibar_confirm_item,
      h.stores.search.omnibar_items.at(-1),
    );
    expect(h.note_create.mock.calls).toEqual([
      [{ title: "Garden plan", folder: "Work" }],
    ]);
  });

  it("is not run by an Enter that came before the search ended", async () => {
    const h = without_commands();
    await h.run(ACTION_IDS.omnibar_set_query, "Garden plan");
    await h.run(ACTION_IDS.omnibar_confirm_item, null);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(h.created_titles()).toEqual(["Garden plan"]);
    expect(h.note_create).not.toHaveBeenCalled();
  });
});

describe("a failed search", () => {
  const failed = (h: ReturnType<typeof harness>) =>
    h.stores.ui.omnibar.search_failed;

  it("is marked as failed and offers no Create note row", async () => {
    const h = without_commands();
    h.search_notes.mockRejectedValue(new Error("index is locked"));
    await h.type("garden");
    expect(failed(h)).toBe(true);
    expect(h.created_titles()).toEqual([]);
  });

  it.each([
    ["#planned x", "suggest_planned_links"],
    ["#", "list_all_tags"],
  ] as const)("is marked as failed for %j", async (query, backend) => {
    const h = without_commands();
    h[backend].mockRejectedValue(new Error("index is locked"));
    await h.type(query);
    expect(failed(h)).toBe(true);
  });

  it("is marked as failed in All Vaults", async () => {
    const h = without_commands();
    h.search_notes.mockRejectedValue(new Error("index is locked"));
    await h.run(ACTION_IDS.omnibar_set_scope, "all_vaults");
    await h.type("garden");
    expect(failed(h)).toBe(true);
  });

  it("is cleared by the next edit, by a good search and by close", async () => {
    const h = without_commands();
    h.search_notes.mockRejectedValueOnce(new Error("index is locked"));
    await h.type("garden");
    expect(failed(h)).toBe(true);
    await h.run(ACTION_IDS.omnibar_set_query, "garden");
    expect(failed(h)).toBe(false);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(failed(h)).toBe(false);
    expect(h.created_titles()).toEqual(["garden"]);

    h.search_notes.mockRejectedValueOnce(new Error("index is locked"));
    await h.type("garden 2");
    await h.run(ACTION_IDS.omnibar_close);
    expect(failed(h)).toBe(false);
  });

  it("does not run a command for an Enter that came before the failure", async () => {
    const h = harness((command) => command.id === "git_push");
    h.search_notes.mockRejectedValue(new Error("index is locked"));
    await h.run(ACTION_IDS.omnibar_set_query, "git push");
    await h.run(ACTION_IDS.omnibar_confirm_item, null);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(
      h.stores.search.omnibar_items.map((item: OmnibarItem) => item.kind),
    ).toEqual(["command"]);
    expect(h.git_push).not.toHaveBeenCalled();
  });
});
