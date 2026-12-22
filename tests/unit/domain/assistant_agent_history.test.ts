import { describe, expect, it } from "vitest";
import { session_messages_to_history } from "$lib/features/assistant";
import type { AssistantMessage, AssistantRole } from "$lib/features/assistant";

function msg(
  partial: Partial<AssistantMessage> & {
    role: AssistantRole;
    content: string;
  },
): AssistantMessage {
  return { id: crypto.randomUUID(), citations: [], ...partial };
}

describe("session_messages_to_history", () => {
  it("maps roles, tool_calls, and tool_call_id in order", () => {
    const history = session_messages_to_history([
      msg({ role: "user", content: "find the note" }),
      msg({
        role: "assistant",
        content: "searching",
        tool_calls: [{ id: "c1", name: "search", arguments: '{"q":"x"}' }],
      }),
      msg({ role: "tool", content: "one hit", tool_call_id: "c1" }),
      msg({ role: "assistant", content: "here it is" }),
    ]);

    expect(history.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(history[0]?.tool_calls).toBeUndefined();
    expect(history[1]?.tool_calls).toEqual([
      { id: "c1", name: "search", arguments: '{"q":"x"}' },
    ]);
    expect(history[2]?.tool_call_id).toBe("c1");
    expect(history[2]?.content).toBe("one hit");
    expect(history[3]?.tool_calls).toBeUndefined();
  });

  it("evicts oldest-first beyond the 40-message cap", () => {
    const messages = Array.from({ length: 45 }, (_, i) =>
      msg({ role: "user", content: `m${i}` }),
    );

    const history = session_messages_to_history(messages);

    expect(history).toHaveLength(40);
    expect(history[0]?.content).toBe("m5");
    expect(history.at(-1)?.content).toBe("m44");
  });

  it("drops an orphaned tool result when its call was evicted by the cap", () => {
    const messages: AssistantMessage[] = [
      msg({
        role: "assistant",
        content: "searching",
        tool_calls: [{ id: "c1", name: "search", arguments: "{}" }],
      }),
      msg({ role: "tool", content: "hit", tool_call_id: "c1" }),
      ...Array.from({ length: 39 }, (_, i) =>
        msg({ role: "user", content: `u${i}` }),
      ),
    ];

    const history = session_messages_to_history(messages);

    expect(history).toHaveLength(39);
    expect(history.every((m) => m.role !== "tool")).toBe(true);
    expect(history[0]?.content).toBe("u0");
  });

  describe("the tool record of a reply", () => {
    const reply = (partial: Partial<AssistantMessage>) =>
      session_messages_to_history([
        msg({ role: "assistant", content: "", ...partial }),
      ]);

    it("lists each tool with its target and its result", () => {
      const [message] = reply({
        content: "Done.",
        tool_events: [
          {
            name: "edit_note",
            input_summary: "{}",
            paths: ["a.md"],
            ok: true,
          },
          {
            name: "rename_note",
            input_summary: "{}",
            paths: ["b.md", "c.md"],
            ok: true,
          },
          {
            name: "delete_note",
            input_summary: "{}",
            paths: ["d.md"],
            ok: false,
            result_summary: "denied by the user",
          },
          { name: "search_notes", input_summary: '{"query":"x"}', ok: true },
          { name: "read_note", input_summary: "{}", paths: ["e.md"] },
        ],
      });

      expect(message?.content.split("\n").slice(-5)).toEqual([
        "- edit_note a.md: ok",
        "- rename_note b.md, c.md: ok",
        "- delete_note d.md: failed (denied by the user)",
        '- search_notes {"query":"x"}: ok',
        "- read_note e.md: not finished",
      ]);
      expect(message?.content).toMatch(/^Done\.\n\n/);
      expect(message?.tool_calls).toBeUndefined();
    });

    it("gives a reply that has tools and no text a content", () => {
      const [message] = reply({
        tool_events: [
          { name: "edit_note", input_summary: "{}", paths: ["a.md"], ok: true },
        ],
      });

      expect(message?.content).toContain("- edit_note a.md: ok");
      expect(message?.content).toBe(message?.content.trim());
    });

    it("leaves out a reply with no text and no tools", () => {
      expect(reply({ reasoning: "hm", error: "failed" })).toEqual([]);
    });

    it("keeps the newest calls of a long turn and counts the others", () => {
      const [message] = reply({
        tool_events: Array.from({ length: 60 }, (_, index) => ({
          name: "edit_note",
          input_summary: "{}",
          paths: [`n${String(index)}.md`],
          ok: true,
        })),
      });

      expect(message?.content).toContain("10 earlier calls");
      expect(message?.content).not.toContain("n9.md");
      expect(message?.content).toContain("n10.md");
      expect(message?.content).toContain("n59.md");
    });
  });
});
