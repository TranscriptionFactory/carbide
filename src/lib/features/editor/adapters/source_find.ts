import type { ChangeDesc, EditorState } from "@codemirror/state";
import type { EditorView as SourceEditorView } from "@codemirror/view";
import type { Mappable } from "prosemirror-transform";
import type { FindReplaceResult } from "$lib/features/editor/ports";
import type {
  FindMatchRange,
  FindMatchesListener,
  FindOptions,
  FindSelection,
} from "$lib/features/editor/domain/find_types";
import {
  next_active_index_after_replacement,
  normalize_active_index,
} from "$lib/features/editor/domain/find_active_index";
import { find_literal_matches_in_text } from "$lib/features/editor/domain/find_literal_matcher";
import { map_find_options } from "$lib/features/editor/domain/find_scope";
import { compute_text_change } from "$lib/features/editor/domain/source_editor_sync";

export type SourceFindRequest = {
  query: string;
  selected_index: number;
  options: FindOptions;
  on_matches_change?: FindMatchesListener | undefined;
};

export function get_source_selection(
  view: SourceEditorView,
): FindSelection | null {
  const { from, to } = view.state.selection.main;
  if (from === to) return null;
  return { from, to, text: view.state.sliceDoc(from, to) };
}

function find_matches_in_source(
  text: string,
  { query, options }: SourceFindRequest,
): FindMatchRange[] {
  const range = options.scope === "document" ? undefined : options.range;
  return find_literal_matches_in_text(text, query, options)
    .map((match) => ({ from: match.start, to: match.end, text: match.text }))
    .filter(
      (match) => !range || (match.from >= range.from && match.to <= range.to),
    );
}

function map_request(
  request: SourceFindRequest,
  changes: ChangeDesc,
): SourceFindRequest {
  // Range mapping calls only `map`, the one part CodeMirror can supply.
  const mapping = {
    map: (pos: number, assoc?: number) => changes.mapPos(pos, assoc),
  } as Mappable;
  return {
    ...request,
    options: map_find_options(request.options, mapping),
  };
}

function changes_since(state: EditorState, next: EditorState): ChangeDesc {
  const change = compute_text_change(state.doc.toString(), next.doc.toString());
  return state.changes(change ?? []);
}

function selects_same_match(
  a: SourceFindRequest,
  b: SourceFindRequest,
): boolean {
  return (
    a.query === b.query &&
    a.selected_index === b.selected_index &&
    a.options.case_sensitive === b.options.case_sensitive &&
    a.options.whole_word === b.options.whole_word &&
    a.options.scope === b.options.scope
  );
}

export class SourceFind {
  private state: EditorState;
  private matches: FindMatchRange[] = [];

  constructor(
    readonly view: SourceEditorView,
    private request: SourceFindRequest,
  ) {
    this.state = view.state;
    this.scan();
    this.reveal();
  }

  get match_count(): number {
    return this.matches.length;
  }

  update(request: SourceFindRequest): number {
    const same_match = selects_same_match(this.request, request);
    this.request = request;
    this.refresh();
    this.scan();
    // Selecting again would take the cursor from a user who is typing.
    if (!same_match) this.reveal();
    return this.match_count;
  }

  refresh() {
    if (this.view.state.doc === this.state.doc) return;
    this.request = map_request(
      this.request,
      changes_since(this.state, this.view.state),
    );
    this.scan();
    this.publish();
  }

  replace_at(match_index: number, replacement: string): FindReplaceResult {
    this.refresh();
    const match =
      this.matches[normalize_active_index(match_index, this.match_count)];
    if (!match) return this.result();

    this.replace([match], replacement);
    this.request.selected_index = next_active_index_after_replacement(
      this.matches,
      match.from,
      replacement.length,
    );
    this.reveal();
    this.publish();
    return this.result();
  }

  replace_all(replacement: string): FindReplaceResult {
    this.refresh();
    if (this.match_count === 0) return this.result();

    this.replace(this.matches, replacement);
    this.request.selected_index = 0;
    this.publish();
    return this.result();
  }

  publish() {
    this.request.on_matches_change?.({
      ...this.result(),
      range: this.request.options.range ?? null,
    });
  }

  private replace(matches: FindMatchRange[], replacement: string) {
    const transaction = this.view.state.update({
      changes: matches.map(({ from, to }) => ({
        from,
        to,
        insert: replacement,
      })),
      userEvent: "input.replace",
    });
    this.view.dispatch(transaction);
    this.request = map_request(this.request, transaction.changes);
    this.scan();
  }

  private scan() {
    this.state = this.view.state;
    this.matches = find_matches_in_source(
      this.state.doc.toString(),
      this.request,
    );
    this.request = {
      ...this.request,
      selected_index: normalize_active_index(
        this.request.selected_index,
        this.match_count,
      ),
    };
  }

  private reveal() {
    const match = this.matches[this.request.selected_index];
    if (!match) return;
    this.view.dispatch({
      selection: { anchor: match.from, head: match.to },
      scrollIntoView: true,
    });
  }

  private result(): FindReplaceResult {
    return {
      match_count: this.match_count,
      selected_index: this.request.selected_index,
    };
  }
}
