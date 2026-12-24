/** @vitest-environment jsdom */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);

import { TextSelection } from "prosemirror-state";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import { set_mock_app_context } from "../../helpers/mock_app_context";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../../helpers/test_fixtures";
import PaneFindBar from "$lib/app/bootstrap/ui/pane_find_bar.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { register_find_in_file_actions } from "$lib/features/search/application/find_in_file_actions";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_find_in_file_reactor } from "$lib/reactors/find_in_file.reactor.svelte";

const MAIN = "cat one\n\ncat two\n\ncat three\n";
const SIDE = "a cat and a dog\n\ncat\n";

const callbacks = {
  on_internal_link_click: vi.fn(),
  on_external_link_click: vi.fn(),
  on_image_paste_requested: vi.fn(),
  on_file_drop_requested: vi.fn(),
};

function note(name: string, markdown: string) {
  return create_open_note_state(create_test_note(name, name), markdown);
}

function new_root() {
  return document.body.appendChild(document.createElement("div"));
}

async function open_two_panes() {
  const port = create_prosemirror_editor_port();
  const vault = new VaultStore();
  vault.set_vault(create_test_vault());
  const op = new OpStore();
  const ui = new UIStore();
  const search = new SearchStore();
  const tab = new TabStore();
  const editor_store = new EditorStore();
  const editor = new EditorService(port, vault, editor_store, op, callbacks);
  const main_note = note("main", MAIN);
  editor_store.set_open_note(main_note);
  await editor.mount({ root: new_root(), note: main_note });
  const secondary = new SecondaryEditorManager(port, vault, op, tab, callbacks);
  await secondary.mount(note("side", SIDE), new_root());

  const registry = new ActionRegistry();
  register_find_in_file_actions({
    registry,
    stores: { ui, search, tab },
    services: { editor },
    secondary_editor: () => secondary.get_editor(),
  } as never);
  const stop_reactor = create_find_in_file_reactor(
    ui,
    editor_store,
    editor,
    search,
    tab,
    undefined,
    secondary,
  );

  set_mock_app_context({
    stores: { ui, search },
    action_registry: registry,
  } as never);
  const bars = (["primary", "secondary"] as const).map((pane) => {
    const target = new_root();
    return {
      pane,
      target,
      app: mount(PaneFindBar, { target, props: { pane } }),
    };
  });
  flushSync();

  const view_of = (pane: "primary" | "secondary") => {
    const live = (
      pane === "primary" ? editor : secondary.get_editor()
    )?.get_editor_view();
    if (!live) throw new Error(`${pane}: no editor view`);
    return live;
  };
  const run = async (action: string, ...args: unknown[]) => {
    await registry.execute(action, ...args);
    flushSync();
  };

  return {
    ui,
    search,
    secondary,
    run,
    focus: (pane: "primary" | "secondary") => {
      tab.active_pane = pane;
      flushSync();
    },
    find: async (query: string) => {
      await run(ACTION_IDS.find_in_file_toggle);
      await run(ACTION_IDS.find_in_file_set_query, query);
    },
    select: (pane: "primary" | "secondary", from: number, to: number) => {
      const { state, dispatch } = view_of(pane);
      dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, from, to)),
      );
    },
    marks: (pane: "primary" | "secondary") =>
      view_of(pane).dom.querySelectorAll('[class*="find-"]').length,
    markdown: (pane: "primary" | "secondary") =>
      (pane === "primary" ? editor : secondary.get_editor())?.get_markdown(),
    shown_bars: () =>
      bars
        .filter(({ target }) =>
          target.querySelector('[data-testid="find-bar"]'),
        )
        .map(({ pane }) => pane),
    close: () => {
      for (const { app } of bars) void unmount(app);
      stop_reactor();
      secondary.destroy();
      editor.unmount();
    },
  };
}

let panes: Awaited<ReturnType<typeof open_two_panes>>;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(async () => {
  panes = await open_two_panes();
});

