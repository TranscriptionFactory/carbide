import { describe, expect, it } from "vitest";
import cases from "../../fixtures/heading_match_cases.json";
import {
  apply_edit_operations,
  operation_hunks,
} from "$lib/features/assistant/domain/edit_operations";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import type { EditOperation } from "$lib/features/assistant/types/edit_operation";
import type { Proposal } from "$lib/features/assistant/types/proposal";

function insert_at(content: string, heading: string): string {
  const base_revision = compute_note_revision(content);
  const operations: EditOperation[] = [
    {
      kind: "insert_at_heading",
      base_revision,
      hunk_id: "h",
      heading,
      text: "inserted",
    },
  ];
  const proposal = {
    target: { kind: "note", note_path: "a.md" },
    base_content: content,
    base_revision,
    operations,
    hunks: operation_hunks(content, operations),
  } as Proposal;
  return apply_edit_operations(proposal, content).content;
}

describe("insert_at_heading uses the match rule of the note tools", () => {
  it.each(cases)("$name", ({ content, heading, insert_after_line }) => {
    if (insert_after_line === null) {
      expect(() => insert_at(content, heading)).toThrow("uniquely");
      return;
    }
    const lines = content.split("\n");
    const line_end = lines[insert_after_line - 1]?.endsWith("\r") ? "\r" : "";
    const expected = lines.map((line) => line.replace(/\r$/, ""));
    expected.splice(insert_after_line, 0, "inserted");
    expect(insert_at(content, heading).replaceAll("\r", "")).toBe(
      expected.join("\n"),
    );
    expect(insert_at(content, heading).includes("\r")).toBe(line_end !== "");
  });
});
