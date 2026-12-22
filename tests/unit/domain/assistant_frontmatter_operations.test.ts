import { describe, expect, it } from "vitest";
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
