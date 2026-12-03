/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import TitleBarControls from "$lib/app/bootstrap/ui/title_bar_controls.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

function setup(options: { vault?: boolean } = {}) {
  const stores = create_app_stores();
  if (options.vault !== false) stores.vault.set_vault(create_test_vault());
  stores.ui.set_hotkeys_config({
    bindings: [
      {
        action_id: ACTION_IDS.omnibar_open,
        key: "CmdOrCtrl+K",
        phase: "capture",
        label: "Open Notes",
        category: "general",
        description: "Open notes",
      },
    ],
  });
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(TitleBarControls, {
    app_context: { stores, action_registry: { execute } as never },
  });
  const q = (id: string) =>
    view.target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  return { stores, execute, view, q };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("title bar controls", () => {
  it.each([
    ["title-bar-toggle-primary", ACTION_IDS.ui_toggle_sidebar],
    ["title-bar-toggle-panel", ACTION_IDS.ui_toggle_bottom_panel],
    ["title-bar-toggle-secondary", ACTION_IDS.ui_toggle_context_rail],
    ["title-bar-command-center", ACTION_IDS.omnibar_open],
  ])("%s dispatches its action", (testid, action_id) => {
    const { execute, view, q } = setup();
    q(testid)?.click();
    expect(execute).toHaveBeenCalledWith(action_id);
    view.cleanup();
  });

  it("aria-pressed follows each region's open state", () => {
    const { stores, view, q } = setup();
    expect(q("title-bar-toggle-primary")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(q("title-bar-toggle-panel")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
    flushSync(() => {
      stores.ui.set_location_open("panel", true);
      stores.ui.set_location_open("primary", false);
    });
    expect(q("title-bar-toggle-panel")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(q("title-bar-toggle-primary")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
    view.cleanup();
  });

  it("disables Back and Forward when there is no history", () => {
    const { view, q } = setup();
    expect(q("title-bar-back")?.disabled).toBe(true);
    expect(q("title-bar-forward")?.disabled).toBe(true);
    view.cleanup();
  });

  it("enables Back once a second note has been visited", () => {
    const { stores, view, q } = setup();
    stores.tab.open_document_tab("a.pdf", "a", "pdf");
    stores.tab.open_document_tab("b.pdf", "b", "pdf");
    flushSync();
    expect(q("title-bar-back")?.disabled).toBe(false);
    expect(q("title-bar-forward")?.disabled).toBe(true);
    q("title-bar-back")?.click();
    view.cleanup();
  });

  it("shows the vault name and the hotkey service's binding", () => {
    const { view, q } = setup();
    const center = q("title-bar-command-center");
    expect(center?.textContent).toContain(create_test_vault().name);
    expect(q("title-bar-hint")?.textContent).toBe("Ctrl+K");
    view.cleanup();
  });

  it("omits the hint when the action is unbound", () => {
    const { stores, view, q } = setup();
    flushSync(() => stores.ui.set_hotkeys_config({ bindings: [] }));
    expect(q("title-bar-hint")).toBeNull();
    view.cleanup();
  });

  it("hides the command center without a vault", () => {
    const { view, q } = setup({ vault: false });
    expect(q("title-bar-command-center")).toBeNull();
    view.cleanup();
  });
});
