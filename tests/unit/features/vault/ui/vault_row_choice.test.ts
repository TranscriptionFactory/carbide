/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VaultSelectionPanel from "$lib/features/vault/ui/vault_selection_panel.svelte";
import VaultSwitcherDropdown from "$lib/features/vault/ui/vault_switcher_dropdown.svelte";
import type { Vault } from "$lib/shared/types/vault";
import type { VaultId } from "$lib/shared/types/ids";
import { stub_match_media } from "../../../helpers/chat_panel_fixture";
import { create_test_vault } from "../../../helpers/test_fixtures";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";

const current = create_test_vault({ id: "current" as VaultId, name: "Work" });
const detached = create_test_vault({
  id: "detached" as VaultId,
  name: "Work Archive",
  is_available: false,
});
const other = create_test_vault({
  id: "other" as VaultId,
  name: "Work Notes",
});

let cleanup = () => {};
beforeEach(() => {
  stub_match_media();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 50));
  document.body.innerHTML = "";
});

function render_panel(recent_vaults: Vault[]) {
  const on_select_vault = vi.fn();
  const app = mount(VaultSelectionPanel, {
    target: document.body,
    props: {
      recent_vaults,
      pinned_vault_ids: [],
      current_vault_id: current.id,
      on_choose_vault_dir: vi.fn(),
      on_select_vault,
      on_toggle_pin_vault: vi.fn(),
      on_remove_vault: vi.fn(),
    },
  });
  cleanup = () => void unmount(app);
  return on_select_vault;
}

function render_dropdown(recent_vaults: Vault[]) {
  const on_select_vault = vi.fn();
  const app = mount(VaultSwitcherDropdown, {
    target: document.body,
    props: {
      recent_vaults,
      pinned_vault_ids: [],
      current_vault_id: current.id,
      current_vault_name: current.name,
      open: true,
      git_cache: new Map(),
      on_select_vault,
      on_choose_vault: vi.fn(),
      on_manage_vaults: vi.fn(),
      on_toggle_pin: vi.fn(),
      on_remove_vault: vi.fn(),
      on_reveal_vault: vi.fn(),
      on_dropdown_opened: vi.fn(),
      on_select_folder: vi.fn(),
    },
  });
  cleanup = () => void unmount(app);
  return on_select_vault;
}

function search_input(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search vaults"]',
  );
  if (!input) throw new Error("search input not rendered");
  return input;
}

function press_enter() {
  search_input().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

function vault_button(name: string): HTMLButtonElement {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".VaultPanel__vault-select-btn, .VaultSwitcher__item",
    ),
  ].find((el) => el.textContent?.includes(name));
  if (!button) throw new Error(`no row for ${name}`);
  return button;
}

describe.each([
  ["vault dialog panel", render_panel],
  ["side bar dropdown", render_dropdown],
])("%s", (_, render) => {
  it("preselects the first available vault that is not open", () => {
    const on_select_vault = render([current, detached, other]);
    flushSync();
    press_enter();
    expect(on_select_vault).toHaveBeenCalledWith("other");
  });

  it("applies the same rule to a search result", () => {
    const on_select_vault = render([current, detached, other]);
    flushSync();
    const input = search_input();
    input.value = "work";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    press_enter();
    expect(on_select_vault).toHaveBeenCalledWith("other");
  });

  it("does nothing on Enter when only the open vault is listed", () => {
    const on_select_vault = render([current]);
    flushSync();
    press_enter();
    expect(on_select_vault).not.toHaveBeenCalled();
  });

  it("lets the user try an unavailable vault again", () => {
    const on_select_vault = render([current, detached, other]);
    flushSync();
    vault_button("Work Archive").click();
    expect(on_select_vault).toHaveBeenCalledWith("detached");
  });

  it("keeps the open vault disabled", () => {
    render([current, other]);
    flushSync();
    expect(vault_button("Work").disabled).toBe(true);
  });
});
