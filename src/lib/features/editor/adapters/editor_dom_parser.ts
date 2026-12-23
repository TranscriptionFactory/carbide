import {
  DOMParser,
  type Node as ProseNode,
  type ParseOptions,
  type Schema,
} from "prosemirror-model";

// ProseMirror reads each browser edit back from the DOM through `parse`, which
// turns "\n" into a space unless whitespace is kept in full. A soft line break
// is a "\n" in a text node. Pasted HTML goes through `parseSlice`, where line
// ends are only source formatting, so that method keeps its default.
class EditorDomParser extends DOMParser {
  override parse(dom: Node, options: ParseOptions = {}): ProseNode {
    return super.parse(dom, { ...options, preserveWhitespace: "full" });
  }
}

export function create_editor_dom_parser(schema: Schema): DOMParser {
  return new EditorDomParser(schema, DOMParser.fromSchema(schema).rules);
}
