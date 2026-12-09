import { describe, expect, it } from "vitest";
import type { Root } from "mdast";
import type { Node as PmNode } from "prosemirror-model";
import { unified } from "unified";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { remark_task_doing } from "$lib/features/editor/adapters/remark_plugins/remark_task_doing";

function cycle(md: string): string {
  return serialize_markdown(parse_markdown(md));
}

function expect_cycles_to_give(md: string, saved: string): void {
  let current = md;
  for (let round = 1; round <= 3; round++) {
    current = cycle(current);
    expect(current, `cycle ${String(round)}`).toBe(saved);
  }
}

function first_list_item(md: string): PmNode {
  const item = parse_markdown(md).firstChild?.firstChild;
  if (!item) throw new Error(`no list item parsed from ${JSON.stringify(md)}`);
  return item;
}

function list_item_tree(text: string): Root {
  return {
    type: "root",
    children: [
      {
        type: "list",
        children: [
          {
            type: "listItem",
            children: [
              { type: "paragraph", children: [{ type: "text", value: text }] },
            ],
          },
        ],
      },
    ],
  };
}

describe("doing marker escapes", () => {
  it.each([
    ["- \\[-] literal\n", "[-] literal"],
    ["- \\[/] literal\n", "[/] literal"],
  ])("keeps %j a plain list item", (md, literal) => {
    expect_cycles_to_give(md, md);
    const item = first_list_item(md);
    expect(item.attrs).toMatchObject({ checked: null, task_status: null });
    expect(item.textContent).toBe(literal);
  });

  it("keeps a character reference to a bracket literal", () => {
    const md = "- &#91;-] literal\n";
    const item = first_list_item(md);
    expect(item.attrs).toMatchObject({ checked: null, task_status: null });
    expect(item.textContent).toBe("[-] literal");
    expect_cycles_to_give(md, "- \\[-] literal\n");
  });

  it.each([
    ["- [-] doing\n", "- [-] doing\n"],
    ["- [/] doing\n", "- [-] doing\n"],
  ])("parses the real marker in %j as doing and saves %j", (md, saved) => {
    const item = first_list_item(md);
    expect(item.attrs).toMatchObject({ checked: false, task_status: "doing" });
    expect(item.textContent).toBe("doing");
    expect_cycles_to_give(md, saved);
  });

  it("reads a marker in a text node without a source position", () => {
    const tree = list_item_tree("[-] doing");
    unified().use(remark_task_doing).runSync(tree);
    expect(tree.children[0]).toMatchObject({
      children: [
        {
          checked: false,
          data: { taskStatus: "doing" },
          children: [{ children: [{ value: "doing" }] }],
        },
      ],
    });
  });
});
