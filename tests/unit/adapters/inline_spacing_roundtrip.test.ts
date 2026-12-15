import { describe, it, expect } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";

const INLINE_NODES = [
  "`x`",
  "**x**",
  "*x*",
  "~~x~~",
  "==x==",
  "[x](u)",
  "[[x]]",
  "![x](u.png)",
  "$x$",
  "<kbd>x</kbd>",
  "[^1]",
  "#x",
];

const TEXT_AROUND: Array<(inline: string) => string> = [
  (inline) => `Run ${inline} from here`,
  (inline) => `Run ${inline}`,
  (inline) => `${inline} from here`,
  (inline) => `Run ${inline} ${inline}`,
];

const CONTAINERS: Array<[string, (text: string) => string]> = [
  ["paragraph", (text) => `${text}\n`],
  ["paragraph second line", (text) => `first\n${text}\n`],
  ["heading", (text) => `## ${text}\n`],
  ["blockquote", (text) => `> ${text}\n`],
  ["blockquote second line", (text) => `> first\n> ${text}\n`],
  ["list item", (text) => `- ${text}\n`],
  ["list item second line", (text) => `- first\n  ${text}\n`],
  ["task item", (text) => `- [ ] ${text}\n`],
  ["ordered item", (text) => `1. ${text}\n`],
  ["table cell", (text) => `| h |\n| --- |\n| ${text} |\n`],
  ["footnote definition", (text) => `a[^1]\n\n[^1]: ${text}\n`],
  ["callout title", (text) => `> [!tip] ${text}\n> body\n`],
  ["callout body", (text) => `> [!tip] Title\n> ${text}\n`],
  ["foldable callout body", (text) => `> [!tip]- Title\n> ${text}\n`],
  ["callout body under a bare directive", (text) => `> [!note]\n> ${text}\n`],
  [
    "callout body second line",
    (text) => `> [!tip] Title\n> first\n> ${text}\n`,
  ],
  [
    "callout body second paragraph",
    (text) => `> [!tip] Title\n> first\n>\n> ${text}\n`,
  ],
  ["nested callout body", (text) => `> [!tip] A\n> > [!note] B\n> > ${text}\n`],
  [
    "details summary",
    (text) => `<details>\n<summary>${text}</summary>\n\nbody\n\n</details>\n`,
  ],
  [
    "details body",
    (text) => `<details>\n<summary>S</summary>\n\n${text}\n\n</details>\n`,
  ],
];

describe("text next to an inline node round-trips unchanged", () => {
  it.each(CONTAINERS)("in a %s", (_name, wrap) => {
    const changed = TEXT_AROUND.flatMap((around) =>
      INLINE_NODES.map((inline) => wrap(around(inline))),
    )
      .map((input) => ({
        input,
        output: serialize_markdown(parse_markdown(input)),
      }))
      .filter(({ input, output }) => output !== input);
    expect(changed).toEqual([]);
  });
});
