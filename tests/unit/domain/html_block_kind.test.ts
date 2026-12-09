import { describe, it, expect } from "vitest";
import {
  html_block_kind,
  type HtmlBlockKind,
} from "$lib/features/editor/domain/html_block_kind";

const CASES: Array<{ name: string; html: string; kind: HtmlBlockKind }> = [
  { name: "script block", html: "<script>x</script>", kind: "own_end" },
  {
    name: "script tag with attributes",
    html: '<script src="a.js">',
    kind: "own_end",
  },
  { name: "pre block", html: "<pre>x</pre>", kind: "own_end" },
  { name: "style block", html: "<style>x</style>", kind: "own_end" },
  { name: "textarea block", html: "<textarea>x</textarea>", kind: "own_end" },
  {
    name: "raw tag name at the end of the line",
    html: "<pre\nx",
    kind: "own_end",
  },
  {
    name: "raw tag name at the end of the value",
    html: "<pre",
    kind: "own_end",
  },
  { name: "upper-case raw tag name", html: "<PRE>x</PRE>", kind: "own_end" },
  { name: "html comment", html: "<!-- c -->", kind: "own_end" },
  { name: "processing instruction", html: "<?php x ?>", kind: "own_end" },
  { name: "declaration", html: "<!DOCTYPE html>", kind: "own_end" },
  { name: "CDATA section", html: "<![CDATA[x]]>", kind: "own_end" },
  { name: "open block tag", html: "<div>x</div>", kind: "block_tag" },
  { name: "close block tag", html: "</div>", kind: "block_tag" },
  {
    name: "block tag with attributes",
    html: '<iframe src="https://x.com/e"></iframe>',
    kind: "block_tag",
  },
  { name: "self-closing block tag", html: "<hr/>", kind: "block_tag" },
  {
    name: "block tag at the end of the line",
    html: "<details>\n<summary>S</summary>",
    kind: "block_tag",
  },
  {
    name: "block tag name with a digit",
    html: "<h1>x</h1>",
    kind: "block_tag",
  },
  {
    name: "upper-case block tag name",
    html: "<DIV>x</DIV>",
    kind: "block_tag",
  },
  { name: "custom element open tag", html: "<custom-el>", kind: "other" },
  { name: "custom element close tag", html: "</custom-el>", kind: "other" },
  { name: "self-closing custom element", html: "<custom-el />", kind: "other" },
  {
    name: "video line",
    html: '<video src="a.mp4"></video>',
    kind: "other",
  },
  { name: "close tag of a raw tag name", html: "</script>", kind: "other" },
  { name: "raw tag name with a longer name", html: "<scripts>", kind: "other" },
  { name: "block tag name with a longer name", html: "<divs>", kind: "other" },
  {
    name: "value that is not html (a link reference definition)",
    html: "[a]: https://x.y",
    kind: "other",
  },
];

describe("html_block_kind", () => {
  for (const { name, html, kind } of CASES) {
    it(`classifies a ${name} as ${kind}`, () => {
      expect(html_block_kind(html)).toBe(kind);
    });
  }
});
