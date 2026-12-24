/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import {
  AssistantProposalStore,
  type AssistantMessage,
} from "$lib/features/assistant";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";
import { make_proposal } from "../../../helpers/assistant_proposal_fixtures";

let cleanups: Array<() => void> = [];

function open_panel() {
  const chat = create_chat();
  chat.add_user_message("tidy up");
  const proposals = new AssistantProposalStore();
  const view = render_chat_panel(chat, {}, proposals);
  cleanups.push(view.cleanup);
  return {
    ...view,
    proposals,
    reply(content: string, changes: Partial<AssistantMessage> = {}) {
      const message = chat.add_assistant_message(content, []);
      chat.store.update_message(chat.active_id ?? "", message.id, changes);
    },
    file_lists: () =>
      [
        ...view.target.querySelectorAll<HTMLElement>(
          '[data-testid="chat-message-changed-files"]',
        ),
      ].map((list) =>
        [...list.querySelectorAll('[data-testid="changed-file"]')].map((row) =>
          row.textContent.trim(),
        ),
      ),
  };
}

function open_proposal(run_id: string) {
  return make_proposal({
    id: `p-${run_id}`,
    origin: { session_id: "any", run_id },
  });
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the changed files of a chat", () => {
  it("stay under the reply that wrote them", async () => {
    const panel = open_panel();
    panel.reply("edited", { changed_files: ["a.md"], run_id: "run-1" });
    panel.chat.add_changed_files(["a.md"]);
    panel.chat.add_user_message("thanks, what is a.md about?");
    panel.reply("It is about lamps.");
    await settle_panel();

    expect(panel.file_lists()).toEqual([["a.md"]]);
    const text = panel.get("chat-transcript").textContent;
    expect(text.indexOf("Changed files")).toBeLessThan(
      text.indexOf("thanks, what is a.md about?"),
    );
  });

  it("do not move to a notice", async () => {
    const panel = open_panel();
    panel.reply("edited", { changed_files: ["a.md"], run_id: "run-1" });
    panel.chat.add_changed_files(["a.md"]);
    panel.reply("The agent stopped early.", { notice: true });
    await settle_panel();

    const text = panel.get("chat-transcript").textContent;
    expect(panel.file_lists()).toEqual([["a.md"]]);
    expect(text.indexOf("Changed files")).toBeLessThan(
      text.indexOf("The agent stopped early."),
    );
  });

  it("come from the tool calls in a chat saved before they were recorded", async () => {
    const panel = open_panel();
    const call = (path: string, kind: "edit" | "read", ok: boolean) => ({
      name: "tool",
      kind,
      input_summary: path,
      paths: [`/vault/root/${path}`],
      ok,
    });
    panel.reply("edited", { tool_events: [call("a.md", "edit", true)] });
    panel.reply("read", {
      tool_events: [call("a.md", "read", true), call("b.md", "edit", false)],
    });
    panel.reply("edited too", { tool_events: [call("b.md", "edit", true)] });
    panel.chat.add_changed_files(["a.md", "b.md"]);
    await settle_panel();

    expect(panel.file_lists()).toEqual([["a.md"], ["b.md"]]);
  });
});

describe("Review proposals under a reply", () => {
  const shown = (panel: ReturnType<typeof open_panel>) =>
    panel.find("chat-message-review-proposals") !== null;

  it("shows while a proposal of its run is open", async () => {
    const panel = open_panel();
    panel.reply("edited", { changed_files: ["a.md"], run_id: "run-1" });
    panel.proposals.add_many([open_proposal("run-1")]);
    await settle_panel();
    expect(shown(panel)).toBe(true);

    panel.proposals.set_status("p-run-1", "applied");
    await settle_panel();
    expect(shown(panel)).toBe(false);
  });

  it("does not show for a proposal of another run", async () => {
    const panel = open_panel();
    panel.reply("edited", { changed_files: ["a.md"], run_id: "run-1" });
    panel.proposals.add_many([open_proposal("run-2")]);
    await settle_panel();

    expect(shown(panel)).toBe(false);
  });
});
