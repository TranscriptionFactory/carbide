import { describe, expect, it } from "vitest";
import { build_notice_draft_text } from "$lib/features/assistant/domain/ambient_notice_edit";
import { make_ambient_notice } from "../../../helpers/assistant_notice_fixtures";

const NOTE = "notes/a.md";

function missing_link_notice(target_path: string | null = "notes/b.md") {
  return make_ambient_notice({
    kind: "missing_link",
    note_path: NOTE,
    target_path,
    anchor: { kind: "text", match: "Results", occurrence: 0 },
    offer: { action_id: "assistant.accept_notice", label: "Add link" },
  });
}

describe("build_notice_draft_text — missing_link", () => {
  it("appends [[target]] on its own line at the end of the note", () => {
    const draft = build_notice_draft_text(
      missing_link_notice(),
      "# A\n\nSome prose.\n",
    );

    expect(draft).toBe("# A\n\nSome prose.\n\n[[notes/b]]\n");
  });

  it("separates the link from prose with one blank line however the note ended", () => {
    expect(build_notice_draft_text(missing_link_notice(), "Prose")).toBe(
      "Prose\n\n[[notes/b]]\n",
    );
    expect(build_notice_draft_text(missing_link_notice(), "Prose\n\n\n")).toBe(
      "Prose\n\n[[notes/b]]\n",
    );
  });

  it("writes only the link into an empty note", () => {
    expect(build_notice_draft_text(missing_link_notice(), "")).toBe(
      "[[notes/b]]\n",
    );
  });

  it("returns null when the note already links the target", () => {
    expect(
      build_notice_draft_text(missing_link_notice(), "See [[notes/b]].\n"),
    ).toBeNull();
    expect(
      build_notice_draft_text(
        missing_link_notice(),
        "See [[notes/b#Results|the results]].\n",
      ),
    ).toBeNull();
  });

  it("returns null for a missing_link notice without a target", () => {
    expect(
      build_notice_draft_text(missing_link_notice(null), "Prose\n"),
    ).toBeNull();
  });
});

function stale_link_notice(target_path = "gone.md") {
  return make_ambient_notice({
    kind: "stale_link",
    note_path: NOTE,
    target_path,
    anchor: {
      kind: "text",
      match: target_path.replace(/\.md$/, ""),
      occurrence: 0,
    },
  });
}

describe("build_notice_draft_text — stale_link", () => {
  it.each([
    [
      "leaves a live link whose alias equals the missing target",
      "a [[real|gone]] b [[gone]]\n",
      "a [[real|gone]] b gone\n",
    ],
    [
      "keeps the alias as the text",
      "a [[gone|the old note]] b\n",
      "a the old note b\n",
    ],
    ["removes a link to a heading", "a [[gone#Part]] b\n", "a gone > Part b\n"],
    [
      "removes a link that names the file extension",
      "a [[gone.md]] b\n",
      "a gone b\n",
    ],
    ["ignores spaces around the target", "a [[ gone | old ]] b\n", "a old b\n"],
    ["removes the mark of an embed", "a ![[gone]] b\n", "a gone b\n"],
    [
      "leaves inline code",
      "`[[gone]]` and [[gone]]\n",
      "`[[gone]]` and gone\n",
    ],
    [
      "leaves a code fence",
      "```\n[[gone]]\n```\n\n[[gone]]\n",
      "```\n[[gone]]\n```\n\ngone\n",
    ],
    [
      "leaves frontmatter, which the link index does not read",
      '---\nup: "[[gone]]"\n---\n[[gone]]\n',
      '---\nup: "[[gone]]"\n---\ngone\n',
    ],
    [
      "leaves a link to a note of the same name in another folder",
      "[[dir/gone]] and [[gone]]\n",
      "[[dir/gone]] and gone\n",
    ],
    [
      "keeps CRLF line ends",
      "a\r\n`x` [[gone]]\r\nb\r\n",
      "a\r\n`x` gone\r\nb\r\n",
    ],
  ])("%s", (_case, markdown, expected) => {
    expect(build_notice_draft_text(stale_link_notice(), markdown)).toBe(
      expected,
    );
  });

  it.each([
    ["only a live link shows the missing name", "[[real|gone]]\n"],
    ["the link is only in code", "`[[gone]]`\n"],
    ["the link is a Markdown link", "[x](gone.md)\n"],
  ])("returns null when %s", (_case, markdown) => {
    expect(build_notice_draft_text(stale_link_notice(), markdown)).toBeNull();
  });
});
