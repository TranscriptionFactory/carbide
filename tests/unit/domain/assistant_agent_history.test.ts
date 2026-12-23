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

const NO_REPLY = "(No reply text was saved for this message.)";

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
    const messages = Array.from({ length: 46 }, (_, i) =>
      msg({ role: i % 2 === 0 ? "user" : "assistant", content: `m${i}` }),
    );

    const history = session_messages_to_history(messages);

    expect(history).toHaveLength(40);
    expect(history[0]?.content).toBe("m6");
    expect(history.at(-1)?.content).toBe("m45");
  });

  it("drops an orphaned tool result when its call was evicted by the cap", () => {
    const messages: AssistantMessage[] = [
      msg({ role: "user", content: "find the note" }),
      msg({
        role: "assistant",
        content: "searching",
        tool_calls: [{ id: "c1", name: "search", arguments: "{}" }],
      }),
      msg({ role: "tool", content: "hit", tool_call_id: "c1" }),
      msg({ role: "assistant", content: "found" }),
      ...Array.from({ length: 38 }, (_, i) =>
        msg({ role: i % 2 === 0 ? "user" : "assistant", content: `u${i}` }),
      ),
    ];

    const history = session_messages_to_history(messages);

    expect(history).toHaveLength(38);
    expect(history.every((m) => m.role !== "tool")).toBe(true);
    expect(history[0]?.content).toBe("u0");
  });

  describe("the tool record of a reply", () => {
    const reply = (partial: Partial<AssistantMessage>) =>
      session_messages_to_history([
        msg({ role: "user", content: "do it" }),
        msg({ role: "assistant", content: "", ...partial }),
      ]).slice(1);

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

    it("sends only a short note for a reply with no text and no tools", () => {
      expect(reply({ reasoning: "hm", error: "failed" })).toEqual([
        { role: "assistant", content: NO_REPLY },
      ]);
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

  describe("the sequence of roles", () => {
    const user = (content: string) => msg({ role: "user", content });
    const answer = (content: string) => msg({ role: "assistant", content });

    it("does not open on an assistant message when the cap cuts an exchange", () => {
      const messages = Array.from({ length: 41 }, (_, i) =>
        i % 2 === 0 ? user(`m${String(i)}`) : answer(`m${String(i)}`),
      );

      const history = session_messages_to_history([
        ...messages,
        answer("last"),
        user("open"),
      ]);

      expect(history[0]?.role).toBe("user");
      expect(history.length).toBeLessThanOrEqual(40);
    });

    it("keeps two user messages apart when the reply between them is empty", () => {
      const history = session_messages_to_history([
        user("first"),
        answer(""),
        user("second"),
        answer("reply"),
      ]);

      expect(history).toEqual([
        { role: "user", content: "first" },
        { role: "assistant", content: NO_REPLY },
        { role: "user", content: "second" },
        { role: "assistant", content: "reply" },
      ]);
    });

    it("ends on an assistant message, because the prompt follows as a user message", () => {
      const history = session_messages_to_history([
        user("first"),
        answer("reply"),
        user("second"),
        answer(""),
      ]);

      expect(history.map((m) => m.role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
    });

    it("joins a reply and the notice that follows it", () => {
      const history = session_messages_to_history([
        user("first"),
        answer("reply"),
        msg({ role: "assistant", content: "Step cap reached.", notice: true }),
      ]);

      expect(history).toEqual([
        { role: "user", content: "first" },
        { role: "assistant", content: "reply\n\nStep cap reached." },
      ]);
    });

    it("keeps the tool calls of a reply that it joins to the text before it", () => {
      const tool_calls = [{ id: "c1", name: "search", arguments: "{}" }];
      const history = session_messages_to_history([
        user("first"),
        answer("let me look"),
        msg({ role: "assistant", content: "searching", tool_calls }),
        msg({ role: "tool", content: "hit", tool_call_id: "c1" }),
        answer("done"),
      ]);

      expect(history.map((m) => m.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      expect(history[1]?.tool_calls).toEqual(tool_calls);
    });
  });
});
