/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);
vi.mock("$lib/app/bootstrap/ui/workbench_view_components", async () => {
  const { default: Stub } =
    await import("../../helpers/ui_stubs/dialog_fragment.svelte");
  const eager = { kind: "eager", component: Stub };
  return {
    WORKBENCH_VIEW_BODIES: { links: eager, outline: eager, problems: eager },
    VAULT_HEADER_VIEWS: new Set(),
  };
});

import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import { ACTION_IDS } from "$lib/app";
import WorkbenchTabHost from "$lib/app/bootstrap/ui/workbench_tab_host.svelte";
import { workbench_views } from "$lib/app/workbench/workbench_views";
import { render_with_app_context } from "../../helpers/render_with_app_context";
import { flushSync } from "../../helpers/svelte_client_runtime";

function render_host(ids: string[]) {
  const stores = create_app_stores();
  const execute = vi.fn();
  const views = workbench_views().filter((view) => ids.includes(view.id));
  const rendered = render_with_app_context(WorkbenchTabHost, {
    app_context: {
      stores,
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props: { location: "secondary", views },
  });
  return {
    stores,
    execute,
    target: rendered.target,
    cleanup: () => {
      rendered.cleanup();
    },
  };
}

function tab(target: Element, id: string): HTMLButtonElement {
  const el = target.querySelector<HTMLButtonElement>(
    `[data-testid="workbench-tab-${id}"]`,
  );
  if (!el) throw new Error(`tab ${id} not rendered`);
  return el;
}

function open_menu(el: Element) {
  el.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }),
  );
  flushSync();
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("workbench tab host", () => {
  it("renders one tab per view with the active one selected and in the Tab order", () => {
    const { target, cleanup } = render_host(["links", "outline"]);
    expect(tab(target, "outline").getAttribute("aria-selected")).toBe("true");
    expect(tab(target, "links").getAttribute("aria-selected")).toBe("false");
    expect(tab(target, "outline").tabIndex).toBe(0);
    expect(tab(target, "links").tabIndex).toBe(-1);
    expect(tab(target, "links").textContent).toContain("Links");
    cleanup();
  });

  it("shows a view through the generic show action", () => {
    const { target, execute, cleanup } = render_host(["links", "outline"]);
    tab(target, "links").click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.ui_set_sidebar_view,
      "links",
    );
    cleanup();
  });

  it.each(["ArrowRight", "ArrowLeft", "Home"])(
    "moves the focus with %s and does not change the view",
    (key) => {
      const { target, execute, cleanup } = render_host(["links", "outline"]);
      const [first, last] = [
        ...target.querySelectorAll<HTMLElement>('[role="tab"]'),
      ];
      last?.focus();
      last?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(first);
      expect(execute).not.toHaveBeenCalled();
      cleanup();
    },
  );

  it("closes its location through ui.close_location", () => {
    const { target, execute, cleanup } = render_host(["outline"]);
    target
      .querySelector<HTMLButtonElement>(
        '[data-testid="workbench-host-close-secondary"]',
      )
      ?.click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.ui_close_location,
      "secondary",
    );
    cleanup();
  });

  it("offers Move view to and Reset from a tab's context menu", async () => {
    const { target, execute, cleanup } = render_host(["links", "outline"]);
    open_menu(tab(target, "links"));
    expect(
      document.body.querySelector('[data-testid="view-location-menu"]'),
    ).not.toBeNull();

    document.body
      .querySelector<HTMLElement>('[data-testid="reset-view-locations"]')
      ?.click();
    flushSync();
    expect(execute).toHaveBeenCalledWith(ACTION_IDS.ui_reset_view_locations);
    cleanup();
    await vi.waitFor(() => {
      expect(document.body.style.overflow).toBe("");
    });
  });
});
