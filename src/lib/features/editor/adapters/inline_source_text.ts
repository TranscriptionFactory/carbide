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

// A code block holds text only, so each other inline node becomes its Markdown.
export function code_block_from_inline(
  code_type: NodeType,
  language: string,
  content: Fragment,
): PmNode {
  const text = inline_source_text(content);
  return code_type.create(
    { language },
    text ? code_type.schema.text(text) : null,
  );
}
