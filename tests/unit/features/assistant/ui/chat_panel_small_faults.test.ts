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

type Panel = ReturnType<typeof render_chat_panel>;

let cleanups: Array<() => void> = [];

function open_panel(chat = create_chat()) {
  const view = render_chat_panel(chat);
  cleanups.push(view.cleanup);
  return view;
}

function add_session(panel: Panel, kind: "inline" | "chat", title: string) {
  return panel.chat.store.create({ kind, title, provider_id: "claude" });
}

function labelled(panel: Panel, label: string): HTMLButtonElement {
  const found = panel.target.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

function is_seen_on_focus(button: HTMLElement): boolean {
  if (button.classList.contains("focus-visible:opacity-100")) return true;
  const hidden = button.closest(".opacity-0");
  return hidden?.classList.contains("focus-within:opacity-100") ?? true;
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the history button", () => {
  it("opens a history that holds only inline sessions", async () => {
    const panel = open_panel();
    expect(panel.find("chat-panel-history")).toBeNull();
    add_session(panel, "inline", "Tighten prose");
    await settle_panel();

    panel.get("chat-panel-history").click();
    await settle_panel();

    expect(panel.get("assistant-session-list").textContent).toContain(
      "Tighten prose",
    );
  });

  it("counts what the list shows", async () => {
    const panel = open_panel();
    add_session(panel, "inline", "one");
    add_session(panel, "chat", "two");
    await settle_panel();

    expect(panel.get("chat-panel-history").textContent.trim()).toBe("2");
  });
});

describe("the open history list", () => {
  async function with_open_list() {
    const panel = open_panel();
    const session = add_session(panel, "chat", "two");
    await settle_panel();
    panel.get("chat-panel-history").click();
    await settle_panel();
    return { panel, session };
  }

  it("closes when a chat is opened from another place", async () => {
    const { panel, session } = await with_open_list();

    panel.chat.switch_session(session.id);
    await settle_panel();

    expect(panel.find("assistant-session-list")).toBeNull();
    expect(panel.find("chat-transcript")).not.toBeNull();
  });

  it("closes also when that chat is the open one", async () => {
    const { panel, session } = await with_open_list();
    panel.chat.switch_session(session.id);
    await settle_panel();
    panel.get("chat-panel-history").click();
    await settle_panel();
    expect(panel.find("assistant-session-list")).not.toBeNull();

    panel.chat.switch_session(session.id);
    await settle_panel();

    expect(panel.find("assistant-session-list")).toBeNull();
  });

  it("stays when the open chat is deleted in it", async () => {
    const { panel, session } = await with_open_list();
    add_session(panel, "chat", "three");
    panel.chat.switch_session(session.id);
    await settle_panel();
    panel.get("chat-panel-history").click();
    await settle_panel();

    panel.chat.delete_session(session.id);
    await settle_panel();

    expect(panel.find("assistant-session-list")).not.toBeNull();
  });
});

describe("Copied", () => {
  async function copy(label: string, copies: boolean) {
    const chat = create_chat();
    chat.add_user_message("q");
    const reply = chat.add_assistant_message("a", []);
    chat.store.update_message(chat.active_id ?? "", reply.id, {
      error: "failed",
      error_detail: "raw",
    });
    const panel = open_panel(chat);
    // The action calls back only for text that reached the clipboard.
    panel.execute.mockImplementation((...args: unknown[]) => {
      if (copies) (args[2] as (() => void) | undefined)?.();
      return Promise.resolve();
    });
    const button = labelled(panel, label);
    button.click();
    await settle_panel();
    return button.title;
  }

  it.each(["Copy message", "Copy error details"])(
    "shows only after the text is copied (%s)",
    async (label) => {
      expect(await copy(label, true)).toBe("Copied");
      expect(await copy(label, false)).not.toBe("Copied");
    },
  );
});

describe("a control that shows on hover", () => {
  it("shows for the keyboard too", async () => {
    const chat = create_chat();
    chat.add_user_message("q");
    chat.add_assistant_message("a", [
      { index: 1, note_path: "a.md", title: "a" },
    ]);
    const panel = open_panel(chat);
    await settle_panel();

    for (const label of ["Copy message", "Regenerate reply", "Insert link"])
      expect([label, is_seen_on_focus(labelled(panel, label))]).toEqual([
        label,
        true,
      ]);

    panel.get("chat-panel-history").click();
    await settle_panel();
    for (const id of ["assistant-session-rename", "assistant-session-delete"])
      expect([id, is_seen_on_focus(panel.get(id))]).toEqual([id, true]);
  });
});
