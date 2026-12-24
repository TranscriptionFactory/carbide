import { is_session_link } from "$lib/features/assistant";
import { parse_to_mdast } from "$lib/features/editor";
import { visit } from "unist-util-visit";
import type { ExternalLink, LocalOutlink } from "../types/link";

export type LocalLinksResult = {
  outlinks: LocalOutlink[];
  attachment_paths: string[];
  external_links: ExternalLink[];
};

const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;

const ATTACHMENT_EXT_RE =
  /\.(png|jpg|jpeg|gif|svg|webp|bmp|ico|pdf|html|htm|mp3|mp4|wav|ogg|webm|flac|zip|tar|gz|rar|csv|xlsx|docx|pptx)$/i;

function is_external_url(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^mailto:/i.test(url);
}

function collect_text(children: unknown[]): string {
  let result = "";
  for (const child of children) {
    const node = child as {
      type: string;
      value?: string;
      children?: unknown[];
    };
    if (node.type === "text" && node.value) result += node.value;
    else if (node.children) result += collect_text(node.children);
  }
  return result;
}

function to_outlinks(
  targets: Set<string>,
  source: LocalOutlink["source"],
): LocalOutlink[] {
  return [...targets].map((target) => ({ target, source }));
}

export function extract_local_links(markdown: string): LocalLinksResult {
  const tree = parse_to_mdast(markdown);
  const markdown_targets = new Set<string>();
  const wiki_targets = new Set<string>();
  const attachment_set = new Set<string>();
  const external_links: ExternalLink[] = [];
  const seen_urls = new Set<string>();

  visit(tree, "link", (node: { url: string; children: unknown[] }) => {
    const url = node.url;
    if (!url || is_session_link(url)) return;

    if (is_external_url(url)) {
      if (!seen_urls.has(url)) {
        seen_urls.add(url);
        external_links.push({ url, text: collect_text(node.children) });
      }
    } else {
      const path = url.split("#")[0];
      if (path) {
        if (ATTACHMENT_EXT_RE.test(path)) {
          attachment_set.add(path);
        } else {
          markdown_targets.add(path);
        }
      }
    }
  });

  for (const match of markdown.matchAll(WIKI_LINK_RE)) {
    const target = match[1]?.trim();
    if (target && !is_session_link(target)) {
      const path = target.split("#")[0];
      if (path) {
        if (ATTACHMENT_EXT_RE.test(path)) {
          attachment_set.add(path);
        } else {
          wiki_targets.add(path);
        }
      }
    }
  }

  return {
    outlinks: [
      ...to_outlinks(markdown_targets, "markdown"),
      ...to_outlinks(wiki_targets, "wiki"),
    ],
    attachment_paths: [...attachment_set],
    external_links,
  };
}
