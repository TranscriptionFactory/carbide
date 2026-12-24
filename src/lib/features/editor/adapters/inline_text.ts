import type { Mark, Node as ProseNode } from "prosemirror-model";

export function has_code_mark(marks: readonly Mark[]): boolean {
  return marks.some(
    ({ type }) => type.name === "code_inline" || type.name === "code",
  );
}

export const INLINE_NODE_PLACEHOLDER = "\ufffc";

// One character for each document position, so that a string index is also an
// offset in the block.
export function inline_text(
  block: ProseNode,
  to: number = block.content.size,
): string {
  let text = "";
  block.forEach((child) => {
    const own_text = child.text ?? child.type.spec.leafText?.(child) ?? "";
    text +=
      own_text.length === child.nodeSize
        ? own_text
        : INLINE_NODE_PLACEHOLDER.repeat(child.nodeSize);
  });
  return text.slice(0, to);
}
