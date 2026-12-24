import { describe, expect, it } from "vitest";
import {
  format_mention_token,
  parse_mentions,
  strip_mention,
} from "$lib/features/assistant";

describe("parse_mentions", () => {
  it("returns no mentions and the original question when none are present", () => {
    const result = parse_mentions("what changed last week?");
    expect(result.mentions).toEqual([]);
    expect(result.cleaned_question).toBe("what changed last week?");
  });

  it("extracts a mention and strips the @ marker from the question", () => {
    const result = parse_mentions("summarize @ProjectX please");
    expect(result.mentions).toEqual(["ProjectX"]);
    expect(result.cleaned_question).toBe("summarize ProjectX please");
  });

  it("collects multiple distinct mentions", () => {
    const result = parse_mentions("compare @alpha and @beta");
    expect(result.mentions).toEqual(["alpha", "beta"]);
    expect(result.cleaned_question).toBe("compare alpha and beta");
  });

  it("dedupes a mention repeated in the question", () => {
    const result = parse_mentions("@notes/a vs @notes/a again");
    expect(result.mentions).toEqual(["notes/a"]);
  });

  it("captures path-like mentions with slashes and extensions", () => {
    const result = parse_mentions("read @notes/spec.md closely");
    expect(result.mentions).toEqual(["notes/spec.md"]);
  });

  it("extracts a delimited mention containing spaces", () => {
    const result = parse_mentions("summarize @[My Meeting Notes] please");
    expect(result.mentions).toEqual(["My Meeting Notes"]);
    expect(result.cleaned_question).toBe("summarize My Meeting Notes please");
  });

  it("mixes bare and delimited mentions in one question", () => {
    const result = parse_mentions("compare @alpha with @[Beta Draft]");
    expect(result.mentions).toEqual(["alpha", "Beta Draft"]);
    expect(result.cleaned_question).toBe("compare alpha with Beta Draft");
  });

  it("dedupes the same target across bare and delimited forms", () => {
    const result = parse_mentions("@spec vs @[spec]");
    expect(result.mentions).toEqual(["spec"]);
  });

  it("trims whitespace inside a delimited mention", () => {
    const result = parse_mentions("read @[ spaced title ] now");
    expect(result.mentions).toEqual(["spaced title"]);
  });

  it("does not read an email address as a mention", () => {
    const question = "What did foo@bar.com and first.last@mail.example ask?";

    expect(parse_mentions(question)).toEqual({
      mentions: [],
      cleaned_question: question,
    });
  });

  it.each([
    ["in brackets", "the plan (@note)", ["note"]],
    ["after a line end", "Compare these:\n@note", ["note"]],
    ["after CJK text with no space", "总结@note", ["note"]],
    ["at the start", "@note says what?", ["note"]],
    ["in quotes, which only [ ] can replace", '@"two words"', []],
    ["with spaces, after a word", "see@[two words]", ["two words"]],
  ])("reads a mention %s", (_name, question, mentions) => {
    expect(parse_mentions(question).mentions).toEqual(mentions);
  });

  it.each([
    ["an accented name", "Compare @Café and @Über", ["Café", "Über"]],
    ["an accent in its own code point", "read @Cafe\u0301 now", ["Cafe\u0301"]],
    ["a Cyrillic name", "что в @план?", ["план"]],
    ["a CJK name", "总结 @会议纪要 的内容", ["会议纪要"]],
    ["a name before CJK text", "@note的内容是什么", ["note"]],
    [
      "a name before a period",
      "Read @spec. Then @notes/a.md.",
      ["spec", "notes/a.md"],
    ],
    ["a name with ] in it", "read @[notes/a\\]b.md]", ["notes/a]b.md"]],
    ["a name that ends with a backslash", "read @[a\\] now", ["a\\"]],
  ])("reads %s whole", (_name, question, mentions) => {
    expect(parse_mentions(question).mentions).toEqual(mentions);
  });

  it("does not read an email address with an accent as a mention", () => {
    const question = "Did josé@example.com or иван@почта.рф reply?";

    expect(parse_mentions(question)).toEqual({
      mentions: [],
      cleaned_question: question,
    });
  });

  it("does not treat an unclosed bracket as a mention", () => {
    const result = parse_mentions("read @[unclosed now");
    expect(result.mentions).toEqual([]);
    expect(result.cleaned_question).toBe("read @[unclosed now");
  });
});

describe("format_mention_token", () => {
  it("uses the bare form when the target fits the bare charset", () => {
    expect(format_mention_token("notes/spec.md")).toBe("@notes/spec.md");
  });

  it("uses the delimited form when the target has spaces", () => {
    expect(format_mention_token("My Meeting Notes")).toBe(
      "@[My Meeting Notes]",
    );
  });

  it("uses the delimited form for any character outside the bare charset", () => {
    expect(format_mention_token("q&a")).toBe("@[q&a]");
  });
});

describe("a picked note", () => {
  const paths = [
    "notes/spec.md",
    "notes/a]b.md",
    "notes/[a] b.md",
    "notes/a\\b].md",
    "notes/ends with\\",
    "Ends with a dot.",
    "ends.",
    "@linked/papers/a.pdf",
    "ビール/メモ.md",
    "会议/note.md",
    "note的内容.md",
    "Café/Über.md",
    "Cafe\u0301.md",
  ];

  it.each(paths)("comes back from its token: %s", (path) => {
    const question = `read ${format_mention_token(path)} now`;

    expect(parse_mentions(question)).toEqual({
      mentions: [path],
      cleaned_question: `read ${path} now`,
    });
    expect(strip_mention(question, path)).toBe("read now");
  });
});

describe("strip_mention", () => {
  it("removes a bare mention token and tidies spacing", () => {
    expect(strip_mention("summarize @spec please", "spec")).toBe(
      "summarize please",
    );
  });

  it("removes a delimited mention token", () => {
    expect(strip_mention("summarize @[My Note] please", "My Note")).toBe(
      "summarize please",
    );
  });

  it("leaves other mentions untouched", () => {
    expect(strip_mention("compare @alpha and @beta", "alpha")).toBe(
      "compare and @beta",
    );
  });

  it("does not remove a longer mention sharing a prefix", () => {
    expect(strip_mention("read @alpha and @alphabet", "alpha")).toBe(
      "read and @alphabet",
    );
  });

  it.each([
    ["the start", "@spec please", "please"],
    ["the end", "read @spec", "read"],
    ["a place used twice", "@spec and @spec @spec again", "and again"],
    [
      "indented text",
      "fix @spec:\n    if x:\n        y  = 1\n",
      "fix:\n    if x:\n        y  = 1\n",
    ],
    ["an indented line", "a\n    @spec b", "a\n    b"],
  ])("changes no other space (%s)", (_place, text, expected) => {
    expect(strip_mention(text, "spec")).toBe(expected);
  });
});
