/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_help_actions } from "$lib/app/orchestration/help_actions";
import { register_ui_actions } from "$lib/app/orchestration/ui_actions";
import { register_welcome_actions } from "$lib/app/orchestration/welcome_actions";
import { register_omnibar_actions } from "$lib/features/search";
import { register_vault_actions } from "$lib/features/vault";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_vault_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

const WELCOME = "Welcome to Carbide";
const FOLDER_QUESTION = "Use this folder as a vault?";
const OMNIBAR = "Search";

// Covers the animation frame of the bits-ui focus scope and its 24 ms scroll
// lock timer.
const SETTLE_MS = 60;

let cleanup = () => {};

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  flushSync();
}

function open_dialogs(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-modal="true"][data-state="open"]',
    ),
  ];
}

function open_titles(): string[] {
  return open_dialogs().map(
    (dialog) =>
      dialog.querySelector('[data-slot="dialog-title"]')?.textContent?.trim() ??
      "",
  );
}

function focus_is_in_the_open_dialog(): boolean {
  const [dialog] = open_dialogs();
  return dialog?.contains(document.activeElement) ?? false;
}

async function click(label: string) {
  const button = open_dialogs()
    .flatMap((dialog) => [...dialog.querySelectorAll("button")])
    .find((el) => el.textContent?.trim() === label);
  if (!button) throw new Error(`no button "${label}" in an open dialog`);
  button.focus();
  button.click();
  await settle();
}

async function press_escape() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
}

function step_kicker(heading: string): string {
  const card = [...document.querySelectorAll(".WelcomeDialog__card")].find(
    (el) => el.querySelector("h3")?.textContent === heading,
  );
  return (
    card?.querySelector(".WelcomeDialog__card-kicker")?.textContent?.trim() ??
    ""
  );
}

async function open_welcome({ vault }: { vault?: "vault" | "browse" } = {}) {
  const registry = new ActionRegistry();
  const stores = create_app_stores();
  if (vault) stores.vault.set_vault(create_test_vault({ mode: vault }));

  const open_as = (mode: "vault" | "browse") => () => {
    stores.vault.set_vault(create_test_vault({ mode }));
    return Promise.resolve({
      status: "opened",
      editor_settings: { ...DEFAULT_EDITOR_SETTINGS },
      opened_from_vault_switch: true,
      root_total_count: 0,
    });
  };
  const mark_welcome_seen = vi.fn().mockResolvedValue(undefined);
  const services = {
    vault: {
      choose_vault_path: vi.fn().mockResolvedValue({
        status: "selected",
        path: as_vault_path("/home/user/Notes"),
      }),
      is_vault_folder: vi
        .fn()
        .mockResolvedValue({ status: "checked", is_vault: false }),
      change_vault_by_path: vi.fn(open_as("vault")),
      change_folder_by_path: vi.fn(open_as("browse")),
      reset_change_operation: vi.fn(),
      refresh_dashboard_stats: vi.fn().mockResolvedValue(undefined),
    },
    search: {
      search_commands: vi.fn(() => []),
      search_omnibar: vi.fn().mockResolvedValue({ domain: "notes", items: [] }),
      reset_search_notes_operation: vi.fn(),
    },
    settings: { mark_welcome_seen },
    editor: { flush: vi.fn() },
    tab: { load_tabs: vi.fn().mockResolvedValue(null) },
  };
  const input = {
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  };
  register_vault_actions(input);
  register_omnibar_actions(input);
  register_welcome_actions(input);
  register_help_actions(input);
  register_ui_actions(input);
  for (const id of [ACTION_IDS.git_check_repo, ACTION_IDS.rag_check_provider]) {
    registry.register({ id, label: id, execute: () => {} });
  }

  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services,
      action_registry: registry,
    } as never,
    props: { hide_choose_vault_button: false } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  await registry.execute(ACTION_IDS.welcome_open);
  await settle();
  expect(open_titles()).toEqual([WELCOME]);

  return { registry, stores, services, mark_welcome_seen };
}

beforeEach(() => {
  stub_match_media();
  // The focus scope skips an element with no layout box, and jsdom has none.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 1, 1),
  ] as unknown as DOMRectList);
  Object.assign(Element.prototype, { scrollIntoView: () => {} });
});

