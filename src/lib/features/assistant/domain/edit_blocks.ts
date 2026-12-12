// "Edit the open tab" asks for search/replace blocks instead of the whole
// document, so a reply costs tokens in proportion to the change rather than to
// the note. Matching follows the MCP str_replace rule in shared_ops.rs: a
// search text must match exactly one place, because a guessed location is a
// silent corruption the review diff might not catch.

import { section } from "$lib/features/assistant/domain/chat_prompt_builder";

export type EditBlock = { search: string; replace: string };

export type ParsedEditReply =
  | { status: "edits"; blocks: EditBlock[] }
  | { status: "no_edits"; reply: string }
  | { status: "malformed" };

export type EditBlocksResult =
  | { status: "applied"; content: string }
  | { status: "failed"; message: string };

// One newline after each opening tag and before each closing tag belongs to
// the block layout, not to the text.
const EDIT_BLOCK =
  /<search>\n?([\s\S]*?)\n?<\/search>\s*<replace>\n?([\s\S]*?)\n?<\/replace>/g;
const SEARCH_OPEN = /<search>/g;

export function format_edit_block(search: string, replace: string): string {
  return section(
    "edit",
    `${section("search", search)}\n${section("replace", replace)}`,
  );
}

export function parse_edit_blocks(reply: string): ParsedEditReply {
  const opened = reply.match(SEARCH_OPEN)?.length ?? 0;
  if (opened === 0) return { status: "no_edits", reply: reply.trim() };

  const blocks = [...reply.matchAll(EDIT_BLOCK)].map(
    ([, search = "", replace = ""]) => ({ search, replace }),
  );
  // A block that never closes is either dropped or swallows its neighbour;
  // applying the rest would propose only part of what the model meant.
  if (blocks.length !== opened) return { status: "malformed" };
  return { status: "edits", blocks };
}

export function apply_edit_blocks(
  content: string,
  blocks: EditBlock[],
): EditBlocksResult {
  let current = content;
  for (const [index, block] of blocks.entries()) {
    const result = apply_edit_block(current, block);
    if (result.status === "failed") {
      return {
        status: "failed",
        message: `Edit ${String(index + 1)} of ${String(blocks.length)}: ${result.message}`,
      };
    }
    current = result.content;
  }
  return { status: "applied", content: current };
}

function apply_edit_block(
  content: string,
  { search, replace }: EditBlock,
): EditBlocksResult {
  if (search === "") {
    return content.trim() === ""
      ? { status: "applied", content: replace }
      : {
          status: "failed",
          message:
            "its search text is empty, which works only on an empty document.",
        };
  }
  const parts = content.split(search);
  if (parts.length === 1) {
    return { status: "failed", message: "its search text was not found." };
  }
  if (parts.length > 2) {
    return {
      status: "failed",
      message: `its search text matches ${String(parts.length - 1)} places, not exactly one.`,
    };
  }
  return { status: "applied", content: parts.join(replace) };
}
