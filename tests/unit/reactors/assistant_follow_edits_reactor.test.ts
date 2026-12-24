// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  AssistantChatStore,
  AssistantSessionStore,
} from "$lib/features/assistant";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { create_assistant_follow_edits_reactor } from "$lib/reactors/assistant_follow_edits.reactor.svelte";
import { as_note_path } from "$lib/shared/types/ids";
import { vault_store_for } from "../helpers/test_fixtures";

let stop = () => {};

async function settle() {
  flushSync();
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

function field(tag: "textarea" | "div", class_name = "") {
  const element = document.createElement(tag);
  element.className = class_name;
  element.tabIndex = 0;
  document.body.append(element);
  return element;
}

async function live_turn(follow = true) {
  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.set_mode("agent");
  chat.add_user_message("tidy up");
  const id = chat.active_id ?? "";
  chat.begin_turn(id);
  let reply_id = chat.start_streaming(id) ?? "";
  chat.follow_edits = follow;

  const tabs = new TabStore();
  const show = (path: string) => tabs.open_tab(as_note_path(path), path);
  show("mine.md");
  const editor = field("div", "ProseMirror");
  let gate: Promise<void> = Promise.resolve();
  const opened: string[] = [];
  const registry = new ActionRegistry();
  registry.register({
    id: ACTION_IDS.note_open,
    label: "Open Note",
    execute: async (path: unknown) => {
      opened.push(String(path));
      await gate;
      if (path === "gone.md") return;
      show(String(path));
      editor.focus();
    },
  });
  stop = create_assistant_follow_edits_reactor(
    chat,
    tabs,
    vault_store_for("vault-a"),
    registry,
  );
  await settle();
  return {
    chat,
    opened,
    show,
    editor,
    hold(next: Promise<void>) {
      gate = next;
    },
    async edit(path: string, ok = true) {
      const events =
        chat.messages.find((message) => message.id === reply_id)?.tool_events ??
        [];
      chat.store.update_message(id, reply_id, {
        tool_events: [
          ...events,
          {
            id: "same-id",
            name: "Edit",
            kind: "edit",
            input_summary: "",
            paths: [path],
            ok,
          },
        ],
      });
      await settle();
    },
    async next_turn() {
      chat.finish_streaming(id);
      chat.add_user_message("more");
      chat.begin_turn(id);
      reply_id = chat.start_streaming(id) ?? "";
      await settle();
    },
  };
}

afterEach(() => {
  stop();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Follow edits", () => {
  it("opens nothing until the user turns it on", async () => {
    const turn = await live_turn(false);
    await turn.edit("a.md");
    expect(turn.opened).toEqual([]);

    turn.chat.follow_edits = true;
    await settle();
    expect(turn.opened).toEqual(["a.md"]);
  });

  it("opens each note that the agent changes, one time", async () => {
    const turn = await live_turn();
    await turn.edit("a.md");
    await turn.edit("a.md");
    await turn.edit("failed.md", false);
    await turn.edit("b.md");
    expect(turn.opened).toEqual(["a.md", "b.md"]);
  });

  it("yields for the rest of the turn when the user goes to another note", async () => {
    const turn = await live_turn();
    await turn.edit("a.md");
    turn.show("mine.md");
    await turn.edit("b.md");
    turn.show("a.md");
    await turn.edit("c.md");
    expect(turn.opened).toEqual(["a.md"]);

    await turn.next_turn();
    await turn.edit("d.md");
    expect(turn.opened).toEqual(["a.md", "d.md"]);
  });

  it("does not take a slow open for a user who went away", async () => {
    const turn = await live_turn();
    let open_gate = () => {};
    turn.hold(new Promise((resolve) => (open_gate = resolve)));
    await turn.edit("a.md");
    await turn.edit("b.md");
    await turn.edit("c.md");
    open_gate();
    await settle();
    expect(turn.opened).toEqual(["a.md", "c.md"]);
  });

  it("does not try again after a note that cannot be opened", async () => {
    const turn = await live_turn();
    await turn.edit("gone.md");
    await turn.edit("b.md");
    expect(turn.opened).toEqual(["gone.md"]);
  });

  it("does not replace the note that the user writes in", async () => {
    const turn = await live_turn();
    turn.editor.focus();
    await turn.edit("a.md");
    expect(turn.opened).toEqual([]);
    turn.editor.blur();
    await turn.edit("b.md");
    expect(turn.opened).toEqual(["b.md"]);
  });

  it("leaves the focus in the field where the user types", async () => {
    const turn = await live_turn();
    const composer = field("textarea");
    composer.focus();
    await turn.edit("a.md");
    expect(turn.opened).toEqual(["a.md"]);
    expect(document.activeElement).toBe(composer);

    document.dispatchEvent(new Event("pointerdown"));
    turn.editor.focus();
    expect(document.activeElement).toBe(turn.editor);
  });

  it("lets the user open the omnibar while a followed note opens", async () => {
    const turn = await live_turn();
    field("textarea").focus();
    let open_gate = () => {};
    turn.hold(new Promise((resolve) => (open_gate = resolve)));
    await turn.edit("a.md");

    const omnibar = field("textarea");
    omnibar.focus();
    expect(document.activeElement).toBe(omnibar);

    open_gate();
    await settle();
    expect(turn.opened).toEqual(["a.md"]);
    expect(document.activeElement).toBe(omnibar);
  });

  it("takes the focus from the editor when the field that had it is gone", async () => {
    const turn = await live_turn();
    const composer = field("textarea");
    composer.focus();
    await turn.edit("a.md");
    composer.remove();

    turn.editor.focus();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not give the editor the focus when no field had it", async () => {
    const turn = await live_turn();
    await turn.edit("a.md");
    expect(document.activeElement).toBe(document.body);
  });
});
