import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  apply_edit_operations,
  operation_hunks,
  validate_edit_operations,
} from "$lib/features/assistant/domain/edit_operations";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import type { EditOperation } from "$lib/features/assistant/types/edit_operation";
import type { Proposal } from "$lib/features/assistant/types/proposal";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const NOTE = "---\ntitle: Hello\n---\nbody\n";

function set_property(
  base: string,
  key: string,
  value: unknown,
  hunk_id = key,
): EditOperation {
  return {
    kind: "set_frontmatter",
    base_revision: compute_note_revision(base),
    hunk_id,
    key,
    value,
  };
}

function proposal(base: string, operations: EditOperation[]): Proposal {
  return make_proposal({
    base_content: base,
    base_revision: compute_note_revision(base),
    operations,
    hunks: operation_hunks(base, operations),
  });
}

describe("set_frontmatter over a note that changed", () => {
  it.each([
    [
      "with frontmatter",
      NOTE,
      "---\ntitle: Hello\nstatus: open\nowner: me\n---\nbody\n",
    ],
    [
      "without frontmatter",
      "body\n",
      "---\nstatus: open\nowner: me\n---\nbody\n",
    ],
  ])("adds a second new property %s", (_, base, expected) => {
    const status = proposal(base, [set_property(base, "status", "open")]);
    const owner = proposal(base, [set_property(base, "owner", "me")]);

    const first = apply_edit_operations(status, base);
    const second = apply_edit_operations(owner, first.content);

    expect(second).toEqual({ content: expected, conflict: null });
  });

  it("changes an existing property beside one the user added", () => {
    const p = proposal(NOTE, [set_property(NOTE, "title", "Bye")]);

    const result = apply_edit_operations(
      p,
      "---\ntitle: Hello\ntags:\n  - a\n---\nbody, edited\n",
    );

    expect(result).toEqual({
      content: "---\ntitle: Bye\ntags:\n  - a\n---\nbody, edited\n",
      conflict: null,
    });
  });

  it.each([
    ["changed", "---\ntitle: Mine\n---\nbody\n"],
    ["removed", "---\nother: 1\n---\nbody\n"],
  ])("conflicts when the user %s the same property", (_, current) => {
    const p = proposal(NOTE, [set_property(NOTE, "title", "Bye")]);

    const result = apply_edit_operations(p, current);

    expect(result.content).toBe(current);
    expect(result.conflict).toMatchObject({ hunk_id: "title" });
    expect(result.conflict?.reason).toContain("title");
  });

  it("conflicts when the user added the proposed key with another value", () => {
    const p = proposal(NOTE, [set_property(NOTE, "status", "open")]);
    const current = "---\ntitle: Hello\nstatus: closed\n---\nbody\n";

    expect(apply_edit_operations(p, current).conflict).not.toBeNull();
  });

  it("changes nothing when the property already holds the proposed value", () => {
    const p = proposal(NOTE, [set_property(NOTE, "tags", ["a", "b"])]);
    const current = "---\ntitle: Hello\ntags: [a, b]\n---\nbody\n";

    expect(apply_edit_operations(p, current)).toEqual({
      content: current,
      conflict: null,
    });
  });
});

describe("set_frontmatter on a different note at the same path", () => {
  it.each([
    ["a new property", NOTE, "status", "Other text\n"],
    [
      "a property with an equal value",
      "---\ndraft: true\n---\nbody\n",
      "draft",
      "---\ndraft: true\n---\n",
    ],
    ["a new property in an emptied note", NOTE, "status", ""],
  ])("conflicts for %s", (_case, base, key, text) => {
    const current = text.replace("draft: true", "draft:  true");
    const p = proposal(base, [set_property(base, key, "open")]);

    const result = apply_edit_operations(p, current);

    expect(result.content).toBe(current);
    expect(result.conflict).toMatchObject({ hunk_id: key });
  });

  it("applies when the draft was made for a note with no text", () => {
    const p = proposal("", [set_property("", "status", "open")]);

    expect(apply_edit_operations(p, "first words\n")).toEqual({
      content: "---\nstatus: open\n---\nfirst words\n",
      conflict: null,
    });
  });
});

