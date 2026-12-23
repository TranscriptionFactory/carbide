/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};

function open_welcome() {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  stores.ui.welcome_dialog = { ...stores.ui.welcome_dialog, open: true };
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
    } as never,
    props: { hide_choose_vault_button: false } as never,
  });
  cleanup = view.cleanup;
  const ai_step = () =>
    [...document.querySelectorAll(".WelcomeDialog__card")].find((card) =>
      card.textContent?.includes("Wire up AI"),
    )?.textContent;
  return { stores, execute, ai_step };
}

beforeEach(stub_match_media);

// bits-ui releases its scroll lock on a timer that needs the document.
const SCROLL_LOCK_RELEASE_MS = 50;

afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, SCROLL_LOCK_RELEASE_MS));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the AI step of the welcome dialog", () => {
  it("checks for a provider when it opens", () => {
    expect(open_welcome().execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_check_provider,
    );
  });

  it("is done only when a provider was found", () => {
    const { stores, ai_step } = open_welcome();
    expect(ai_step()).toContain("Step 3");

    flushSync(() => {
      stores.assistant_chat.set_provider_check({
        status: "missing",
        reason: "none",
      });
    });
    expect(ai_step()).toContain("Step 3");

    flushSync(() => {
      stores.assistant_chat.set_provider_check({
        status: "ready",
        provider_name: "Claude Code",
      });
    });
    expect(ai_step()).toContain("Done");
  });
});

describe("the settings buttons of the welcome dialog", () => {
  it.each([
    ["Configure AI", "ai"],
    ["Graph & search settings", "semantic"],
  ])("%s closes the dialog that would cover the tab", (label, category) => {
    const { execute } = open_welcome();
    execute.mockClear();
    [...document.querySelectorAll("button")]
      .find((el) => el.textContent?.trim() === label)
      ?.click();
    expect(execute.mock.calls).toEqual([
      [ACTION_IDS.welcome_close],
      [ACTION_IDS.settings_open, category],
    ]);
  });
});
