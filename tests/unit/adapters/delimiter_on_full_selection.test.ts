/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { AllSelection } from "prosemirror-state";
import { undo } from "prosemirror-history";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function select_all(markdown: string) {
  session = await start_typed_session(markdown);
  session.press("a", { ctrlKey: true });
  if (!markdown.startsWith("---")) {
    expect(session.view.state.selection).toBeInstanceOf(AllSelection);
  }
  return session;
}

async function type_on_full_note(markdown: string, char: string) {
  const typed = await select_all(markdown);
  typed.type(char);
  typed.view.state.doc.check();
  return typed.markdown();
}

const TWO_PARAGRAPHS = "one two\n\nthree\n";
const FRONTMATTER = "---\ntitle: Kept\n---\n\n";

describe("a delimiter typed after Select All", () => {
  it("turns the paragraphs into one code block for a backtick", async () => {
    expect(await type_on_full_note(TWO_PARAGRAPHS, "`")).toBe(
      "```\none two\nthree\n```\n",
    );
  });

  it.each(["*", '"', "'", "[", "(", "{"])(
    "keeps the paragraphs for %s",
    async (char) => {
      expect(await type_on_full_note(TWO_PARAGRAPHS, char)).toBe(
        TWO_PARAGRAPHS,
      );
    },
  );

  it.each([
    ["~", "~~one two~~\n\n~~three~~\n"],
    ["=", "==one two==\n\n==three==\n"],
  ])("formats each paragraph for %s", async (char, expected) => {
    expect(await type_on_full_note(TWO_PARAGRAPHS, char)).toBe(expected);
  });

  it.each([
    ["`", "`one two`"],
    ["*", "*one two*"],
    ['"', '"one two"'],
    ["(", "(one two)"],
    ["[", "[one two]"],
  ])("wraps the only paragraph for %s", async (char, expected) => {
    const typed = await select_all("one two\n");
    typed.type(char);
    expect(typed.view.state.doc.textContent).toBe(expected);
  });

  it("keeps the frontmatter out of the code block", async () => {
    expect(
      await type_on_full_note(`${FRONTMATTER}${TWO_PARAGRAPHS}`, "`"),
    ).toBe(`${FRONTMATTER}\`\`\`\none two\nthree\n\`\`\`\n`);
  });

  it("wraps the only paragraph of a note with frontmatter", async () => {
    const typed = await select_all(`${FRONTMATTER}one two\n`);
    typed.type("(");
    expect(typed.markdown()).toBe(`${FRONTMATTER}(one two)\n`);
  });

  it("changes nothing when the note is one code block", async () => {
    const markdown = "```\nlet a = 1\n```\n";
    expect(await type_on_full_note(markdown, "`")).toBe(markdown);
  });

  it("opens a pair in an empty note", async () => {
    expect(await type_on_full_note("", "(")).toBe("()\n");
  });

  it("keeps an image and a rule between the paragraphs of the note", async () => {
    const markdown = "one\n\n---\n\n![a](a.png)\n";
    expect(await type_on_full_note(markdown, "*")).toBe(markdown);
  });

  it("gives the note back after one undo", async () => {
    const typed = await select_all(TWO_PARAGRAPHS);
    typed.type("`");
    undo(typed.view.state, typed.view.dispatch);
    expect(typed.markdown()).toBe(TWO_PARAGRAPHS);
  });

  it("still replaces the note for a letter", async () => {
    expect(await type_on_full_note(TWO_PARAGRAPHS, "x")).toBe("x\n");
  });
});
