import {
  DOMParser,
  type Node as ProseNode,
  type ParseOptions,
  type Slice,
  type Schema,
} from "prosemirror-model";

// A system clipboard can put line ends around the copied blocks.
function remove_wrapper_whitespace(dom: Node): void {
  for (const child of Array.from(dom.childNodes)) {
    if (child.nodeType === 3 && !child.textContent?.trim()) child.remove();
  }
}

// ProseMirror reads each browser edit back from the DOM through `parse`, which
// turns "\n" into a space unless whitespace is kept in full. A soft line break
// is a "\n" in a text node. In pasted HTML, line ends are only source formatting,
// except in a copy from an editor: ProseMirror then asks `parseSlice` to
// preserve whitespace, and each "\n" in a block is a soft line break.
class EditorDomParser extends DOMParser {
  override parse(dom: Node, options: ParseOptions = {}): ProseNode {
    return super.parse(dom, { ...options, preserveWhitespace: "full" });
  }

  override parseSlice(dom: Node, options: ParseOptions = {}): Slice {
    if (options.preserveWhitespace !== true) {
      return super.parseSlice(dom, options);
    }
    remove_wrapper_whitespace(dom);
    return super.parseSlice(dom, { ...options, preserveWhitespace: "full" });
  }
}

export function create_editor_dom_parser(schema: Schema): DOMParser {
  return new EditorDomParser(schema, DOMParser.fromSchema(schema).rules);
}
