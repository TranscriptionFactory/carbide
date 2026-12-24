function join(base: string, target: string): string | null {
  const parts = base.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) return null;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// The rules of `resolve_note_link` and `resolve_wiki_link` in `search/service.rs`.
export function resolve_note_link(source: string, target: string) {
  const leaf = target.split("/").at(-1) ?? "";
  return Promise.resolve(
    join(source, leaf.includes(".") ? target : `${target}.md`),
  );
}

export function resolve_wiki_link(source: string, target: string) {
  const file = target.endsWith(".md") ? target : `${target}.md`;
  return Promise.resolve(join(/^\.\.?\//.test(target) ? source : "", file));
}
