import { describe, it, expect } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";

function roundtrip(markdown: string): string {
  return serialize_markdown(parse_markdown(markdown));
}

function expect_stable_roundtrip(input: string, cycles = 3): void {
  let current = input;
  for (let i = 0; i < cycles; i++) {
    current = roundtrip(current);
    expect(current).toBe(input);
  }
}

function first_list_item_child_types(markdown: string): string[] {
  const types: string[] = [];
  parse_markdown(markdown).descendants((node) => {
    if (types.length > 0) return false;
    if (node.type.name === "list_item") {
      node.forEach((child) => types.push(child.type.name));
      return false;
    }
    return true;
  });
  return types;
}

const LEADING_BLOCKS = {
  "reference definition": '- [a]: https://x.y\n  "title"\n',
  "footnote definition": "- [^1]: first\n",
  "fenced code": "- ```js\n  const a = 1;\n  ```\n",
  heading: "- # h\n",
  blockquote: "- > q\n",
  "html block": "- <div>x</div>\n",
  table: "- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n",
  "thematic break": "* ---\n",
  "note embed": "- ![[note]]\n",
  "file embed": "- ![[pic.png]]\n",
  "drawing embed": "- ![[d.excalidraw]]\n",
};

const NORMALIZED_LEADING_BLOCKS = {
  "table delimiter row": {
    input: "- | a | b |\n  | - | - |\n  | 1 | 2 |\n",
    saved: LEADING_BLOCKS.table,
  },
  "thematic break marker": {
    input: "- ***\n",
    saved: LEADING_BLOCKS["thematic break"],
  },
};

describe("list item whose first child is not a paragraph", () => {
  for (const [kind, input] of Object.entries(LEADING_BLOCKS)) {
    it(`round-trips a leading ${kind} byte-identically`, () => {
      expect_stable_roundtrip(input);
    });
  }

  for (const [kind, { input, saved }] of Object.entries(
    NORMALIZED_LEADING_BLOCKS,
  )) {
    it(`normalizes a leading ${kind} once, then stays stable`, () => {
      expect(roundtrip(input)).toBe(saved);
      expect_stable_roundtrip(saved);
    });
  }

  for (const [kind, input] of Object.entries(LEADING_BLOCKS)) {
    it(`parses a leading ${kind} into a schema-valid list item`, () => {
      expect(() => {
        parse_markdown(input).check();
      }).not.toThrow();
    });
  }

  it("keeps a leading reference definition as raw source", () => {
    expect(
      first_list_item_child_types(LEADING_BLOCKS["reference definition"]),
    ).toEqual(["paragraph", "raw_block"]);
  });

  it("keeps a leading footnote definition as a footnote definition", () => {
    expect(
      first_list_item_child_types(LEADING_BLOCKS["footnote definition"]),
    ).toEqual(["paragraph", "footnote_def"]);
  });

  it("keeps a leading fenced code block as a code block", () => {
    expect(first_list_item_child_types(LEADING_BLOCKS["fenced code"])).toEqual([
      "paragraph",
      "code_block",
    ]);
  });

  it("keeps a leading heading as a heading", () => {
    expect(first_list_item_child_types(LEADING_BLOCKS.heading)).toEqual([
      "paragraph",
      "heading",
    ]);
  });

  it("round-trips a leading code block followed by a paragraph", () => {
    expect_stable_roundtrip("- ```js\n  x\n  ```\n  after\n");
  });

  it("round-trips a leading heading in an ordered list", () => {
    expect_stable_roundtrip("1. # h\n2. b\n");
  });

  it("round-trips a task item whose body starts on the next line", () => {
    expect_stable_roundtrip("- [ ] task\n");
  });

  it("round-trips an empty list item", () => {
    expect_stable_roundtrip("- a\n-\n- b\n");
  });
});

function expect_stable_item_child_types(
  input: string,
  types: string[],
  cycles = 3,
): void {
  let current = input;
  for (let i = 0; i < cycles; i++) {
    expect(first_list_item_child_types(current)).toEqual(types);
    current = roundtrip(current);
    expect(current).toBe(input);
  }
}

