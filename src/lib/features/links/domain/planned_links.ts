import type { CachedLink } from "$lib/features/metadata";
import type { OrphanLink } from "$lib/shared/types/search";
import type { LocalOutlink, PlannedLink } from "$lib/features/links/types/link";

function indexed_path(target: string): string {
  return target.endsWith(".md") ? target : `${target}.md`;
}

// The index stores a decoded target, and a Markdown outlink holds an encoded one.
function to_outlink({ target_path, link_type }: CachedLink): LocalOutlink {
  return link_type === "markdown"
    ? { target: encodeURI(target_path), source: "markdown" }
    : { target: target_path, source: "wiki" };
}

// The planned rows of the index have no link kind. The links of the note have
// it. A planned row that matches no link holds a path from the vault root.
export function to_planned_links(
  orphan_links: OrphanLink[],
  note_links: CachedLink[],
): PlannedLink[] {
  return orphan_links.flatMap((orphan) => {
    const by_source = new Map<LocalOutlink["source"], LocalOutlink>();
    for (const link of note_links) {
      if (indexed_path(link.target_path) !== orphan.target_path) continue;
      const outlink = to_outlink(link);
      if (!by_source.has(outlink.source))
        by_source.set(outlink.source, outlink);
    }
    const outlinks: LocalOutlink[] =
      by_source.size > 0
        ? [...by_source.values()]
        : [{ target: orphan.target_path, source: "wiki" }];
    return outlinks.map((outlink) => ({ ...orphan, ...outlink }));
  });
}
