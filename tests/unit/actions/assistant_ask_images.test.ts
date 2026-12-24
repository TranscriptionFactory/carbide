// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { collect_open_note_image_parts } from "$lib/features/ai";
import type { AiImagePart } from "$lib/features/ai";
import { chat_op_key } from "$lib/features/assistant/application/chat_actions";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";
import { with_vault_switching } from "../helpers/assistant_vault_switch";

vi.mock("$lib/features/ai/application/note_image_loader", () => ({
  collect_open_note_image_parts: vi.fn(),
}));

let stop_reactor = () => {};
afterEach(() => {
  stop_reactor();
});

function hold_images() {
  let release!: (parts: AiImagePart[]) => void;
  let fail!: (error: Error) => void;
  vi.mocked(collect_open_note_image_parts).mockReturnValue(
    new Promise((resolve, reject) => {
      release = resolve;
      fail = reject;
    }),
  );
  return { release, fail };
}

async function ask_about_the_open_note() {
  vi.clearAllMocks();
  const h = create_assistant_run_harness();
  const vaults = await with_vault_switching(h);
  stop_reactor = vaults.stop_reactor;
  const query = vi.spyOn(h.chat_service, "query");
  h.open_note("pic.md", "![x](x.png)");
  const images = hold_images();
  const turn = await h.start_turn("explain @pic");
  expect(collect_open_note_image_parts).toHaveBeenCalledTimes(1);
  return { h, vaults, query, images, ...turn };
}

describe("a question that reads the images of the open note", () => {
  it.each([
    ["before its chats load", true],
    ["after its chats load", false],
  ])("asks nothing in the next vault: %s", async (_case, is_held) => {
    const { h, vaults, query, images, ended, session_id } =
      await ask_about_the_open_note();
    const load = is_held ? vaults.hold_next_list() : () => {};
    vaults.open_vault("vault-b");
    await settle();
    images.release([]);
    await settle();

    expect(query).not.toHaveBeenCalled();
    load();
    await ended;
    await settle();
    expect(h.channels).toHaveLength(0);
    expect(h.stores.op.is_pending(chat_op_key(session_id))).toBe(false);
  });

  it("asks nothing after Stop", async () => {
    const { h, query, images, ended } = await ask_about_the_open_note();
    await h.registry.execute(ACTION_IDS.rag_stop);
    images.release([]);
    await ended;

    expect(query).not.toHaveBeenCalled();
    expect(h.chat.is_loading).toBe(false);
  });

  it("frees the chat when the images cannot be read", async () => {
    const { h, images, ended, session_id } = await ask_about_the_open_note();
    images.fail(new Error("no image"));
    await ended.catch(() => {});

    expect(h.stores.op.is_pending(chat_op_key(session_id))).toBe(false);
    expect(h.chat.error).toBe("no image");
  });
});
