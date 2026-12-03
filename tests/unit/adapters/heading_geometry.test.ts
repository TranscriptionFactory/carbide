/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import {
  measure_rendered_heading_tops,
  measure_source_line_tops,
  scroll_source_to_line,
} from "$lib/features/editor/adapters/heading_geometry";

const MARKDOWN = ["# One", "text", "text", "## Two", "text", "### Three"].join(
  "\n",
);

let views: EditorView[] = [];

function create_source_view(doc = MARKDOWN): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ state: EditorState.create({ doc }), parent });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views) view.destroy();
  views = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("measure_source_line_tops", () => {
  it("returns one top per line, in document order", () => {
    const view = create_source_view();
    const tops = measure_source_line_tops(view, [0, 3, 5]);
    expect(tops).toHaveLength(3);
    expect(new Set(tops).size).toBe(3);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });

  it("matches CodeMirror's own line block for the line", () => {
    const view = create_source_view();
    const [top] = measure_source_line_tops(view, [3]);
    const block = view.lineBlockAt(view.state.doc.line(4).from);
    expect(top).toBe(block.top);
  });

  it("clamps a line past the end of a shrunken document", () => {
    const view = create_source_view("# Only");
    const [top] = measure_source_line_tops(view, [40]);
    expect(top).toBe(view.lineBlockAt(0).top);
  });
});

describe("scroll_source_to_line", () => {
  it("moves the cursor to the line start and aims the scroller at it", () => {
    vi.useFakeTimers();
    const view = create_source_view();
    const [expected_top] = measure_source_line_tops(view, [5]);

    scroll_source_to_line(view, 5);

    expect(view.state.selection.main.head).toBe(view.state.doc.line(6).from);
    expect(view.scrollDOM.scrollTop).toBe(expected_top);
  });
});

describe("measure_rendered_heading_tops", () => {
  it("measures every rendered heading relative to the scroller content", () => {
    const scroller = document.createElement("div");
    scroller.innerHTML = "<h1>a</h1><p>x</p><h2>b</h2><h3>c</h3>";
    document.body.appendChild(scroller);
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ y: 100 }),
    );
    scroller.scrollTop = 0;
    const tops_by_tag: Record<string, number> = { H1: 100, H2: 340, H3: 520 };
    for (const el of scroller.querySelectorAll("h1, h2, h3")) {
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ y: tops_by_tag[el.tagName] ?? 0 }),
      );
    }

    expect(measure_rendered_heading_tops(scroller)).toEqual([0, 240, 420]);
  });
});
