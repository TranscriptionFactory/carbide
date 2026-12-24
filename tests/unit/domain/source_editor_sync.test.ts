import { describe, expect, it } from "vitest";
import {
  compute_text_change,
  rebase_unpublished_edit,
  sync_source_editor_markdown,
} from "$lib/features/editor/domain/source_editor_sync";

describe("sync_source_editor_markdown", () => {
  it("initializes the local buffer from the external markdown", () => {
    expect(
      sync_source_editor_markdown({
        content: "",
        applied_markdown: null,
        next_markdown: "alpha",
      }),
    ).toEqual({
      content: "alpha",
      applied_markdown: "alpha",
    });
  });

  it("keeps local edits while the external markdown is still stale", () => {
    expect(
      sync_source_editor_markdown({
        content: "alpha!",
        applied_markdown: "alpha",
        next_markdown: "alpha",
      }),
    ).toEqual({
      content: "alpha!",
      applied_markdown: "alpha",
    });
  });

  it("accepts the external markdown once it catches up to the local edit", () => {
    expect(
      sync_source_editor_markdown({
        content: "alpha!",
        applied_markdown: "alpha",
        next_markdown: "alpha!",
      }),
    ).toEqual({
      content: "alpha!",
      applied_markdown: "alpha!",
    });
  });

  it("applies external markdown updates that differ from the local buffer", () => {
    expect(
      sync_source_editor_markdown({
        content: "alpha!",
        applied_markdown: "alpha!",
        next_markdown: "beta",
      }),
    ).toEqual({
      content: "beta",
      applied_markdown: "beta",
    });
  });

  it("skips replace when store already matches editor content", () => {
    expect(
      sync_source_editor_markdown({
        content: "hello",
        applied_markdown: "old",
        next_markdown: "hello",
      }),
    ).toEqual({
      content: "hello",
      applied_markdown: "hello",
    });
  });

  it("applies normalized round-trip that differs from editor content", () => {
    expect(
      sync_source_editor_markdown({
        content: "hello ",
        applied_markdown: "old",
        next_markdown: "hello",
      }),
    ).toEqual({
      content: "hello",
      applied_markdown: "hello",
    });
  });

  it("forces content update when applied_markdown is reset to null (note change)", () => {
    expect(
      sync_source_editor_markdown({
        content: "old note content",
        applied_markdown: null,
        next_markdown: "new note content",
      }),
    ).toEqual({
      content: "new note content",
      applied_markdown: "new note content",
    });
  });

  it("applies content even when old content matches applied_markdown after null reset", () => {
    const result = sync_source_editor_markdown({
      content: "note A",
      applied_markdown: null,
      next_markdown: "note B",
    });
    expect(result.content).toBe("note B");

    const no_op = sync_source_editor_markdown({
      content: "note B",
      applied_markdown: "note B",
      next_markdown: "note B",
    });
    expect(no_op.content).toBe("note B");
  });
});

describe("compute_text_change", () => {
  it.each([
    ["equal text", "abc", "abc", null],
    ["insert in the middle", "abcd", "abXcd", { from: 2, to: 2, insert: "X" }],
    ["delete at the end", "abcd", "ab", { from: 2, to: 4, insert: "" }],
    ["replace at the start", "abcd", "Zbcd", { from: 0, to: 1, insert: "Z" }],
    ["repeated characters", "aaa", "aaaa", { from: 3, to: 3, insert: "a" }],
    ["full replacement", "abc", "xyz", { from: 0, to: 3, insert: "xyz" }],
  ])("%s", (_label, current, next, expected) => {
    expect(compute_text_change(current, next)).toEqual(expected);
  });

  it.each([
    ["abcdef", "abXYef"],
    ["", "new"],
    ["old", ""],
    ["line one\nline two\n", "line one\nline 2\nthree\n"],
  ])("applying the change to %j yields %j", (current, next) => {
    const change = compute_text_change(current, next);
    if (!change) throw new Error("expected a change");
    expect(
      current.slice(0, change.from) + change.insert + current.slice(change.to),
    ).toBe(next);
  });
});

describe("rebase_unpublished_edit", () => {
  const base = "one\n\ntwo\n\nthree\n";

  it.each([
    ["no local edit", base, "new\n", "new\n"],
    ["no other change", "one \n\ntwo\n\nthree\n", base, null],
    [
      "a change after the edit",
      "one \n\ntwo\n\nthree\n",
      "one\n\ntwo\n\nthree!\n",
      "one \n\ntwo\n\nthree!\n",
    ],
    [
      "a change before the edit",
      "one\n\ntwo\n\nthree \n",
      "ONE and more\n\ntwo\n\nthree\n",
      "ONE and more\n\ntwo\n\nthree \n",
    ],
    [
      "changes on the two sides of the edit",
      "one\n\ntwo \n\nthree\n",
      "ONE\n\ntwo\n\nTHREE\n",
      "ONE\n\ntwo \n\nTHREE\n",
    ],
    [
      "two additions at the same place",
      "one local\n\ntwo\n\nthree\n",
      "one other\n\ntwo\n\nthree\n",
      "one other local\n\ntwo\n\nthree\n",
    ],
    [
      "a change of the edited line itself",
      "one\n\ntwXo\n\nthree\n",
      "one\n\nT-W-O\n\nthree\n",
      "one\n\ntwXo\n\nthree\n",
    ],
  ])("%s", (_name, local, next, expected) => {
    expect(rebase_unpublished_edit({ base, local, next })).toBe(
      expected ?? local,
    );
  });

  it("keeps an edit at the start of a text that starts with an empty line", () => {
    expect(
      rebase_unpublished_edit({
        base: "\none\ntwo\n",
        local: "x\none\ntwo\n",
        next: "new\none\nTWO\n",
      }),
    ).toBe("x\none\ntwo\n");
  });
});
