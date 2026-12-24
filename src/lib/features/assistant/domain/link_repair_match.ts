import type { PathMove } from "$lib/shared/utils/path";

const TITLE = String.raw`(?:[ \t]+(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\((?:[^()\\\n]|\\.)*\)))?[ \t]*`;
const WIKI_TARGET = String.raw`(?<wiki>\[\[[^\S\n]*)([^\]|#\n]*?)(?=[^\S\n]*(?:(?:\\?\||#)[^\]\n]*)?]])`;
const ANGLE_URL = String.raw`([^<>#?\n]*)(?=(?:[#?][^<>\n]*)?>`;
const INLINE_TARGET =
  String.raw`(?<angle>\]\([ \t]*<)${ANGLE_URL}${TITLE}\))` +
  String.raw`|(?<plain>\]\([ \t]*)([^>)#?\n]*?)(?=(?:[#?][^>)\n]*?)?${TITLE}\))`;
const DEFINITION = String.raw`^[ \t>]*\[(?:[^\]\\\n^]|\\.)(?:[^\]\\\n]|\\.)*\]:[ \t]*`;
const DEFINITION_TARGET =
  String.raw`(?<angle_definition>${DEFINITION}<)${ANGLE_URL}${TITLE}\r?$)` +
  String.raw`|(?<definition>${DEFINITION})([^\s<>#?]*)(?=(?:[#?][^\s<>]*)?${TITLE}\r?$)`;

// The same forms as link_rewrite.rs: each match is the text before a target and
// the target.
const LINK_TARGET = new RegExp(
  `${WIKI_TARGET}|${INLINE_TARGET}|${DEFINITION_TARGET}`,
  "gm",
);

type LinkKind = "wiki" | "markdown";
type TextPart = { text: string; link: LinkKind | null };

function split_link_targets(markdown: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of markdown.matchAll(LINK_TARGET)) {
    const [prefix = "", target = ""] = match
      .slice(1)
      .filter((group) => group !== undefined);
    const start = match.index + prefix.length;
    parts.push(
      { text: markdown.slice(end, start), link: null },
      {
        text: target,
        link: match.groups?.wiki === undefined ? "markdown" : "wiki",
      },
    );
    end = start + target.length;
  }
  parts.push({ text: markdown.slice(end), link: null });
  return parts;
}

function decode_url(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function without_extension(path: string): string {
  return path.replace(/\.md$/, "");
}

function folder_of(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

function resolve_from(folder: string, target: string): string {
  const parts: string[] = [];
  for (const part of `${folder}${target}`.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// A relative target ends with the path of its note from some folder, so the
// folder of the note that holds the link is not necessary.
function can_lead_to(target: string, path: string): boolean {
  const rest = target.replace(/^\/|^(?:\.{1,2}\/)+/, "").toLowerCase();
  return `/${path.toLowerCase()}`.endsWith(`/${rest}`);
}

function is_repaired(
  before: TextPart,
  after: TextPart,
  rename: PathMove,
): boolean {
  if (before.text === after.text) return true;
  if (!before.link || before.link !== after.link) return false;
  const read = before.link === "markdown" ? decode_url : (url: string) => url;
  const old_target = without_extension(read(before.text));
  const new_target = without_extension(read(after.text));
  if (!old_target || !new_target) return false;
  if (
    can_lead_to(old_target, without_extension(rename.from)) &&
    can_lead_to(new_target, without_extension(rename.to))
  ) {
    return true;
  }
  return (
    resolve_from(folder_of(rename.from), old_target) ===
    resolve_from(folder_of(rename.to), new_target)
  );
}

// Whether the repair of the links to a renamed note, and of the relative links
// in that note, explains each difference between two texts. Any other
// difference is an edit that someone made.
export function is_link_repair(
  before: string,
  after: string,
  rename: PathMove,
): boolean {
  if (before === after) return true;
  const old_parts = split_link_targets(before);
  const new_parts = split_link_targets(after);
  return (
    old_parts.length === new_parts.length &&
    old_parts.every((part, index) => {
      const next = new_parts[index];
      return next !== undefined && is_repaired(part, next, rename);
    })
  );
}
