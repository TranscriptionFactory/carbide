/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import { permission_event } from "../../../helpers/chat_panel_fixture";
import ToolCallCard from "$lib/features/assistant/ui/tool_call_card.svelte";
import type { AssistantToolEvent } from "$lib/features/assistant/types/session";

let cleanups: Array<() => void> = [];

function render_card(initial: {
  event: AssistantToolEvent;
  live: boolean;
  on_permission_respond?: () => void;
}) {
  const reactive = create_replaceable_props({
    open_vault_id: "vault-a",
    on_open_path: () => {},
    ...initial,
  });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(ToolCallCard, { target, props: reactive.props });
  cleanups.push(() => {
    void unmount(app);
    target.remove();
  });
  flushSync();
  return {
    target,
    replace(patch: Partial<typeof initial>) {
      reactive.replace(patch);
      flushSync();
    },
    spins: () => target.querySelector('[aria-label="Running"]') !== null,
    header: () => target.querySelector("button[aria-expanded]"),
  };
}

const unanswered: AssistantToolEvent = {
  id: "call-1",
  name: "Bash",
  kind: "execute",
  input_summary: "sleep 100",
};

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

describe("a tool call with no result", () => {
  it("spins while its turn runs", () => {
    const card = render_card({ event: unanswered, live: true });

    expect(card.spins()).toBe(true);
    expect(card.target.textContent).not.toContain("stopped");
  });

  it("reads stopped once its turn is over", () => {
    const card = render_card({ event: unanswered, live: true });

    card.replace({ live: false });

    expect(card.spins()).toBe(false);
    expect(card.target.textContent).toContain("stopped");
  });

  it("reads stopped in a saved chat", () => {
    const card = render_card({ event: unanswered, live: false });

    expect(card.spins()).toBe(false);
    expect(card.target.textContent).toContain("stopped");
  });

  it("reads only denied when the user refused it", () => {
    const card = render_card({
      event: permission_event("perm-1", {
        permission: {
          request_id: "perm-1",
          options: [],
          resolved: { outcome: "selected:reject_once", auto: false },
        },
      }),
      live: false,
    });

    expect(card.target.textContent).toContain("denied");
    expect(card.target.textContent).not.toContain("stopped");
  });

  it.each([true, false])("does not touch a result (ok: %s)", (ok) => {
    const card = render_card({ event: { ...unanswered, ok }, live: false });

    expect(card.spins()).toBe(false);
    expect(card.target.textContent).not.toContain("stopped");
  });
});

describe("a prompt that keeps its card open", () => {
  it("is announced as expanded", () => {
    const card = render_card({
      event: permission_event("perm-1"),
      live: true,
      on_permission_respond: () => {},
    });

    expect(card.target.textContent).toContain("Agent wants to run this tool");
    expect(card.header()?.getAttribute("aria-expanded")).toBe("true");
  });

  it("is not called inactive where a live run is only shown", () => {
    const card = render_card({ event: permission_event("perm-1"), live: true });

    expect(card.target.textContent).not.toContain("no longer active");
    expect(card.target.textContent).toContain("Waiting for an answer");
  });
});
