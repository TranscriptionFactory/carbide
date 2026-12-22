/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import RagMessageView from "$lib/features/assistant/ui/chat_message.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { AssistantMessage } from "$lib/features/assistant";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import type { AppContext } from "$lib/app/di/create_app_context";

let cleanups: Array<() => void> = [];

function make_message(overrides?: Partial<AssistantMessage>): AssistantMessage {
  return {
    id: "m1",
    role: "assistant",
    content: "Done.",
    citations: [],
    ...overrides,
  };
}

function render_message(props: {
  message: AssistantMessage;
  is_streaming?: boolean;
  changed_files?: string[];
}) {
  const execute = vi.fn().mockResolvedValue(undefined);
  const rendered = render_with_app_context(RagMessageView, {
    app_context: {
      stores: {
        assistant_chat: { last_reply_id: null },
        editor: { open_note: null },
        vault: { vault: { path: "/vault/root" } },
      },
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props,
  });
  cleanups.push(() => rendered.cleanup());
  return { target: rendered.target, execute };
}

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

describe("AssistantMessage tool events", () => {
  it("shows a spinner for a running tool and a cross for a failed one", () => {
    const { target } = render_message({
      message: make_message({
        tool_events: [
          { name: "write_note", input_summary: "inbox/a.md", ok: true },
          { name: "search_notes", input_summary: "projects", ok: false },
          { name: "read_note", input_summary: "inbox/b.md" },
        ],
      }),
      is_streaming: true,
    });
    expect(target.textContent).toContain("Tool calls");
    expect(target.textContent).toContain("write_note");
    expect(target.textContent).toContain("inbox/a.md");
    expect(target.querySelectorAll(".animate-spin")).toHaveLength(1);
    expect(target.querySelectorAll('[aria-label="Failed"]')).toHaveLength(1);
    // Checks are keyed on the live completion transition; a card that mounts
    // already settled shows none.
    expect(target.querySelectorAll('[aria-label="Succeeded"]')).toHaveLength(0);
  });

  it("renders no tool block for a plain message", () => {
    const { target } = render_message({ message: make_message() });
    expect(target.textContent).not.toContain("Tool calls");
  });
});

describe("AssistantMessage changed files", () => {
  it("lists changed files and opens the note on click", () => {
    const { target, execute } = render_message({
      message: make_message(),
      changed_files: ["inbox/organized.md", "projects/plan.md"],
    });
    expect(target.textContent).toContain("Changed files");
    const buttons = [...target.querySelectorAll("button")].filter((el) =>
      el.textContent?.includes("projects/plan.md"),
    );
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_open_citation,
      "projects/plan.md",
    );
  });

  it("omits the block when no files changed", () => {
    const { target } = render_message({ message: make_message() });
    expect(target.textContent).not.toContain("Changed files");
  });
});

describe("AssistantMessage agent-mode citations", () => {
  it("derives citation rows from read-tool events and opens the note", () => {
    const { target, execute } = render_message({
      message: make_message({
        tool_events: [
          {
            name: "mcp__carbide__read_note",
            input_summary: '{"path":"notes/a.md"}',
            ok: true,
          },
          {
            name: "mcp__carbide__search_notes",
            input_summary: '{"query":"x"}',
            ok: true,
          },
        ],
      }),
    });
    expect(target.textContent).toContain("Sources");
    const buttons = [...target.querySelectorAll("button")].filter((el) =>
      el.textContent?.includes("notes/a.md"),
    );
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_open_citation,
      "notes/a.md",
    );
  });

  it("normalizes absolute harness paths to vault-relative citations", () => {
    const { target, execute } = render_message({
      message: make_message({
        tool_events: [
          {
            name: "Read",
            input_summary: "",
            paths: ["/vault/root/notes/deep/b.md"],
            ok: true,
          },
        ],
      }),
    });
    const buttons = [...target.querySelectorAll("button")].filter((el) =>
      el.textContent?.includes("notes/deep/b.md"),
    );
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_open_citation,
      "notes/deep/b.md",
    );
  });

  it("omits the citation block when no read tools carry a path", () => {
    const { target } = render_message({
      message: make_message({
        tool_events: [
          {
            name: "mcp__carbide__update_note",
            input_summary: '{"path":"notes/a.md"}',
            ok: true,
          },
        ],
      }),
    });
    expect(target.textContent).not.toContain("Sources");
  });
});

describe("AssistantMessage markdown links", () => {
  it("opens a relative markdown link as a note instead of navigating", () => {
    const { target, execute } = render_message({
      message: make_message({ content: "See [A note](notes/a.md)." }),
    });
    const anchor = target.querySelector("a");
    expect(anchor).not.toBeNull();
    anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.rag_open_citation,
      "notes/a.md",
    );
  });

  it("routes external links through the shell opener", () => {
    const { target, execute } = render_message({
      message: make_message({ content: "See [docs](https://example.com)." }),
    });
    const anchor = target.querySelector("a");
    expect(anchor).not.toBeNull();
    anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.shell_open_url,
      "https://example.com",
    );
  });
});
