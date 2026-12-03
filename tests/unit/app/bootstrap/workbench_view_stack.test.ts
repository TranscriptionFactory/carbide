/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Files } from "@lucide/svelte";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);
/* Stub bodies keep the feature panel barrels unloaded; the stack's
   [data-view-id] wrapper tells which views are mounted. */
vi.mock("$lib/app/bootstrap/ui/workbench_view_components", async () => {
  const { default: Stub } =
    await import("../../helpers/ui_stubs/dialog_fragment.svelte");
  const eager = { kind: "eager", component: Stub };
  return {
    WORKBENCH_VIEW_BODIES: {
      explorer: eager,
      tags: eager,
      links: eager,
      outline: eager,
      problems: eager,
    },
    VAULT_HEADER_VIEWS: new Set(["explorer"]),
  };
});

import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import type { SidebarView } from "$lib/features/plugin";
import WorkbenchViewStack from "$lib/app/bootstrap/ui/workbench_view_stack.svelte";
import {
  workbench_views,
  type WorkbenchViewDef,
} from "$lib/app/workbench/workbench_views";
import PluginPanel from "../../helpers/ui_stubs/plugin_panel.svelte";
import {
  create_open_note_state,
  create_test_note,
} from "../../helpers/test_fixtures";
import { render_with_app_context } from "../../helpers/render_with_app_context";
import { create_replaceable_props } from "../../helpers/reactive_props.svelte";
import { flushSync } from "../../helpers/svelte_client_runtime";

const PLUGIN = { id: "acme:panel", label: "Acme", icon: Files };

function views(...ids: string[]): WorkbenchViewDef[] {
  const all = workbench_views([PLUGIN]);
  return ids.map((id) => {
    const view = all.find((candidate) => candidate.id === id);
    if (!view) throw new Error(`unknown view ${id}`);
    return view;
  });
}

function render_stack(view_list: WorkbenchViewDef[], active: string | null) {
  const stores = create_app_stores();
  stores.plugin.register_sidebar_view({
    ...PLUGIN,
    panel: PluginPanel,
  } as SidebarView);
  const props = create_replaceable_props<{
    views: WorkbenchViewDef[];
    active_view: string | null;
  }>({ views: view_list, active_view: active });
  const rendered = render_with_app_context(WorkbenchViewStack, {
    app_context: { stores } as unknown as Partial<AppContext>,
    props: props.props,
  });
  function activate(id: string | null) {
    props.replace({ active_view: id });
    flushSync();
  }
  return {
    stores,
    activate,
    target: rendered.target,
    cleanup: () => {
      rendered.cleanup();
    },
  };
}

function view_el(target: Element, id: string): HTMLElement | null {
  return target.querySelector<HTMLElement>(`[data-view-id="${id}"]`);
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("workbench view stack", () => {
  it("does not mount a plugin view before it is first shown", () => {
    const { target, cleanup } = render_stack(
      views("links", PLUGIN.id),
      "links",
    );
    expect(target.querySelector('[data-testid="plugin-panel"]')).toBeNull();
    cleanup();
  });

  it("keeps a plugin view alive and hidden after it was shown, in any host", () => {
    const { target, activate, cleanup } = render_stack(
      views("links", PLUGIN.id),
      PLUGIN.id,
    );
    const panel = target.querySelector('[data-testid="plugin-panel"]');
    expect(panel).not.toBeNull();

    activate("links");
    expect(panel?.isConnected).toBe(true);
    expect(view_el(target, PLUGIN.id)?.hidden).toBe(true);

    activate(PLUGIN.id);
    expect(target.querySelector('[data-testid="plugin-panel"]')).toBe(panel);
    expect(view_el(target, PLUGIN.id)?.hidden).toBe(false);
    cleanup();
  });

  it("keeps the explorer mounted after switching away", () => {
    const { target, activate, cleanup } = render_stack(
      views("explorer", "tags"),
      "explorer",
    );
    const explorer = view_el(target, "explorer");

    activate("tags");
    expect(explorer?.isConnected).toBe(true);
    expect(explorer?.hidden).toBe(true);
    cleanup();
  });

  it("unmounts views that are not kept alive when they become inactive", () => {
    const { target, activate, cleanup } = render_stack(
      views("problems", "tags"),
      "problems",
    );
    expect(view_el(target, "problems")).not.toBeNull();

    activate("tags");
    expect(view_el(target, "problems")).toBeNull();
    cleanup();
  });

  it("shows the open-a-note message for note-context views without a note", () => {
    const { target, stores, cleanup } = render_stack(views("links"), "links");
    expect(view_el(target, "links")?.textContent).toContain(
      "Open a note to see its context",
    );

    stores.editor.set_open_note(
      create_open_note_state(create_test_note("docs/a", "A")),
    );
    flushSync();
    expect(view_el(target, "links")?.textContent).not.toContain(
      "Open a note to see its context",
    );
    cleanup();
  });

  it("wraps the outline in its vim-nav region wherever it is hosted", () => {
    const { target, cleanup } = render_stack(views("outline"), "outline");
    expect(
      view_el(target, "outline")?.querySelector(
        '[data-vim-nav-region="outline"]',
      ),
    ).not.toBeNull();
    cleanup();
  });

  it("shows the empty-location message when no view lives here", () => {
    const { target, cleanup } = render_stack([], null);
    expect(target.textContent).toContain(
      "No views here. Move one from another side bar.",
    );
    cleanup();
  });
});
