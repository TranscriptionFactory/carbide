import { describe, expect, it } from "vitest";
import {
  extract_local_links,
  type LocalLinksResult,
} from "$lib/features/links/domain/extract_local_links";

function targets(result: LocalLinksResult): string[] {
  return result.outlinks.map((link) => link.target);
}

describe("extract_local_links", () => {
  it("keeps the kind of each link", () => {
    const md = "[Plan](my%20plan) [[my plan]] [both](x.md) [[x.md]]";

    expect(extract_local_links(md).outlinks).toEqual([
      { target: "my%20plan", source: "markdown" },
      { target: "x.md", source: "markdown" },
      { target: "my plan", source: "wiki" },
      { target: "x.md", source: "wiki" },
    ]);
  });

  it("extracts standard markdown links as outlink paths", () => {
    const md = "See [other note](./notes/other.md) for details.";
    const result = extract_local_links(md);

    expect(targets(result)).toContain("./notes/other.md");
    expect(result.external_links).toEqual([]);
  });

  it("strips fragment from local link paths", () => {
    const md = "[section](./notes/other.md#heading)";
    const result = extract_local_links(md);

    expect(targets(result)).toContain("./notes/other.md");
  });

  it("extracts external URLs as external links", () => {
    const md =
      "Visit [Example](https://example.com) and [Google](http://google.com).";
    const result = extract_local_links(md);

    expect(result.external_links).toEqual([
      { url: "https://example.com", text: "Example" },
      { url: "http://google.com", text: "Google" },
    ]);
    expect(targets(result)).toEqual([]);
  });

  it("extracts wikilinks as outlink paths", () => {
    const md = "Link to [[other note]] and [[folder/nested]].";
    const result = extract_local_links(md);

    expect(targets(result)).toContain("other note");
    expect(targets(result)).toContain("folder/nested");
  });

  it("extracts wikilinks with display text", () => {
    const md = "Link to [[target|display text]].";
    const result = extract_local_links(md);

    expect(targets(result)).toContain("target");
  });

  it("deduplicates outlink paths", () => {
    const md = "[[note]] and [[note]] again.";
    const result = extract_local_links(md);

    expect(targets(result).filter((p) => p === "note")).toHaveLength(1);
  });

  it("deduplicates external links by URL", () => {
    const md = "[A](https://example.com) and [B](https://example.com).";
    const result = extract_local_links(md);

    expect(result.external_links).toHaveLength(1);
  });

  it("returns empty for plain text without links", () => {
    const md = "Just some plain text with no links.";
    const result = extract_local_links(md);

    expect(targets(result)).toEqual([]);
    expect(result.external_links).toEqual([]);
  });

  it("handles mixed local and external links", () => {
    const md =
      "See [docs](./docs.md), [[wiki page]], and [site](https://example.com).";
    const result = extract_local_links(md);

    expect(targets(result)).toContain("./docs.md");
    expect(targets(result)).toContain("wiki page");
    expect(result.external_links).toEqual([
      { url: "https://example.com", text: "site" },
    ]);
  });

  it("separates attachment paths from outlink paths (markdown links)", () => {
    const md =
      "See [report](doc.pdf) and [photo](images/photo.png) and [note](related.md).";
    const result = extract_local_links(md);

    expect(result.attachment_paths).toContain("doc.pdf");
    expect(result.attachment_paths).toContain("images/photo.png");
    expect(targets(result)).toContain("related.md");
    expect(targets(result)).not.toContain("doc.pdf");
    expect(targets(result)).not.toContain("images/photo.png");
  });

  it("separates attachment paths from outlink paths (wikilinks)", () => {
    const md = "Embed [[image.png]] and link [[other note]].";
    const result = extract_local_links(md);

    expect(result.attachment_paths).toContain("image.png");
    expect(targets(result)).toContain("other note");
    expect(targets(result)).not.toContain("image.png");
  });

  it("deduplicates attachment paths", () => {
    const md = "[[photo.jpg]] and [[photo.jpg]] again.";
    const result = extract_local_links(md);

    expect(
      result.attachment_paths.filter((p) => p === "photo.jpg"),
    ).toHaveLength(1);
  });

  it("returns empty attachment_paths for plain text", () => {
    const md = "Just some plain text.";
    const result = extract_local_links(md);

    expect(result.attachment_paths).toEqual([]);
  });

  it("classifies .html/.htm targets as attachments, not outlinks", () => {
    const md = "[chart](page.html) and [legacy](old.htm) and [[dash.html]].";
    const result = extract_local_links(md);

    expect(result.attachment_paths).toContain("page.html");
    expect(result.attachment_paths).toContain("old.htm");
    expect(result.attachment_paths).toContain("dash.html");
    expect(targets(result)).not.toContain("page.html");
    expect(targets(result)).not.toContain("old.htm");
    expect(targets(result)).not.toContain("dash.html");
  });
});
