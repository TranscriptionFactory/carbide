import { decode_href } from "$lib/shared/utils/decode_href";

// `extract_local_links` returns the target text of both link kinds in one list.
// A Markdown link names its file with the extension, a wiki link usually does not.
export function outlink_open_payload(target: string, base_note_path: string) {
  const is_markdown = /\.md$/i.test(target);
  return {
    raw_path: is_markdown ? decode_href(target) : target,
    base_note_path,
    source: is_markdown ? "markdown" : "wiki",
  };
}
