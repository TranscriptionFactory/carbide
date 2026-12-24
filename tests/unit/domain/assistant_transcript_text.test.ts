import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "$lib/features/assistant";
import type { RunRecord } from "$lib/features/assistant/types/run";
import type { AssistantToolEvent } from "$lib/features/assistant/types/session";
import { describe_conflict } from "$lib/features/assistant/domain/describe_conflict";
import { last_edited_note } from "$lib/features/assistant/domain/last_edited_note";
import { session_run_states } from "$lib/features/assistant/domain/session_run_state";
import {
  find_excerpt,
  has_words,
  search_words,
  searchable_text,
} from "$lib/features/assistant/domain/session_search";
import { turn_end_line } from "$lib/features/assistant/domain/turn_end_line";

function reply(changes: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: "a",
    role: "assistant",
    content: "text",
    citations: [],
    ...changes,
  };
}

function call(changes: Partial<AssistantToolEvent> = {}): AssistantToolEvent {
  return {
    id: "1",
    name: "edit_note",
    input_summary: "",
    ok: true,
    ...changes,
  };
}

const denied = call({
  ok: false,
  permission: {
    request_id: "r",
    options: [],
    resolved: { outcome: "selected:reject_once", auto: false },
  },
});

describe("the line that ends a turn", () => {
  it.each([
    [{ duration_ms: 12_400 }, "Finished after 12s"],
    [{ duration_ms: 12_400, stopped: true }, "Stopped after 12s"],
    [{ duration_ms: 65_000, error: "boom" }, "Failed after 1m 05s"],
    [
      {
        duration_ms: 12_000,
        stopped: true,
        tool_events: [call(), call({ ok: false })],
      },
      "Stopped after 12s · 2 tool calls, 1 failed",
    ],
    [
      { duration_ms: 3000, tool_events: [denied] },
      "Finished after 3s · 1 tool call, 1 denied",
    ],
    [{ stopped: true }, "Stopped before the end"],
    [{ tool_events: [call({ ok: false })] }, "1 tool call, 1 failed"],
    [{}, null],
    [{ tool_events: [call()] }, null],
    [{ duration_ms: 1000, notice: true }, null],
  ] as const)("%j reads %s", (changes, line) => {
    expect(turn_end_line(reply(changes as Partial<AssistantMessage>))).toBe(
      line,
    );
  });
});

describe("the text of a conflict", () => {
  const target = { kind: "note", note_path: "a.md" } as const;
  const base_content = "one\ntwo\nthree\n";

  it("names the line and not the offsets", () => {
    const conflict = { hunk_id: "h", start: 8, end: 13, reason: "It moved." };
    expect(describe_conflict({ target, base_content, conflict })).toBe(
      "The note changed near line 3. It moved.",
    );
  });

  it.each([
    ["the whole text", base_content, base_content.length],
    ["an unknown text", undefined, 5],
  ])("names no line for %s", (_name, base, end) => {
    const conflict = { hunk_id: "h", start: 0, end, reason: "It moved." };
    const proposal = {
      target,
      conflict,
      ...(base ? { base_content: base } : {}),
    };
    expect(describe_conflict(proposal)).toBe("The note changed. It moved.");
  });
});

describe("a search in the text of a chat", () => {
  it("needs each word, in the title or in the text", () => {
    const words = search_words("  Solar  PANEL ");
    expect(find_excerpt("Solar", "a panel on the roof", words)).toContain(
      "panel",
    );
    expect(find_excerpt("Roof", "a panel", words)).toBeNull();
    expect(find_excerpt("Solar panel", "nothing", words)).toBe("");
    expect(has_words("The solar panel", words)).toBe(true);
  });

  it("cuts the excerpt around the word", () => {
    const text = `${"x ".repeat(100)}needle\n\n${"y ".repeat(200)}`;
    const excerpt = find_excerpt("t", text, ["needle"]) ?? "";
    expect(excerpt).toMatch(/^….*needle y.*…$/);
    expect(excerpt.length).toBeLessThan(130);
  });

  it("leaves out the tool messages that the transcript does not show", () => {
    const messages = [
      reply({ role: "user", content: "question" }),
      reply({ role: "tool", content: "secret payload" }),
      reply({ content: "answer" }),
    ];
    expect(searchable_text(messages)).toBe("question\nanswer");
  });
});

describe("the state of a session in the list", () => {
  const run = (status: RunRecord["status"], session_id = "s") =>
    ({ status, origin: { session_id } }) as RunRecord;

  it.each([
    [["awaiting_permission"], "needs_you"],
    [["streaming"], "working"],
    [["aborted"], "stopped"],
    [["error"], "failed"],
    [["done"], undefined],
    [["error", "done"], undefined],
    [["done", "starting"], "working"],
  ] as const)("runs %j give %s", (statuses, state) => {
    expect(session_run_states(statuses.map((s) => run(s))).get("s")).toBe(
      state,
    );
  });
});

describe("the note that an agent edited last", () => {
  const last = (...events: AssistantToolEvent[]) =>
    last_edited_note(events, "/vault")?.note_path;

  it("takes the last finished edit, as a path in the vault", () => {
    expect(
      last(
        call({ kind: "edit", paths: ["/vault/a.md"] }),
        call({ kind: "edit", paths: ["b.md"] }),
        call({ kind: "edit", paths: ["c.md"], ok: undefined as never }),
      ),
    ).toBe("b.md");
  });

  it("takes the new path of a rename", () => {
    expect(last(call({ kind: "move", paths: ["old.md", "new.md"] }))).toBe(
      "new.md",
    );
  });

  it("knows a Carbide tool that states no kind", () => {
    const name = "mcp__carbide__update_note";
    expect(last(call({ name, kind: "other", paths: ["a.md"] }))).toBe("a.md");
  });

  it.each([
    ["a failed edit", call({ kind: "edit", paths: ["a.md"], ok: false })],
    ["a read", call({ name: "read_note", kind: "read", paths: ["a.md"] })],
    ["a delete", call({ kind: "delete", paths: ["a.md"] })],
    [
      "a delete with no kind",
      call({
        name: "mcp__carbide__delete_note",
        kind: "other",
        paths: ["a.md"],
      }),
    ],
    ["a path outside", call({ kind: "edit", paths: ["/etc/a.md"] })],
    ["a path above", call({ kind: "edit", paths: ["../a.md"] })],
    ["another file type", call({ kind: "edit", paths: ["a.canvas"] })],
  ])("leaves out %s", (_name, event) => {
    expect(last(event)).toBeUndefined();
  });
});
