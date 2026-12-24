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
import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";

let cleanups: Array<() => void> = [];

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

async function panel_with_queue({ is_running }: { is_running: boolean }) {
  const chat = create_chat();
  chat.add_user_message("q1");
  const panel = render_chat_panel(chat);
  cleanups.push(panel.cleanup);
  if (is_running) {
    panel.op.start(chat_op_key(chat.active_id), 0);
    chat.begin_turn();
    chat.start_loading();
  }
  chat.queue_prompt("q2");
  chat.queue_prompt("q3");
  await settle_panel();
  return panel;
}

function rows(target: HTMLElement): HTMLElement[] {
  return [
    ...target.querySelectorAll<HTMLElement>(
      '[data-testid="chat-queued-prompt"]',
    ),
  ];
}

function press(row: HTMLElement | undefined, label: string) {
  const button = row?.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!button) throw new Error(`no ${label} button`);
  button.click();
}

describe("the queue in the chat panel", () => {
  it("shows one row for each prompt, in order", async () => {
    const panel = await panel_with_queue({ is_running: true });

    expect(rows(panel.target).map((row) => row.textContent?.trim())).toEqual([
      "q2",
      "q3",
    ]);
    expect(panel.get("chat-queue").textContent).toContain(
      "Queued. Each prompt sends when the reply before it is complete.",
    );
    expect(panel.find("chat-queue-send")).toBeNull();
  });

  it("offers to send the queue when no turn runs", async () => {
    const panel = await panel_with_queue({ is_running: false });

    expect(panel.get("chat-queue").textContent).toContain(
      "Not sent. Send now, or continue after your next prompt.",
    );
    panel.get("chat-queue-send").click();
    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_send_queued_prompts,
    );
  });

  it("edits and removes the row that the user picks", async () => {
    const panel = await panel_with_queue({ is_running: true });
    const [second, third] = panel.chat.queued_prompts;

    press(rows(panel.target)[1], "Remove queued prompt");
    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_remove_queued_prompt,
      third?.id,
    );
    press(rows(panel.target)[0], "Edit queued prompt");
    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_edit_queued_prompt,
      second?.id,
    );
  });

  it("queues with a button beside Stop", async () => {
    const panel = await panel_with_queue({ is_running: true });
    const queue = panel.get("chat-input-queue") as HTMLButtonElement;
    expect(panel.find("chat-input-stop")).not.toBeNull();
    expect(queue.disabled).toBe(true);

    panel.type("q4");
    queue.click();
    await settle_panel();

    expect(panel.execute).toHaveBeenCalledWith(ACTION_IDS.rag_ask, "q4");
    expect(panel.composer().value).toBe("");
  });
});
