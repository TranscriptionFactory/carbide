/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

let cleanups: Array<() => void> = [];

function open_panel() {
  const chat = create_chat();
  const asked = chat.add_user_message("waht is it?");
  const reply = chat.add_assistant_message("half an ans", []);
  const view = render_chat_panel(chat);
  cleanups.push(view.cleanup);
  const button = (label: string) => {
    const found = view.target.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
    if (!found) throw new Error(`no button ${label}`);
    return found;
  };
  return { ...view, asked, reply, button };
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("actions below a question", () => {
  it("copies the question", () => {
    const panel = open_panel();

    panel.button("Copy question").click();

    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_copy_message,
      panel.asked.id,
      expect.any(Function),
    );
  });

  it("hands the question to Edit and puts the caret in the composer", async () => {
    const panel = open_panel();

    panel.button("Edit question").click();
    await settle_panel();

    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_edit_message,
      panel.asked.id,
    );
    expect(document.activeElement).toBe(panel.composer());
  });
});

describe("a stopped answer", () => {
  it("says that it was stopped", async () => {
    const panel = open_panel();
    expect(panel.find("chat-message-turn-end")).toBeNull();

    panel.chat.store.update_message(
      panel.chat.active_id ?? "",
      panel.reply.id,
      { stopped: true },
    );
    await settle_panel();

    expect(panel.get("chat-message-turn-end").textContent).toContain("Stopped");
  });
});

describe("Stop", () => {
  it("shows that it works until the run ends", async () => {
    const panel = open_panel();
    const id = panel.chat.active_id ?? "";
    panel.chat.begin_turn(id);
    panel.chat.start_streaming(id);
    await settle_panel();
    const stop = panel.get("chat-input-stop") as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    stop.click();
    expect(panel.execute).toHaveBeenCalledWith(ACTION_IDS.rag_stop);

    panel.chat.request_stop(id);
    await settle_panel();
    expect(stop.disabled).toBe(true);
    expect(stop.textContent).toContain("Stopping");

    panel.chat.finish_streaming(id);
    panel.chat.end_turn(id);
    await settle_panel();
    expect(panel.find("chat-input-stop")).toBeNull();
  });
});
