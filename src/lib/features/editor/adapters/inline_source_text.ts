import type { Fragment, Node as PmNode, NodeType } from "prosemirror-model";
import { serialize_markdown } from "./markdown_pipeline";
import { schema } from "./schema";

function literal_text(node: PmNode): string | null {
  if (node.isText) return node.text ?? "";
  return node.type.spec.leafText?.(node) ?? null;
}

function link_mark(node: PmNode | null) {
  return node?.marks.find((mark) => mark.type === schema.marks.link);
}

function is_code_or_autolink(node: PmNode): boolean {
  return (
    schema.marks.code_inline.isInSet(node.marks) !== undefined ||
    link_mark(node)?.attrs["href"] === node.text
  );
}

// The link plugins put one U+200B after a link; the serializer removes it only
// from a text node.
function without_caret_spacer(text: string, previous: PmNode | null): string {
  return link_mark(previous) ? text.replace(/^\u200B/, "") : text;
}

// The serializer writes a `raw_inline` value verbatim, so the text gets its
// marks as Markdown and no escapes.
function unescaped(content: Fragment): PmNode[] {
  const nodes: PmNode[] = [];
  let previous: PmNode | null = null;
  content.forEach((node) => {
    const text = literal_text(node);
    if (text === null || (node.isText && is_code_or_autolink(node))) {
      nodes.push(node);
    } else {
      const value = without_caret_spacer(text, previous);
      if (value) {
        nodes.push(schema.nodes.raw_inline.create({ value }, null, node.marks));
      }
    }
    previous = node;
  });
  return nodes;
}

function has_markdown(content: Fragment): boolean {
  let found = false;
  content.forEach((node) => {
    if (literal_text(node) === null || node.marks.length > 0) found = true;
  });
  return found;
}

function block_markdown(block: PmNode): string {
  return serialize_markdown(schema.nodes.doc.create(null, block)).replace(
    /\n$/,
    "",
  );
}

export function inline_source_text(content: Fragment): string {
  if (!has_markdown(content)) {
    let text = "";
    content.forEach((node) => {
      text += literal_text(node) ?? "";
    });
    return text;
  }
  return block_markdown(
    schema.nodes.paragraph.create(null, unescaped(content)),
  );
}

function block_source_text(block: PmNode): string {
  if (block.isAtom || block.type === schema.nodes.table) {
    return block_markdown(block);
  }
  if (block.isTextblock) return inline_source_text(block.content);
  return blocks_source_text(block.content);
}

function blocks_source_text(blocks: Fragment): string {
  const lines: string[] = [];
  blocks.forEach((block) => {
    lines.push(block_source_text(block));
  });
  return lines.join("\n");
}

function code_block(type: NodeType, language: string, text: string): PmNode {
  return type.create({ language }, text ? type.schema.text(text) : null);
}

// A code block holds text only, so each mark and each other inline node becomes
// its Markdown.
export function code_block_from_inline(
  code_type: NodeType,
  language: string,
  content: Fragment,
): PmNode {
  return code_block(code_type, language, inline_source_text(content));
}

export function code_block_from_block(block: PmNode): PmNode {
  return code_block(schema.nodes.code_block, "", block_source_text(block));
}

export function code_block_from_blocks(
  code_type: NodeType,
  blocks: Fragment,
): PmNode {
  return code_block(code_type, "", blocks_source_text(blocks));
}