const BLOCKS_AFTER_PARAGRAPH = {
  "note embed": {
    input: "- text\n\n  ![[note]]\n",
    types: ["paragraph", "note_embed"],
  },
  "file embed": {
    input: "- text\n\n  ![[pic.png]]\n",
    types: ["paragraph", "file_embed"],
  },
  "drawing embed": {
    input: "- text\n\n  ![[d.excalidraw]]\n",
    types: ["paragraph", "excalidraw_embed"],
  },
  "link reference definition": {
    input: "- text\n\n  [a]: https://x.y\n",
    types: ["paragraph", "raw_block"],
  },
  "thematic break": {
    input: "- text\n\n  ---\n",
    types: ["paragraph", "hr"],
  },
  "details block": {
    input:
      "- text\n\n  <details>\n  <summary>S</summary>\n\n  body\n\n  </details>\n",
    types: ["paragraph", "raw_block", "paragraph", "raw_block"],
  },
};

const TIGHT_BLOCKS_AFTER_PARAGRAPH = {
  "comment block": {
    input: "- text\n\n  %% hidden %%\n",
    saved: "- text\n\n  %% hidden %%\n",
  },
  "footnote definition": {
    input: "- text\n\n  [^1]: note\n",
    saved: "- text\n  [^1]: note\n",
  },
  "math block": {
    input: "- text\n\n  $$\n  x\n  $$\n",
    saved: "- text\n  $$\n  x\n  $$\n",
  },
  "html div": {
    input: "- text\n\n  <div>x</div>\n",
    saved: "- text\n  <div>x</div>\n",
  },
  "html span line": {
    input: '- text\n\n  <span class="a">x</span>\n',
    saved: '- text\n\n  <span class="a">x</span>\n',
  },
  iframe: {
    input: '- text\n\n  <iframe src="https://x.com/e"></iframe>\n',
    saved: '- text\n  <iframe src="https://x.com/e"></iframe>\n',
  },
  table: {
    input: "- text\n\n  | a |\n  | --- |\n  | 1 |\n",
    saved: "- text\n  | a |\n  | --- |\n  | 1 |\n",
  },
  heading: {
    input: "- text\n\n  # h\n",
    saved: "- text\n  # h\n",
  },
  blockquote: {
    input: "- text\n\n  > q\n",
    saved: "- text\n  > q\n",
  },
  "fenced code": {
    input: "- text\n\n  ```\n  c\n  ```\n",
    saved: "- text\n  ```\n  c\n  ```\n",
  },
  callout: {
    input: "- text\n\n  > [!note] T\n  > body\n",
    saved: "- text\n  > [!note] T\n  > body\n",
  },
};

describe("list item with a block after its first paragraph", () => {
  for (const [kind, { input, types }] of Object.entries(
    BLOCKS_AFTER_PARAGRAPH,
  )) {
    it(`keeps a ${kind} after the paragraph across saves`, () => {
      expect_stable_item_child_types(input, types);
    });
  }

  for (const [kind, { input, saved }] of Object.entries(
    TIGHT_BLOCKS_AFTER_PARAGRAPH,
  )) {
    it(`saves a ${kind} after the paragraph in its settled form`, () => {
      expect(roundtrip(input)).toBe(saved);
      expect_stable_roundtrip(saved);
    });
  }

  it("keeps an html block directly under the paragraph tight", () => {
    expect_stable_roundtrip("- text\n  <div>x</div>\n");
  });

  it("adds no blank line before a nested list", () => {
    expect_stable_roundtrip("- text\n  - child\n");
  });

  it("keeps the blank line between two paragraphs", () => {
    expect_stable_roundtrip("- text\n\n  second\n");
  });

  it("keeps a paragraph after a leading html block apart from it", () => {
    expect_stable_item_child_types("- <div>x</div>\n\n  after\n", [
      "paragraph",
      "raw_block",
      "paragraph",
    ]);
  });
});

const TASK_ITEMS_LED_BY_EMBED = {
  todo: "- [ ] ![[x]]\n",
  done: "- [x] ![[x]]\n",
  doing: "- [-] ![[x]]\n",
};

