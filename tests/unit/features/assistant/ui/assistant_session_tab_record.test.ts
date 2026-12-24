/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import AssistantSessionTabView from "$lib/features/assistant/ui/assistant_session_tab_view.svelte";
import type { AssistantMessage } from "$lib/features/assistant";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import {
  make_session,
  make_session_message,
} from "../../../helpers/assistant_session_fixtures";

let cleanups: Array<() => void> = [];

function render_reply(
  reply: Partial<AssistantMessage>,
  options: { is_live?: boolean; changed_files?: string[] } = {},
) {
  const on_open_path = vi.fn();
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(AssistantSessionTabView, {
    target,
    props: {
      session: make_session({
        kind: "inline",
        changed_files: options.changed_files ?? [],
        messages: [
          make_session_message({ role: "assistant", content: "", ...reply }),
        ],
      }),
      vault: { id: "vault-a", path: "/vault/root" },
      is_live: options.is_live ?? false,
      on_open_path,
    },
  });
  cleanups.push(() => {
    void unmount(app);
    target.remove();
  });
  flushSync();
  return { target, on_open_path };
}

const bash = { id: "1", name: "Bash", input_summary: "ls" };

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

describe("the read-only transcript of a run", () => {
  it("shows the tool calls and their state", () => {
    const { target } = render_reply({
      tool_events: [
        { ...bash, ok: true },
        { ...bash, id: "2", name: "Edit", ok: false },
        { ...bash, id: "3", name: "Read" },
      ],
    });

    const cards = [
      ...target.querySelectorAll('[data-testid="assistant-tool-call"]'),
    ];
    expect(
      cards.map((card) => card.textContent.trim().split(/\s+/)[0]),
    ).toEqual(["Bash", "Edit", "Read"]);
    expect(cards[1]?.querySelector('[aria-label="Failed"]')).not.toBeNull();
    expect(cards[2]?.textContent).toContain("stopped");
  });

  it("spins only for a run that is live", () => {
    const { target } = render_reply({ tool_events: [bash] }, { is_live: true });

    expect(target.querySelector('[aria-label="Running"]')).not.toBeNull();
  });

  it("hides the vault id in the arguments of a call", () => {
    const { target } = render_reply({
      tool_events: [
        {
          ...bash,
          input_summary: '{"vault_id":"vault-a","path":"a.md"}',
          ok: true,
        },
      ],
    });

    expect(target.textContent).toContain("a.md");
    expect(target.textContent).not.toContain("vault-a");
  });

  it("says why a run failed, with the detail", () => {
    const { target } = render_reply({
      error: "The request failed.",
      error_detail: "HTTP 500",
    });

    expect(target.textContent).toContain("Failed: The request failed.");
    expect(target.textContent).toContain("HTTP 500");
  });

  it("says that a run was stopped", () => {
    const { target } = render_reply({ content: "half", stopped: true });

    expect(target.textContent).toContain("Stopped before the end");
  });

  it("lists the files of the reply and opens one", () => {
    const { target, on_open_path } = render_reply(
      { content: "ok", changed_files: ["a.md"] },
      { changed_files: ["a.md", "other.md"] },
    );

    const files = [
      ...target.querySelectorAll<HTMLElement>('[data-testid="changed-file"]'),
    ];
    expect(files.map((file) => file.textContent.trim())).toEqual(["a.md"]);
    files[0]?.click();
    expect(on_open_path).toHaveBeenCalledWith("a.md");
  });
});
