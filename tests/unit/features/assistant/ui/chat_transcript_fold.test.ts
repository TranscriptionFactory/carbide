/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

const VIEW = { top: 100, height: 400 };
const OPEN_HEIGHT = 300;
const FOLDED_HEIGHT = 30;

let cleanups: Array<() => void> = [];

function rect(top: number, height: number): DOMRect {
  return { top, height, bottom: top + height } as DOMRect;
}

// jsdom has no layout. The tool group starts `group_at` pixels into a long
// transcript, and its height depends on whether it is folded.
async function open_running_turn(group_at: number, scroll_top: number) {
  const chat = create_chat();
  chat.add_user_message("tidy up");
  const id = chat.active_id ?? "";
  chat.begin_turn(id);
  const message_id = chat.start_streaming(id) ?? "";
  chat.store.update_message(id, message_id, {
    content: "a long answer",
    tool_events: [{ id: "1", name: "Bash", input_summary: "ls", ok: true }],
  });
  const panel = render_chat_panel(chat);
  cleanups.push(panel.cleanup);

  const transcript = panel.get("chat-transcript");
  const group = panel.get("chat-message-tools");
  const is_folded = () =>
    group.querySelector(".CollapsibleSection__content--closed") !== null;
  let top = 0;
  Object.defineProperties(transcript, {
    clientHeight: { get: () => VIEW.height },
    scrollHeight: { get: () => 5000 },
    scrollTop: { get: () => top, set: (value: number) => (top = value) },
  });
  transcript.getBoundingClientRect = () => rect(VIEW.top, VIEW.height);
  group.getBoundingClientRect = () =>
    rect(VIEW.top + group_at - top, is_folded() ? FOLDED_HEIGHT : OPEN_HEIGHT);
  await settle_panel();
  // Away from the end first: only an upward move is the user reading back.
  transcript.scrollTop = 4000;
  transcript.dispatchEvent(new Event("scroll"));
  transcript.scrollTop = scroll_top;
  transcript.dispatchEvent(new Event("scroll"));
  await settle_panel();
  expect(is_folded()).toBe(false);

  return {
    panel,
    transcript,
    is_folded,
    group_bottom: () => group.getBoundingClientRect().bottom,
    group_top: () => group.getBoundingClientRect().top,
    async end_run() {
      chat.finish_streaming(id);
      await settle_panel();
    },
  };
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the tool group that folds when a run ends", () => {
  it("does not move the text below it that the user reads", async () => {
    const turn = await open_running_turn(1000, 1200);
    const before = turn.group_bottom();

    await turn.end_run();

    expect(turn.is_folded()).toBe(true);
    expect(turn.group_bottom()).toBe(before);
  });

  it("does not move the text above it", async () => {
    const turn = await open_running_turn(1000, 800);

    await turn.end_run();

    expect(turn.is_folded()).toBe(true);
    expect(turn.transcript.scrollTop).toBe(800);
  });

  it("stays in view when the user reads inside it", async () => {
    const turn = await open_running_turn(1000, 1010);
    // The group ends inside the view here, so make the view shorter than it.
    turn.transcript.getBoundingClientRect = () => rect(VIEW.top, 200);

    await turn.end_run();

    expect(turn.group_top()).toBe(VIEW.top);
  });

  it("leaves the position to an engine that anchors the scroll itself", async () => {
    vi.stubGlobal("CSS", { supports: () => true });
    const turn = await open_running_turn(1000, 1200);

    await turn.end_run();

    expect(turn.transcript.scrollTop).toBe(1200);
  });
});
