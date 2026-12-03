import type { EditorView as SourceEditorView } from "@codemirror/view";

function content_offset(element_top: number, scroller: HTMLElement): number {
  return (
    element_top - scroller.getBoundingClientRect().top + scroller.scrollTop
  );
}

export function measure_rendered_heading_tops(scroller: HTMLElement): number[] {
  const elements = scroller.querySelectorAll("h1, h2, h3, h4, h5, h6");
  const offset = content_offset(0, scroller);
  return Array.from(elements, (el) => el.getBoundingClientRect().top + offset);
}

function source_line(view: SourceEditorView, line: number) {
  const doc = view.state.doc;
  return doc.line(Math.min(Math.max(line + 1, 1), doc.lines));
}

export function measure_source_line_tops(
  view: SourceEditorView,
  lines: number[],
): number[] {
  const document_offset = content_offset(view.documentTop, view.scrollDOM);
  return lines.map(
    (line) =>
      view.lineBlockAt(source_line(view, line).from).top + document_offset,
  );
}

function source_line_top(view: SourceEditorView, line: number): number {
  return measure_source_line_tops(view, [line])[0] ?? 0;
}

// Off-screen CodeMirror lines have estimated heights; re-aim once the
// target line has been rendered and measured.
export function scroll_source_to_line(view: SourceEditorView, line: number) {
  view.dispatch({ selection: { anchor: source_line(view, line).from } });
  view.scrollDOM.scrollTop = source_line_top(view, line);
  requestAnimationFrame(() => {
    view.scrollDOM.scrollTop = source_line_top(view, line);
  });
}