describe("several set_frontmatter operations in one proposal", () => {
  it.each([
    ["two hunks", "status", "owner"],
    ["one hunk", "shared", "shared"],
  ])("adds two new properties in %s", (_, first_hunk, second_hunk) => {
    const p = proposal(NOTE, [
      set_property(NOTE, "status", "open", first_hunk),
      set_property(NOTE, "owner", "me", second_hunk),
    ]);

    expect(() => {
      validate_edit_operations(p);
    }).not.toThrow();
    expect(apply_edit_operations(p, NOTE).content).toBe(
      "---\ntitle: Hello\nstatus: open\nowner: me\n---\nbody\n",
    );
  });

  it("applies only the selected property", () => {
    const p = proposal(NOTE, [
      set_property(NOTE, "status", "open"),
      set_property(NOTE, "owner", "me"),
    ]);
    p.hunks = p.hunks.map((hunk) => ({
      ...hunk,
      selected: hunk.id === "owner",
    }));

    expect(apply_edit_operations(p, NOTE).content).toBe(
      "---\ntitle: Hello\nowner: me\n---\nbody\n",
    );
  });

  it("applies a property together with a text edit", () => {
    const start = NOTE.indexOf("body");
    const p = proposal(NOTE, [
      {
        kind: "replace_span",
        base_revision: compute_note_revision(NOTE),
        hunk_id: "text",
        start,
        end: start + 4,
        text: "BODY",
      },
      set_property(NOTE, "status", "open"),
    ]);

    expect(apply_edit_operations(p, `${NOTE}tail\n`).content).toBe(
      "---\ntitle: Hello\nstatus: open\n---\nBODY\ntail\n",
    );
  });

  it("refuses the same key twice", () => {
    const p = proposal(NOTE, [set_property(NOTE, "status", "open")]);
    p.operations?.push(set_property(NOTE, "status", "closed"));

    expect(() => {
      validate_edit_operations(p);
    }).toThrow("Overlapping");
  });

  it("refuses a text edit that overlaps the property", () => {
    const start = NOTE.indexOf("Hello");
    const p = proposal(NOTE, [set_property(NOTE, "title", "Bye")]);
    p.operations?.push({
      kind: "replace_span",
      base_revision: compute_note_revision(NOTE),
      hunk_id: "title",
      start,
      end: start + 5,
      text: "Other",
    });

    expect(() => {
      validate_edit_operations(p);
    }).toThrow("Overlapping");
  });
});

describe("set_frontmatter changes only the lines of its key", () => {
  const LONG = "a word ".repeat(30).trim();

  it.each([
    [
      "a long value of another key",
      `---\nsummary: ${LONG}\nx: 1\n---\nbody\n`,
      "x",
      2,
      `---\nsummary: ${LONG}\nx: 2\n---\nbody\n`,
    ],
    [
      "lists, quotes and comment spacing of other keys",
      "---\ntags: [a,b]\ndate: 2026-01-02   # when\nq: 'x'\nl:\n- a\n- b\n---\nbody\n",
      "x",
      2,
      "---\ntags: [a,b]\ndate: 2026-01-02   # when\nq: 'x'\nl:\n- a\n- b\nx: 2\n---\nbody\n",
    ],
    [
      "CRLF line ends with a new key",
      "---\r\na: 1\r\nb: 2\r\n---\r\nbody\r\n",
      "c",
      [1, 2],
      "---\r\na: 1\r\nb: 2\r\nc:\r\n  - 1\r\n  - 2\r\n---\r\nbody\r\n",
    ],
    [
      "CRLF line ends with a changed key",
      "---\r\na: 1\r\nb: 2\r\n---\r\nbody\r\n",
      "a",
      3,
      "---\r\na: 3\r\nb: 2\r\n---\r\nbody\r\n",
    ],
    [
      "mixed line ends of other keys",
      "---\r\na: 1\nb: 2\r\n---\r\n",
      "b",
      3,
      "---\r\na: 1\nb: 3\r\n---\r\n",
    ],
    [
      "a CRLF note without frontmatter",
      "body\r\n",
      "a",
      1,
      "---\r\na: 1\r\n---\r\nbody\r\n",
    ],
    [
      "a list between two formatted keys",
      "---\na: [x,y]\nl:\n- a\n- b\n# note\nz: [p,q]\n---\n",
      "l",
      ["c"],
      "---\na: [x,y]\nl:\n  - c\n# note\nz: [p,q]\n---\n",
    ],
    [
      "a block text before a formatted key",
      "---\nt: |\n  one\n  two\nz: [p,q]\n---\n",
      "t",
      "three",
      "---\nt: |-\n  three\nz: [p,q]\n---\n",
    ],
    [
      "an empty value",
      "---\na:\nz: [p,q]\n---\n",
      "a",
      1,
      "---\na: 1\nz: [p,q]\n---\n",
    ],
    [
      "a comment on the changed line",
      "---\na: 1 # why\nz: [p,q]\n---\n",
      "a",
      2,
      "---\na: 2 # why\nz: [p,q]\n---\n",
    ],
    [
      "a value that is already set",
      "---\na: [x,y]\n---\nbody\n",
      "a",
      ["x", "y"],
      "---\na: [x,y]\n---\nbody\n",
    ],
  ])("keeps %s", (_case, base, key, value, expected) => {
    const p = proposal(base, [set_property(base, key, value)]);

    expect(apply_edit_operations(p, base)).toEqual({
      content: expected,
      conflict: null,
    });
  });

  it("does not fold a long new value", () => {
    const p = proposal(NOTE, [set_property(NOTE, "summary", LONG)]);

    expect(apply_edit_operations(p, NOTE).content).toBe(
      `---\ntitle: Hello\nsummary: ${LONG}\n---\nbody\n`,
    );
  });

  it.each([
    ["a flow mapping", "---\n{a: 1, b: 2}\n---\n", "a", { a: 5, b: 2 }],
    [
      "an anchor that another key uses",
      "---\na: &v 1\nb: *v\n---\n",
      "a",
      { a: 5, b: 5 },
    ],
    ["an indented mapping", "---\n  a: 1\n---\n", "c", { a: 1, c: 5 }],
    ["a quoted key", '---\n"a": 1\nb: 2\n---\n', "a", { a: 5, b: 2 }],
  ])("still sets the property in %s", (_case, base, key, expected) => {
    const p = proposal(base, [set_property(base, key, 5)]);
    const { content } = apply_edit_operations(p, base);

    expect(parse(content.split("---\n")[1] ?? "")).toEqual(expected);
  });
});
