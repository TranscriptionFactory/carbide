import { describe, it, expect } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { fallback_parse_processor } from "$lib/features/editor/adapters/remark_plugins/remark_processor";

const EMOJI = /\p{Extended_Pictographic}/u;

function roundtrip(markdown: string): string {
  return serialize_markdown(parse_markdown(markdown));
}

function expect_stable_roundtrip(input: string, cycles = 3): void {
  let current = input;
  for (let i = 0; i < cycles; i++) {
    current = roundtrip(current);
    expect(current).toBe(input);
  }
}

function link_marks(markdown: string): { text: string; href: string }[] {
  const links: { text: string; href: string }[] = [];
  parse_markdown(markdown).descendants((node) => {
    const mark = node.marks.find((m) => m.type.name === "link");
    if (mark)
      links.push({ text: node.text ?? "", href: String(mark.attrs["href"]) });
    return true;
  });
  return links;
}

describe("emoji shortcodes stay literal text", () => {
  it("round-trips shortcodes in a paragraph", () => {
    expect_stable_roundtrip("Ship it :smile: :+1:\n");
  });

  it("round-trips shortcodes in a heading", () => {
    expect_stable_roundtrip("# Plan :rocket:\n");
  });

  it("round-trips a shortcode inside an angle-bracket autolink", () => {
    expect_stable_roundtrip("<https://x.com/:cat:/>\n");
  });

  it("round-trips shortcodes in table cells", () => {
    expect_stable_roundtrip(
      "| :smile: | :heart: |\n| --- | --- |\n| :+1: | :star: |\n",
    );
  });

  it("saves a bare URL with a shortcode as an angle-bracket autolink", () => {
    const saved = roundtrip("https://x.com/:cat:/\n");
    expect(saved).toBe("<https://x.com/:cat:/>\n");
    expect_stable_roundtrip(saved);
  });

  it("keeps the shortcode in both text and target of a bare URL link", () => {
    const links = link_marks("https://x.com/:cat:/\n");
    expect(links).toHaveLength(1);
    expect(links[0]?.text).toContain(":cat:");
    expect(links[0]?.href).toContain(":cat:");
  });

  it("does not turn an escaped shortcode into an emoji", () => {
    const doc = parse_markdown("\\:cat:\n");
    expect(doc.textContent).toContain(":cat:");
    expect(doc.textContent).not.toMatch(EMOJI);
    const saved = roundtrip("\\:cat:\n");
    expect(saved).not.toMatch(EMOJI);
    expect_stable_roundtrip(roundtrip(saved));
  });

  it("keeps shortcodes as text in the fallback processor", () => {
    const source = "Hello :smile:\n";
    const tree = fallback_parse_processor.runSync(
      fallback_parse_processor.parse(source),
    );
    expect(JSON.stringify(tree)).toContain(":smile:");
    expect(JSON.stringify(tree)).not.toMatch(EMOJI);
  });
});
