import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  apply_edit_operations,
  parse_stored,
  type Proposal,
  type StoredProposals,
} from "$lib/features/assistant";

// Written by the code of the tag v2.51.4: two properties for each note, and the
// second one is not selected.
const STORED = JSON.parse(
  readFileSync("tests/fixtures/proposals_v2_51_4.json", "utf8"),
) as StoredProposals;

function load(note_path: string): Proposal {
  const found = parse_stored(STORED).find(
    ({ target }) => target.kind === "note" && target.note_path === note_path,
  );
  if (!found) throw new Error(`${note_path}: no proposal was loaded`);
  return found;
}

describe("a property proposal that v2.51.4 saved", () => {
  it.each(["inline-list.md", "long-line.md", "folded-line.md", "crlf.md"])(
    "loads with the choices of the user and changes one line: %s",
    (note_path) => {
      const proposal = load(note_path);
      expect(proposal.hunks.map((h) => [h.id, h.selected])).toEqual([
        ["h1", true],
        ["h2", false],
      ]);

      const base = proposal.base_content ?? "";
      const line_end = base.includes("\r\n") ? "\r\n" : "\n";
      expect(apply_edit_operations(proposal, base)).toEqual({
        conflict: null,
        content: base.replace(
          `${line_end}---${line_end}`,
          `${line_end}status: done${line_end}---${line_end}`,
        ),
      });
    },
  );

  it("is still refused when an operation is not valid", () => {
    const [entry] = structuredClone(STORED.proposals) as Proposal[];
    for (const operation of entry?.operations ?? [])
      operation.base_revision = "other";
    expect(parse_stored({ ...STORED, proposals: [entry] })).toEqual([]);
  });
});
