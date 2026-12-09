export type HtmlBlockKind = "own_end" | "block_tag" | "other";

// CommonMark html block start conditions: kinds 1-5 end at their own end
// marker, kind 6 starts with a block tag name and ends at a blank line.
const OWN_END_START_RE =
  /^<(?:(?:script|pre|style|textarea)(?=[\s>]|$)|!--|\?|![a-z]|!\[CDATA\[)/i;
const TAG_NAME_START_RE = /^<\/?([a-z][a-z0-9-]*)(?=[\s>]|\/>|$)/i;

const HTML_BLOCK_NAMES = new Set([
  "address",
  "article",
  "aside",
  "base",
  "basefont",
  "blockquote",
  "body",
  "caption",
  "center",
  "col",
  "colgroup",
  "dd",
  "details",
  "dialog",
  "dir",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "frame",
  "frameset",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hr",
  "html",
  "iframe",
  "legend",
  "li",
  "link",
  "main",
  "menu",
  "menuitem",
  "nav",
  "noframes",
  "ol",
  "optgroup",
  "option",
  "p",
  "param",
  "search",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
  "track",
  "ul",
]);

export function html_block_kind(html: string): HtmlBlockKind {
  if (OWN_END_START_RE.test(html)) return "own_end";
  const name = TAG_NAME_START_RE.exec(html)?.[1]?.toLowerCase();
  return name !== undefined && HTML_BLOCK_NAMES.has(name)
    ? "block_tag"
    : "other";
}