describe("task list item whose first block is an embed", () => {
  for (const [status, input] of Object.entries(TASK_ITEMS_LED_BY_EMBED)) {
    it(`parses a ${status} item into a schema-valid list item`, () => {
      const doc = parse_markdown(input);
      expect(() => {
        doc.check();
      }).not.toThrow();
      expect(first_list_item_child_types(input)).toEqual([
        "paragraph",
        "note_embed",
      ]);
    });

    it(`round-trips a ${status} item with its marker and embed`, () => {
      expect_stable_roundtrip(input);
    });
  }
});

const BLOCKS_THAT_NEED_A_BLANK_LINE = {
  "paragraph after an embed": {
    input: "- ![[note]]\n\n  after\n",
    types: ["paragraph", "note_embed", "paragraph"],
  },
  "two images after a paragraph": {
    input: "- text\n\n  ![[a.png]]\n\n  ![[b.png]]\n",
    types: ["paragraph", "file_embed", "file_embed"],
  },
  "two images": {
    input: "- ![[a.png]]\n\n  ![[b.png]]\n",
    types: ["paragraph", "file_embed", "file_embed"],
  },
  "thematic break after an embed": {
    input: "- ![[a]]\n\n  ---\n",
    types: ["paragraph", "note_embed", "hr"],
  },
  "link reference definition after an embed": {
    input: "- ![[a]]\n\n  [x]: /u\n",
    types: ["paragraph", "note_embed", "raw_block"],
  },
  "custom element block after a paragraph": {
    input: "- text\n\n  <custom-el>\n  x\n  </custom-el>\n",
    types: ["paragraph", "raw_block"],
  },
  "self-closing custom element after a paragraph": {
    input: "- text\n\n  <custom-el />\n",
    types: ["paragraph", "raw_block"],
  },
  "video after a paragraph": {
    input: '- text\n\n  <video src="a.mp4"></video>\n',
    types: ["paragraph", "video"],
  },
  "video after an embed": {
    input: '- ![[a]]\n\n  <video src="a.mp4"></video>\n',
    types: ["paragraph", "note_embed", "video"],
  },
};

const PAIRS_SAVED_AS_WRITTEN = {
  "paragraph after an html comment": {
    input: "- <!-- c -->\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a pre block": {
    input: "- <pre>x</pre>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a script block": {
    input: "- <script>x</script>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a style block": {
    input: "- <style>x</style>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a textarea block": {
    input: "- <textarea>x</textarea>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a processing instruction": {
    input: "- <?php x ?>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a declaration": {
    input: "- <!DOCTYPE html>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "paragraph after a CDATA section": {
    input: "- <![CDATA[x]]>\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "html block after an embed": {
    input: "- ![[a]]\n  <div>x</div>\n",
    types: ["paragraph", "note_embed", "raw_block"],
  },
  "heading after an embed": {
    input: "- ![[a]]\n  # h\n",
    types: ["paragraph", "note_embed", "heading"],
  },
  "fenced code after an embed": {
    input: "- ![[a]]\n  ```\n  c\n  ```\n",
    types: ["paragraph", "note_embed", "code_block"],
  },
  "nested list after an embed": {
    input: "- ![[a]]\n  - child\n",
    types: ["paragraph", "note_embed", "bullet_list"],
  },
  "inline custom element line after a paragraph": {
    input: "- text\n\n  <custom-el>x</custom-el>\n",
    types: ["paragraph", "paragraph"],
  },
  "paragraph after a link reference definition": {
    input: "- [a]: /u\n  after\n",
    types: ["paragraph", "raw_block", "paragraph"],
  },
  "two link reference definitions": {
    input: "- [a]: /u\n  [b]: /v\n",
    types: ["paragraph", "raw_block", "raw_block"],
  },
};

describe("list item blocks next to embeds and html", () => {
  for (const [kind, { input, types }] of Object.entries(
    BLOCKS_THAT_NEED_A_BLANK_LINE,
  )) {
    it(`keeps the ${kind} apart across saves`, () => {
      expect_stable_item_child_types(input, types);
    });
  }

  for (const [kind, { input, types }] of Object.entries(
    PAIRS_SAVED_AS_WRITTEN,
  )) {
    it(`keeps the ${kind} as written across saves`, () => {
      expect_stable_item_child_types(input, types);
    });
  }
});
