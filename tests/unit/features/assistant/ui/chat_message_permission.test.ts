/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import ChatMessage from "$lib/features/assistant/ui/chat_message.svelte";
import type { AssistantMessage } from "$lib/features/assistant";
import type { AppContext } from "$lib/app/di/create_app_context";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { flushSync } from "../../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import { permission_event } from "../../../helpers/chat_panel_fixture";

type ToolEvents = NonNullable<AssistantMessage["tool_events"]>;

let cleanups: Array<() => void> = [];

function reply(tool_events: ToolEvents): AssistantMessage {
  return {
    id: "m1",
    role: "assistant",
    content: "",
    citations: [],
    tool_events,
  };
}

function render(tool_events: ToolEvents) {
  const execute = vi.fn((..._args: unknown[]) => Promise.resolve());
  const { props, replace } = create_replaceable_props<Record<string, unknown>>({
    message: reply(tool_events),
    is_streaming: true,
  });
  const rendered = render_with_app_context(ChatMessage, {
    app_context: {
      stores: {
        assistant_chat: { last_reply_id: null },
        editor: { open_note: null },
        vault: { vault: { id: "vault-a", path: "/vault/root" } },
      },
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props: props as never,
  });
  cleanups.push(() => {
    rendered.cleanup();
  });
  const target = rendered.target;
  return {
    execute,
    show(next: ToolEvents) {
      replace({ message: reply(next) });
      flushSync();
    },
    toggle_tools() {
      target
        .querySelector<HTMLButtonElement>(".CollapsibleSection__toggle")
        ?.click();
      flushSync();
    },
    folded: () =>
      target.querySelector(".CollapsibleSection__content--closed") !== null,
    allow() {
      const button = target.querySelector<HTMLButtonElement>(
        '[data-testid="permission-primary"]',
      );
      if (!button) throw new Error("no prompt");
      return button;
    },
  };
}

const RUNNING = { id: "call-0", name: "read", kind: "read" as const };

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("a permission prompt in a folded tool group", () => {
  it("opens the group, and folds it again after the answer", () => {
    const view = render([{ ...RUNNING, input_summary: "" }]);
    view.toggle_tools();
    expect(view.folded()).toBe(true);

    const asked = permission_event("perm-1");
    view.show([asked]);
    expect(view.folded()).toBe(false);

    view.show([
      {
        ...asked,
        permission: {
          ...asked.permission,
          resolved: { outcome: "selected:allow_once", auto: false },
        },
      },
    ]);
    expect(view.folded()).toBe(true);
  });

  it("cannot be folded away while it waits", () => {
    const view = render([permission_event("perm-1")]);

    view.toggle_tools();

    expect(view.folded()).toBe(false);
  });
});

describe("an answer that does not reach the agent", () => {
  it("gives the buttons back", () => {
    const view = render([permission_event("perm-1")]);
    view.allow().click();
    flushSync();
    expect(view.allow().disabled).toBe(true);

    const [action, request_id, , on_failed] = view.execute.mock.calls[0] ?? [];
    expect([action, request_id]).toEqual([
      ACTION_IDS.assistant_permission_respond,
      "perm-1",
    ]);
    (on_failed as () => void)();
    flushSync();

    expect(view.allow().disabled).toBe(false);
  });

  it("leaves the other prompt as it was", () => {
    const view = render([
      permission_event("perm-1"),
      permission_event("perm-2"),
    ]);
    const primaries = () => [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="permission-primary"]',
      ),
    ];
    for (const button of primaries()) button.click();
    flushSync();

    const on_failed = view.execute.mock.calls[1]?.[3] as () => void;
    on_failed();
    flushSync();

    expect(primaries().map((button) => button.disabled)).toEqual([true, false]);
  });
});