afterEach(() => {
  panes.close();
  document.body.innerHTML = "";
});

describe("Find with two panes", () => {
  it("searches the side pane when it has the focus", async () => {
    panes.focus("secondary");
    await panes.find("cat");

    expect(panes.shown_bars()).toEqual(["secondary"]);
    expect(panes.search.find_match_count).toBe(2);
    expect(panes.marks("secondary")).toBe(2);
    expect(panes.marks("primary")).toBe(0);
  });

  it("searches the main pane when it has the focus", async () => {
    await panes.find("cat");

    expect(panes.shown_bars()).toEqual(["primary"]);
    expect(panes.search.find_match_count).toBe(3);
    expect(panes.marks("secondary")).toBe(0);
  });

  it("replaces only in the pane that shows the bar", async () => {
    panes.focus("secondary");
    await panes.find("cat");
    await panes.run(ACTION_IDS.find_in_file_set_replace_text, "bird");
    await panes.run(ACTION_IDS.find_in_file_replace_one);
    expect(panes.markdown("secondary")).toBe("a bird and a dog\n\ncat\n");
    await panes.run(ACTION_IDS.find_in_file_replace_all);

    expect(panes.markdown("secondary")).toBe("a bird and a dog\n\nbird\n");
    expect(panes.markdown("primary")).toBe(MAIN);
  });

  it("stays in its pane when the focus goes to the other pane", async () => {
    panes.focus("secondary");
    await panes.find("cat");
    panes.focus("primary");
    await panes.run(ACTION_IDS.find_in_file_set_replace_text, "bird");
    await panes.run(ACTION_IDS.find_in_file_replace_all);

    expect(panes.shown_bars()).toEqual(["secondary"]);
    expect(panes.markdown("primary")).toBe(MAIN);
  });

  it("moves to the other pane with the find key, then closes", async () => {
    await panes.find("cat");
    panes.focus("secondary");
    await panes.run(ACTION_IDS.find_in_file_toggle);

    expect(panes.shown_bars()).toEqual(["secondary"]);
    expect(panes.search.find_match_count).toBe(2);
    expect(panes.marks("primary")).toBe(0);

    await panes.run(ACTION_IDS.find_in_file_toggle);
    expect(panes.shown_bars()).toEqual([]);
    expect(panes.marks("secondary")).toBe(0);
  });

  it("keeps the replace row when the replace key moves the bar", async () => {
    await panes.run(ACTION_IDS.find_in_file_toggle_replace);
    panes.focus("secondary");
    await panes.run(ACTION_IDS.find_in_file_toggle_replace);

    expect(panes.shown_bars()).toEqual(["secondary"]);
    expect(panes.ui.find_in_file.show_replace).toBe(true);
  });

  it("takes the scope from the selection of the focused pane", async () => {
    panes.select("primary", 1, 12);
    panes.focus("secondary");
    panes.select("secondary", 1, 19);
    await panes.run(ACTION_IDS.find_in_file_toggle);

    expect(panes.ui.find_in_file.scope).toBe("selection");
    expect(panes.ui.find_in_file.scope_range).toEqual({ from: 1, to: 19 });
  });

  it("closes with the side pane", async () => {
    panes.focus("secondary");
    await panes.find("cat");
    panes.secondary.unmount();
    flushSync();

    expect(panes.ui.find_in_file.open).toBe(false);
    expect(panes.search.find_match_count).toBe(0);
    panes.focus("primary");
    await panes.run(ACTION_IDS.find_in_file_toggle);
    expect(panes.shown_bars()).toEqual(["primary"]);
    expect(panes.search.find_match_count).toBe(3);
  });

  it("searches the next note of the side pane", async () => {
    panes.focus("secondary");
    await panes.find("cat");
    await panes.secondary.mount(note("next", "cat\n"), new_root());
    flushSync();

    expect(panes.search.find_match_count).toBe(1);
  });
});
