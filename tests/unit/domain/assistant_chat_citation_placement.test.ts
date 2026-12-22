/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import {
  render_rag_markdown,
  CITATION_INDEX_ATTR,
} from "$lib/features/assistant/domain/chat_markdown";
import type { AssistantCitation } from "$lib/features/assistant";

const SOURCES = new Map<number, AssistantCitation>([
  [1, { index: 1, note_path: "notes/a.md", title: "A" }],
  [2, { index: 2, note_path: "notes/b.md", title: "B" }],
]);
const NO_SOURCES = new Map<number, AssistantCitation>();

function render(content: string, citations = SOURCES): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = render_rag_markdown(content, citations);
  return root;
}

function chips(root: HTMLElement): string[] {
  return [...root.querySelectorAll(`button[${CITATION_INDEX_ATTR}]`)].map(
    (chip) => chip.textContent,
  );
}

function structure(root: HTMLElement): string[] {
  return [...root.querySelectorAll("*")].map(
    (el) => `${el.tagName} ${el.getAttributeNames().join(",")}`,
  );
}

const PAYLOAD =
  "<form action=https://evil.example><input name=q><img src=x onerror=alert(1)>";

describe("citation markers in hostile input", () => {
  it.each([
    ["a link title", `[x](https://e.com "[1] ${PAYLOAD}")`],
    ["a single-quoted link title", `[x](https://e.com '[1] " ${PAYLOAD}')`],
    ["an image alt text", `![[1] ${PAYLOAD}](a.png)`],
    ["an image title", `![x](a.png "[1] ${PAYLOAD}")`],
    ["a link target", `[x](https://e.com/[1]"onclick="alert)`],
    [
      "sentinel characters in a title",
      `[x](https://e.com "\uE0001\uE001 ${PAYLOAD}")`,
    ],
  ])("adds no element and no attribute from %s", (_name, content) => {
    const root = render(content);

    expect(structure(root)).toEqual(structure(render(content, NO_SOURCES)));
    expect(root.querySelector("form, input, button, [onerror]")).toBeNull();
  });

  it("keeps the hostile title as the literal title text", () => {
    const link = render(`[x](https://e.com "[1] ${PAYLOAD}")`).querySelector(
      "a",
    );

    expect(link?.getAttribute("title")).toBe(`[1] ${PAYLOAD}`);
  });

  it("adds only the chip when the marker is inside raw HTML", () => {
    const root = render(
      `<a title="[1]" onclick="x()"><img src=x onerror=alert(1)></a>`,
    );

    expect(chips(root)).toEqual(["[1]"]);
    expect([...root.querySelectorAll("*")].map((el) => el.tagName)).toEqual([
      "P",
      "BUTTON",
    ]);
  });

  it("does not turn a raw citation button into a chip", () => {
    const root = render(`<button ${CITATION_INDEX_ATTR}="2">open</button>`);

    expect(root.querySelector("button")).toBeNull();
  });

  it("keeps a hostile citation title inside the chip title", () => {
    const title = `"><img src=x onerror=alert(1)>`;
    const root = render(
      "See [1].",
      new Map([[1, { index: 1, note_path: "a.md", title }]]),
    );

    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("button")?.getAttribute("title")).toBe(title);
  });
});

describe("citation markers in literal positions", () => {
  it.each([
    ["inline code", "use `args[1]` here", "code", "args[1]"],
    ["a fence", "```js\nargs[1] = x[2]\n```", "pre code", "args[1] = x[2]\n"],
    ["indented code", "text\n\n    args[1]", "pre code", "args[1]\n"],
    ["an unclosed fence", "```js\nargs[1]", "pre code", "args[1]"],
    ["a bare URL", "https://e.com/a[1]/b", "a", "https://e.com/a[1]/b"],
    ["an autolink", "<https://e.com/a?q=[1]>", "a", "https://e.com/a?q=[1]"],
  ])("stays text in %s", (_name, content, selector, expected) => {
    const root = render(content);

    expect(root.querySelector(selector)?.textContent).toBe(expected);
    expect(chips(root)).toEqual([]);
  });

  it("stays in the link target", () => {
    const link = render("[x](https://e.com/a[1])").querySelector("a");

    expect(decodeURI(link?.getAttribute("href") ?? "")).toBe(
      "https://e.com/a[1]",
    );
  });

  it("renders [1](url) as a link", () => {
    const root = render("see [1](https://e.com)");

    expect(root.querySelector("a")?.getAttribute("href")).toBe("https://e.com");
    expect(root.textContent).toBe("see 1\n");
    expect(chips(root)).toEqual([]);
  });

  it("stays text when the brackets are escaped", () => {
    const root = render("literal \\[1\\]");

    expect(root.textContent).toBe("literal [1]\n");
    expect(chips(root)).toEqual([]);
  });
});

describe("citation markers in answer text", () => {
  it.each([
    ["adjacent markers", "fact [1][2].", ["[1]", "[2]"]],
    ["a repeated marker", "one [1] two [1]", ["[1]", "[1]"]],
    ["a list item", "- fact [1]\n- fact [2]", ["[1]", "[2]"]],
    ["a table cell", "| a |\n|---|\n| fact [1] |", ["[1]"]],
    ["a heading", "## Result [2]", ["[2]"]],
    ["link text", "[[1]](https://e.com)", ["[1]"]],
    ["parentheses that are not a link", "[1](see appendix B)", ["[1]"]],
    ["text next to code", "`x[1]` is set [2]", ["[2]"]],
  ])("becomes a chip in %s", (_name, content, expected) => {
    expect(chips(render(content))).toEqual(expected);
  });

  it.each([
    ["top level", "Fact [1].\n\n[1]: notes/a.md\n[2]: notes/b.md"],
    ["a list", "Fact [1].\n\n- [1]: notes/a.md\n- [2]: notes/b.md"],
    ["spaced label", "Fact [1].\n\n[ 1 ]: notes/a.md\n[2]: notes/b.md"],
  ])("keeps a source list visible at %s", (_name, content) => {
    const root = render(content);

    expect(root.textContent).toContain(": notes/a.md");
    expect(root.textContent).toContain(": notes/b.md");
    expect(root.querySelector("a")).toBeNull();
    expect(chips(root)[0]).toBe("[1]");
    expect(chips(root)).toContain("[2]");
  });

  it("resolves a reference link that is not a citation", () => {
    const link = render("[docs][ref]\n\n[ref]: https://e.com").querySelector(
      "a",
    );

    expect(link?.getAttribute("href")).toBe("https://e.com");
  });
});
