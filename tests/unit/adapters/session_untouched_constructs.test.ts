/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { parse_markdown } from "$lib/features/editor/adapters/markdown_pipeline";
import type { EditorSession } from "$lib/features/editor/ports";

const roots: HTMLElement[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) root.remove();
});

async function start_session(markdown: string): Promise<EditorSession> {
  const root = document.createElement("div");
  document.body.appendChild(root);
  roots.push(root);
  return create_prosemirror_editor_port().start_session({
    root,
    initial_markdown: markdown,
    note_path: "note.md",
    vault_id: null,
    syntax_reveal_enabled: true,
    events: {
      on_markdown_change: vi.fn(),
      on_dirty_state_change: vi.fn(),
      on_cursor_change: vi.fn(),
      on_selection_change: vi.fn(),
    },
  });
}

function type_in_last_paragraph(session: EditorSession, text: string) {
  const view = session.get_view?.();
  if (!view) throw new Error("note.md: the session has no editor view");
  let end = -1;
  view.state.doc.forEach((node, offset) => {
    if (node.type.name === "paragraph") end = offset + 1 + node.content.size;
  });
  if (end < 0) throw new Error("note.md: no top-level paragraph to type in");
  view.dispatch(view.state.tr.insertText(text, end));
}

function top_level_types(markdown: string): string[] {
  const types: string[] = [];
  parse_markdown(markdown).forEach((node) => types.push(node.type.name));
  return types;
}

function typed(file: string): string {
  return file.replace(/last\n$/, "lastX\n");
}

const ROWS: Array<{ name: string; file: string; saved: string }> = [
  {
    name: "a fenced block in a quote with a line ending in two spaces",
    file: "> ```\n> x = 1  \n> ```\n\nlast\n",
  },
  {
    name: "a fence opened on a list marker line holding a lone backslash line",
    file: "- ```\n  \\\n  ```\n\nlast\n",
  },
  {
    name: "a top-level fenced block after a list-marker fence",
    file: "- ```\n  a\n  ```\n\n```\nx  \n```\n\nlast\n",
  },
  {
    name: "an HTML block line with trailing spaces",
    file: "<div>\nhello  \n</div>\n\nlast\n",
  },
  {
    name: "a %% comment line with trailing spaces",
    file: "%%\nhidden  \n%%\n\nlast\n",
  },
  {
    name: "a link reference definition with trailing spaces",
    file: "[a]: https://x.y  \n\nsee [a]\n\nlast\n",
  },
  {
    name: "a U+200B inside a code block",
    file: "```\na\u200Bb\n```\n\nlast\n",
  },
  {
    name: "a U+200B inside frontmatter",
    file: "---\ntitle: a\u200Bb\n---\n\nlast\n",
  },
  {
    name: "a U+200B inside a paragraph",
    file: "a\u200Bb\n\nlast\n",
  },
].map((row) => ({ ...row, saved: typed(row.file) }));

const TRIMMED_ROWS: Array<{ name: string; file: string; saved: string }> = [
  {
    name: "table rows with trailing spaces",
    file: "| a | b |  \n| --- | --- |  \n| 1 | 2 |  \n\nlast\n",
    saved: "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nlastX\n",
  },
  {
    name: "a heading with trailing spaces",
    file: "# Title  \n\nlast\n",
    saved: "# Title\n\nlastX\n",
  },
  {
    name: "a thematic break with trailing spaces",
    file: "para\n\n---  \n\nlast\n",
    saved: "para\n\n---\n\nlastX\n",
  },
];

describe("editor session keeps constructs it did not edit", () => {
  it.each([...ROWS, ...TRIMMED_ROWS])("$name", async ({ file, saved }) => {
    const session = await start_session(file);
    expect(session.get_markdown()).toBe(file);

    type_in_last_paragraph(session, "X");
    const markdown = session.get_markdown();

    expect(markdown).toBe(saved);
    expect(top_level_types(markdown)).toEqual(top_level_types(file));
  });

  it("saves a trailing-space hard break as a backslash break once the note is edited", async () => {
    const session = await start_session("one  \ntwo\n\nlast\n");

    type_in_last_paragraph(session, "X");

    expect(session.get_markdown()).toBe("one\\\ntwo\n\nlastX\n");
  });
});