afterEach(async () => {
  cleanup();
  await settle();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the steps of the welcome dialog", () => {
  it("shows each result alone and comes back for the next step", async () => {
    const { mark_welcome_seen, services } = await open_welcome();
    expect(step_kicker("Anchor a vault")).toBe("Step 1");

    await click("Choose a vault");
    expect(open_titles()).toEqual([FOLDER_QUESTION]);
    expect(document.activeElement?.textContent?.trim()).toBe("Use as a vault");

    await click("Use as a vault");
    expect(services.vault.change_vault_by_path).toHaveBeenCalledOnce();
    expect(open_titles()).toEqual([WELCOME]);
    expect(focus_is_in_the_open_dialog()).toBe(true);
    expect(step_kicker("Anchor a vault")).toBe("Done");
    expect(step_kicker("Command everything")).toBe("Step 2");

    await click("Open omnibar");
    expect(open_titles()).toEqual([OMNIBAR]);
    expect(document.activeElement).toBeInstanceOf(HTMLInputElement);
    expect(focus_is_in_the_open_dialog()).toBe(true);

    await press_escape();
    expect(open_titles()).toEqual([WELCOME]);
    expect(focus_is_in_the_open_dialog()).toBe(true);
    expect(mark_welcome_seen).not.toHaveBeenCalled();

    await press_escape();
    expect(open_titles()).toEqual([]);
    expect(mark_welcome_seen).toHaveBeenCalledOnce();
  });

  it("goes back to step 1 when the folder question is cancelled", async () => {
    const { mark_welcome_seen, services } = await open_welcome();

    await click("Choose a vault");
    expect(open_titles()).toEqual([FOLDER_QUESTION]);
    await click("Cancel");

    expect(open_titles()).toEqual([WELCOME]);
    expect(focus_is_in_the_open_dialog()).toBe(true);
    expect(step_kicker("Anchor a vault")).toBe("Step 1");
    expect(services.vault.change_vault_by_path).not.toHaveBeenCalled();
    expect(services.vault.change_folder_by_path).not.toHaveBeenCalled();
    expect(mark_welcome_seen).not.toHaveBeenCalled();
  });

  it("comes back after Just browse", async () => {
    await open_welcome();

    await click("Choose a vault");
    expect(open_titles()).toEqual([FOLDER_QUESTION]);
    await click("Just browse");

    expect(open_titles()).toEqual([WELCOME]);
    expect(step_kicker("Anchor a vault")).toBe("Done");
  });

  it("stays when the folder picker is cancelled", async () => {
    const { services } = await open_welcome();
    services.vault.choose_vault_path.mockResolvedValue({ status: "cancelled" });

    await click("Choose a vault");

    expect(open_titles()).toEqual([WELCOME]);
  });

  it.each([
    ["Open vault dashboard", "Test Vault"],
    ["All shortcuts", "Help"],
  ])("%s shows its dialog alone", async (label, title) => {
    const { mark_welcome_seen } = await open_welcome({ vault: "vault" });

    await click(label);
    expect(open_titles()).toEqual([title]);
    expect(focus_is_in_the_open_dialog()).toBe(true);

    await press_escape();
    expect(open_titles()).toEqual([WELCOME]);
    expect(focus_is_in_the_open_dialog()).toBe(true);
    expect(mark_welcome_seen).not.toHaveBeenCalled();
  });

  it("stays in Browse mode, which has no vault dashboard to show", async () => {
    await open_welcome({ vault: "browse" });

    await click("Open vault dashboard");

    expect(open_titles()).toEqual([WELCOME]);
  });

  it("shows the question about unsaved changes alone", async () => {
    const { stores } = await open_welcome({ vault: "vault" });
    const note = create_test_note("draft", "Draft");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);

    await click("Choose a vault");
    expect(open_dialogs()).toHaveLength(1);
    expect(open_titles()).not.toContain(WELCOME);
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);

    await click("Cancel");
    expect(open_dialogs()).toHaveLength(1);
    expect(open_titles()).not.toContain(WELCOME);
    expect(stores.ui.change_vault.open).toBe(true);

    await press_escape();
    expect(open_titles()).toEqual([WELCOME]);
  });

  it("waits for the IWE question of the vault that step 1 opened", async () => {
    const { stores } = await open_welcome({ vault: "vault" });

    stores.markdown_lsp.ask_iwe_approval(
      {
        config_path: "/home/user/Notes/.iwe/config.toml",
        content: "",
        unknown_commands: ["sh"],
      } as never,
      "vault-1",
    );
    await settle();
    expect(open_titles()).toEqual(["Start IWE with This Config?"]);

    stores.markdown_lsp.close_iwe_config_review();
    await settle();
    expect(open_titles()).toEqual([WELCOME]);
  });
});
