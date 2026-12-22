/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_assistant_run_harness } from "../../../helpers/assistant_run_harness";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

let cleanups: Array<() => void> = [];

function open_panel(...args: Parameters<typeof render_chat_panel>) {
  const view = render_chat_panel(...args);
  cleanups.push(view.cleanup);
  const button = (label: string) =>
    [...view.target.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  return { ...view, button };
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the empty chat", () => {
  it("checks the provider when it opens", async () => {
    const panel = open_panel();
    await settle_panel();

    expect(panel.execute).toHaveBeenCalledWith(ACTION_IDS.rag_check_provider);
  });

  it("does not check while a conversation is open", async () => {
    const chat = create_chat();
    chat.add_user_message("q");
    const panel = open_panel(chat);
    await settle_panel();

    expect(panel.execute).not.toHaveBeenCalledWith(
      ACTION_IDS.rag_check_provider,
    );
  });

  it("names what is missing and offers the settings and a new check", async () => {
    const chat = create_chat();
    const panel = open_panel(chat);
    chat.set_provider_check({
      status: "missing",
      reason: "Claude Code is not installed.",
    });
    await settle_panel();
    panel.execute.mockClear();

    expect(panel.get("empty-message").textContent).toContain(
      "Claude Code is not installed.",
    );
    expect(panel.target.textContent).not.toContain(
      "Ask anything about your vault",
    );

    panel.button("Open AI settings")?.click();
    panel.button("Check again")?.click();
    expect(panel.execute.mock.calls).toEqual([
      [ACTION_IDS.settings_open, "ai"],
      [ACTION_IDS.rag_check_provider],
    ]);
  });

  it("names the provider that answers when one is ready", async () => {
    const chat = create_chat();
    const panel = open_panel(chat);
    chat.set_provider_check({ status: "ready", provider_name: "Claude Code" });
    await settle_panel();

    const text = panel.get("empty-message").textContent;
    expect(text).toContain("Ask anything about your vault");
    expect(text).toContain("Claude Code is ready");
  });

  it("says that AI is off, whatever the last check found", async () => {
    const chat = create_chat();
    const panel = open_panel(chat, { ai_enabled: false });
    chat.set_provider_check({ status: "ready", provider_name: "Claude Code" });
    await settle_panel();

    expect(panel.get("empty-message").textContent).toContain(
      "The AI assistant is off",
    );
    expect(panel.button("Open AI settings")).toBeDefined();
  });
});

describe("a failure with a known cause", () => {
  it.each([
    ["Failed to spawn claude: No such file", "Open AI settings"],
    ["Invalid API key · Please run /login", "Open terminal"],
  ])("offers one way to fix %s", async (raw, label) => {
    const chat = create_chat();
    chat.add_user_message("q");
    chat.set_error("The run failed.", raw);
    const panel = open_panel(chat);
    await settle_panel();
    panel.execute.mockClear();

    panel.button(label)?.click();

    expect(panel.execute.mock.calls).toEqual([
      label === "Open terminal"
        ? [ACTION_IDS.terminal_open]
        : [ACTION_IDS.settings_open, "ai"],
    ]);
  });

  it("offers the terminal and the details for an agent that is not signed in", async () => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("tidy up", "agent");
    await h.channel(0).emit({ type: "error", message: "Please run /login" });
    await ended;
    const panel = open_panel(h.chat);
    await settle_panel();

    expect(panel.button("Open terminal")).toBeDefined();
    expect(
      panel.get("chat-error-detail").querySelector("pre")?.textContent,
    ).toBe("Please run /login");
  });

  it("offers nothing for a cause it does not know", async () => {
    const chat = create_chat();
    chat.add_user_message("q");
    chat.set_error("The run failed.", "segfault");
    const panel = open_panel(chat);
    await settle_panel();

    expect(panel.button("Open AI settings")).toBeUndefined();
    expect(panel.button("Open terminal")).toBeUndefined();
  });
});
