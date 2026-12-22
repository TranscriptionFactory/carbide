import { describe, expect, it, vi } from "vitest";
import { create_chat_seam } from "../helpers/assistant_chat_seam";
import type {
  AssistantChatStreamEvent,
  RunOutcome,
  RunStarter,
} from "$lib/features/assistant";

const ANSWER = "The migration finished [1";

const search = {
  search_blocks: vi.fn().mockResolvedValue([]),
  hybrid_search: vi.fn().mockResolvedValue({
    hits: [
      {
        note: {
          id: "1",
          path: "notes/q.md",
          name: "q",
          title: "Q",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 100,
          file_type: "md",
        },
        score: 0.9,
        source: "both",
      },
    ],
    keyword_only: null,
  }),
};
const notes = { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) };

const run_starter: RunStarter = {
  start(_spec, sink) {
    const text = `${ANSWER}]`;
    const error = { message: "Connection lost.", detail: "" };
    const outcome: RunOutcome = { status: "error", error, text };
    sink?.on_event("run-1", { type: "text", text: ANSWER });
    sink?.on_event("run-1", { type: "text", text: "]" });
    sink?.on_end?.("run-1", outcome);
    return Promise.resolve({
      id: "run-1",
      stop: () => {},
      outcome: Promise.resolve(outcome),
    });
  },
};

describe("chat failure after a partial answer", () => {
  it("yields the text and the sources of the last paragraph before the error", async () => {
    const { chat } = create_chat_seam({ search, notes, run_starter });
    const events: AssistantChatStreamEvent[] = [];
    for await (const event of chat.query({
      question: "q",
      provider_config: {
        id: "claude",
        name: "Claude Code",
        transport: { kind: "cli", command: "claude", args: ["-p"] },
      },
    })) {
      events.push(event);
    }

    const answer_events = events.filter((event) =>
      ["text", "citation", "error"].includes(event.type),
    );
    expect(answer_events.at(-1)).toMatchObject({ type: "error" });
    expect(answer_events.at(-2)).toMatchObject({
      type: "citation",
      citation: { index: 1, note_path: "notes/q.md" },
    });
    expect(
      answer_events.map((event) => (event.type === "text" ? event.text : "")),
    ).toContain(`${ANSWER}]`);
  });
});
