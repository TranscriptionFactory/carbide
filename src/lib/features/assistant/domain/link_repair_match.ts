const WIKI_LINK = /\[\[([^\]\n]+?)]]/g;

type LinkParts = { target: string; suffix: string };

function link_parts(inner: string): LinkParts {
  const [link = "", ...display] = inner.split("|");
  const [target = "", ...anchor] = link.trim().split("#");
  return {
    target: target.replace(/\.md$/, ""),
    suffix: [anchor.join("#"), display.join("|").trim()].join("|"),
  };
}

function note_name(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function is_repaired(
  before: string,
  after: string,
  from: string,
  to: string,
): boolean {
  if (before === after) return true;
  const old_link = link_parts(before);
  const new_link = link_parts(after);
  return (
    note_name(old_link.target) === note_name(from) &&
    new_link.target === to &&
    old_link.suffix === new_link.suffix
  );
}

// Whether the repair of the links to a renamed note explains each difference
// between two texts. Any other difference is an edit that someone made.
export function is_link_repair(
  before: string,
  after: string,
  rename: { from: string; to: string },
): boolean {
  if (before === after) return true;
  const from = rename.from.replace(/\.md$/, "");
  const to = rename.to.replace(/\.md$/, "");
  const old_parts = before.split(WIKI_LINK);
  const new_parts = after.split(WIKI_LINK);
  return (
    old_parts.length === new_parts.length &&
    old_parts.every((part, index) => {
      const next = new_parts[index] ?? "";
      return index % 2 === 0
        ? part === next
        : is_repaired(part, next, from, to);
    })
  );
}
