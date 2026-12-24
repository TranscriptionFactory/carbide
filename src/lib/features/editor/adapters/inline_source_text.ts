import type { Fragment, Node as PmNode, NodeType } from "prosemirror-model";
import { serialize_markdown } from "./markdown_pipeline";

function node_source(node: PmNode): string {
  if (node.isText) return node.text ?? "";
  const leaf_text = node.type.spec.leafText?.(node);
  if (leaf_text !== undefined) return leaf_text;
  const { doc, paragraph } = node.type.schema.nodes;
  if (!doc || !paragraph) return node.textContent;
  return serialize_markdown(
    doc.create(null, paragraph.create(null, node)),
  ).trimEnd();
}

function inline_source_text(content: Fragment): string {
  let text = "";
  content.forEach((node) => {
    text += node_source(node);
  });
  return text;
}

function block_source_text(block: PmNode): string {
  const { doc, table } = block.type.schema.nodes;
  if (doc && (block.isAtom || block.type === table)) {
    return serialize_markdown(doc.create(null, block)).trimEnd();
  }
  return block.isTextblock
    ? inline_source_text(block.content)
    : blocks_source_text(block.content);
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

// A code block holds text only, so each other inline node becomes its Markdown.
export function code_block_from_inline(
  code_type: NodeType,
  language: string,
  content: Fragment,
): PmNode {
  return code_block(code_type, language, inline_source_text(content));
}

export function code_block_from_blocks(
  code_type: NodeType,
  blocks: Fragment,
): PmNode {
  return code_block(code_type, "", blocks_source_text(blocks));
}
