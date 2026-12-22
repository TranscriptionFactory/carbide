import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import {
  register_omnibar_actions,
  run_palette_command,
} from "$lib/features/search/application/omnibar_actions";
import type { OmnibarItem } from "$lib/shared/types/search";
import { create_test_note } from "../helpers/test_fixtures";

type SearchResult = { domain: string; items: OmnibarItem[] };

const DEBOUNCE_MS = 150;

const git_push: OmnibarItem = {
  kind: "command",
  command: {
    id: "git_push",
    label: "Git Push",
    description: "",
    keywords: [],
    icon: "git-branch",
  },
  score: 0,
};

function note_item(name: string): OmnibarItem {
  return { kind: "note", note: create_test_note(`${name}.md`, name), score: 1 };
}

function harness() {
  const registry = new ActionRegistry();
  const stores = create_app_stores();
  const pending = new Map<
    string,
    { resolve: (result: SearchResult) => void; reject: (e: Error) => void }
  >();
  const search = {
    search_commands: vi.fn(() => [git_push]),
    search_omnibar: vi.fn(
      (query: string) =>
        new Promise<SearchResult>((resolve, reject) => {
          pending.set(query, { resolve, reject });
        }),
    ),
    search_notes_all_vaults: vi.fn(),
    reset_search_notes_operation: vi.fn(),
  };
  register_omnibar_actions({
    registry,
    stores,
    services: { search } as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });
  const open_note = vi.fn();
  registry.register({
    id: ACTION_IDS.note_open,
    label: "Open",
    execute: open_note,
  });

  const run = (id: string, ...args: unknown[]) => registry.execute(id, ...args);
  const land = async (query: string, names: string[]) => {
    const entry = pending.get(query);
    if (!entry) throw new Error(`No search is running for "${query}"`);
    entry.resolve({ domain: "notes", items: names.map(note_item) });
    await vi.advanceTimersByTimeAsync(0);
  };
  const type = async (query: string) => {
    await run(ACTION_IDS.omnibar_set_query, query);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
  };
  const press_enter = () => run(ACTION_IDS.omnibar_confirm_item, null);
  const opened = () =>
    open_note.mock.calls.map(
      ([arg]) => (arg as { note_path: string }).note_path,
    );
  const titles = () =>
    stores.search.omnibar_items.map((item) =>
      item.kind === "note" ? item.note.title : item.kind,
    );
  return {
    stores,
    search,
    pending,
    run,
    land,
    type,
    press_enter,
    opened,
    titles,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("opening the omnibar", () => {
  it.each([">zen", ">", "  >zen"])(
    "drops the command query %j and starts clean",
    async (query) => {
      const h = harness();
      await h.type(query);
      await h.run(ACTION_IDS.omnibar_close);

      await h.run(ACTION_IDS.omnibar_open);

      expect(h.stores.ui.omnibar.query).toBe("");
      expect(h.stores.ui.omnibar.is_searching).toBe(false);
      expect(h.stores.search.omnibar_items).toEqual([git_push]);
    },
  );

  it("keeps a note query and treats the old rows as unconfirmed until its search ends", async () => {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.type("alpha");
    await h.land("alpha", ["alpha"]);
    await h.run(ACTION_IDS.omnibar_set_query, "beta");
    await h.run(ACTION_IDS.omnibar_close);

    await h.run(ACTION_IDS.omnibar_open);

    expect(h.stores.ui.omnibar.query).toBe("beta");
    expect(h.stores.ui.omnibar.is_searching).toBe(true);
    await h.press_enter();
    await h.land("beta", ["beta"]);
    expect(h.opened()).toEqual(["beta.md"]);
  });

  it.each([ACTION_IDS.omnibar_toggle, ACTION_IDS.omnibar_open])(
    "%s offers only the available commands",
    async (action_id) => {
      const h = harness();
      await h.run(action_id);
      expect(h.stores.search.omnibar_items).toEqual([git_push]);
    },
  );

  it("offers the available commands again after the query is erased or the scope returns", async () => {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.type("alpha");
    await h.land("alpha", ["alpha"]);
    await h.run(ACTION_IDS.omnibar_set_query, "");
    expect(h.stores.search.omnibar_items).toEqual([git_push]);

    await h.run(ACTION_IDS.omnibar_set_scope, "all_vaults");
    await h.run(ACTION_IDS.omnibar_set_scope, "current_vault");
    expect(h.stores.search.omnibar_items).toEqual([git_push]);

    await h.run(ACTION_IDS.omnibar_set_query, ">");
    expect(h.stores.search.omnibar_items).toEqual([git_push]);
    expect(h.stores.ui.omnibar.is_searching).toBe(false);
  });
});

describe("the command palette with a kind filter", () => {
  it.each(["notes", "folders", "settings"])(
    "lists the commands when the filter %s is on",
    async (filter) => {
      const h = harness();
      await h.run(ACTION_IDS.omnibar_open);
      await h.run(ACTION_IDS.omnibar_toggle_kind_filter, filter);
      await h.run(ACTION_IDS.omnibar_close);

      await h.run(ACTION_IDS.omnibar_toggle);
      expect(h.stores.search.omnibar_items).toEqual([git_push]);

      await h.type(">git");
      h.pending.get(">git")?.resolve({ domain: "commands", items: [git_push] });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.stores.search.omnibar_items).toEqual([git_push]);
    },
  );

  it("applies the filter again to a note query", async () => {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.run(ACTION_IDS.omnibar_toggle_kind_filter, "commands");
    await h.run(ACTION_IDS.omnibar_set_query, ">");
    await h.type("alpha");
    await h.land("alpha", ["alpha"]);

    expect(h.titles()).toEqual([]);
    expect(h.stores.ui.omnibar.kind_filters).toEqual(["commands"]);
  });
});

describe("Enter while a search runs", () => {
  async function with_alpha_listed() {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.type("alpha");
    await h.land("alpha", ["alpha"]);
    return h;
  }

  it("opens the first result of the typed query when it arrives late", async () => {
    const h = await with_alpha_listed();
    await h.run(ACTION_IDS.omnibar_set_query, "beta");
    await h.press_enter();
    expect(h.opened()).toEqual([]);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    await h.land("beta", ["beta", "beta two"]);

    expect(h.opened()).toEqual(["beta.md"]);
    expect(h.stores.ui.omnibar.open).toBe(false);
  });

  it("stays in the searching state when an older search ends first", async () => {
    const h = await with_alpha_listed();
    await h.type("bet");
    await h.run(ACTION_IDS.omnibar_set_query, "beta");
    await h.land("bet", ["bet"]);

    expect(h.stores.ui.omnibar.is_searching).toBe(true);
    expect(h.titles()).toEqual(["alpha"]);
    await h.press_enter();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    await h.land("beta", ["beta"]);
    expect(h.opened()).toEqual(["beta.md"]);
  });

  it.each([
    ["an edit", ACTION_IDS.omnibar_set_query, "beta two"],
    ["an arrow key", ACTION_IDS.omnibar_set_selected_index, 1],
    ["closing", ACTION_IDS.omnibar_close, undefined],
  ])("is cancelled by %s", async (_name, action_id, arg) => {
    const h = await with_alpha_listed();
    await h.type("beta");
    await h.press_enter();
    await h.run(action_id, arg);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    for (const query of h.pending.keys()) await h.land(query, [query]);

    expect(h.opened()).toEqual([]);
  });

  it("opens nothing when the query has no result", async () => {
    const h = await with_alpha_listed();
    await h.type("beta");
    await h.press_enter();
    await h.land("beta", []);

    expect(h.opened()).toEqual([]);
    expect(h.stores.ui.omnibar.open).toBe(true);
    await h.type("gamma");
    await h.land("gamma", ["gamma"]);
    expect(h.opened()).toEqual([]);
  });

  it("opens nothing when the search fails", async () => {
    const h = await with_alpha_listed();
    await h.run(ACTION_IDS.omnibar_set_query, "beta");
    await h.press_enter();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    h.pending.get("beta")?.reject(new Error("index is locked"));
    await vi.advanceTimersByTimeAsync(0);

    expect(h.opened()).toEqual([]);
    expect(h.titles()).toEqual([]);
    expect(h.stores.ui.omnibar.is_searching).toBe(false);
  });

  it("still opens a row that the user clicks", async () => {
    const h = await with_alpha_listed();
    await h.type("beta");
    await h.run(ACTION_IDS.omnibar_confirm_item, note_item("alpha"));
    expect(h.opened()).toEqual(["alpha.md"]);
  });
});

describe("folder scope", () => {
  it("ends when the omnibar closes", async () => {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.run(ACTION_IDS.omnibar_set_folder_scope, "Projects");
    await h.run(ACTION_IDS.omnibar_close);
    expect(h.stores.search.folder_scope).toBeNull();
  });

  it("ends when a result opens", async () => {
    const h = harness();
    await h.run(ACTION_IDS.omnibar_open);
    await h.run(ACTION_IDS.omnibar_set_folder_scope, "Projects");
    await h.run(ACTION_IDS.omnibar_confirm_item, note_item("alpha"));
    expect(h.stores.search.folder_scope).toBeNull();
  });
});

describe("run_palette_command", () => {
  it.each([
    ["sidebar_view:graph", ACTION_IDS.ui_set_sidebar_view, ["graph"]],
    [
      "use_dark_theme",
      ACTION_IDS.theme_commit_color_scheme_preference,
      ["dark"],
    ],
    ["reveal_in_file_tree", ACTION_IDS.filetree_reveal_note, []],
  ])("runs %s for the editor palette", async (id, action_id, args) => {
    const registry = new ActionRegistry();
    const execute = vi.fn();
    registry.register({ id: action_id, label: "a", execute });
    await run_palette_command(registry, id);
    expect(execute).toHaveBeenCalledExactlyOnceWith(...args);
  });
});

describe("commands with an argument", () => {
  it.each([
    ["use_dark_theme", "dark"],
    ["use_light_theme", "light"],
    ["use_system_theme", "system"],
  ])("%s commits the %s color scheme", async (id, preference) => {
    const registry = new ActionRegistry();
    const commit = vi.fn();
    registry.register({
      id: ACTION_IDS.theme_commit_color_scheme_preference,
      label: "c",
      execute: commit,
    });
    register_omnibar_actions({
      registry,
      stores: create_app_stores(),
      services: { search: { reset_search_notes_operation: vi.fn() } } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });
    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "command",
      command: { ...(git_push as { command: object }).command, id },
      score: 0,
    });
    expect(commit).toHaveBeenCalledExactlyOnceWith(preference);
  });
});
