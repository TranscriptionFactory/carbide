/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { create_git_timeline_reactor } from "$lib/reactors/git_timeline.reactor.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
} from "../helpers/test_fixtures";

function open(editor: EditorStore, path: string) {
  const note = { ...create_test_note(path, path), path: as_note_path(path) };
  editor.set_open_note(create_open_note_state(note));
  flushSync();
}

function setup() {
  const editor = new EditorStore();
  const git = new GitStore();
  const ui = new UIStore();
  git.set_enabled(true);
  const load_timeline = vi.fn().mockResolvedValue(undefined);
  const unmount = create_git_timeline_reactor(editor, git, ui, {
    load_timeline,
  } as never);
  return { editor, git, ui, load_timeline, unmount };
}

describe("git_timeline.reactor", () => {
  let unmount: (() => void) | undefined;
  afterEach(() => unmount?.());

  it("fetches nothing while the section is collapsed", () => {
    const h = setup();
    unmount = h.unmount;
    open(h.editor, "a.md");
    expect(h.load_timeline).not.toHaveBeenCalled();
  });

  it("loads for the active note once expanded", () => {
    const h = setup();
    unmount = h.unmount;
    open(h.editor, "a.md");
    h.ui.explorer_timeline_expanded = true;
    flushSync();
    expect(h.load_timeline).toHaveBeenCalledWith("a.md", 20);
  });

  it("reloads when the active note changes while expanded", () => {
    const h = setup();
    unmount = h.unmount;
    h.ui.explorer_timeline_expanded = true;
    open(h.editor, "a.md");
    open(h.editor, "b.md");
    expect(h.load_timeline.mock.calls.map((c) => c[0])).toEqual([
      "a.md",
      "b.md",
    ]);
  });

  it("does not reload while the open note's content changes", () => {
    const h = setup();
    unmount = h.unmount;
    h.ui.explorer_timeline_expanded = true;
    open(h.editor, "a.md");
    const note_id = h.editor.open_note!.meta.id;
    h.editor.set_markdown(note_id, as_markdown_text("edited"));
    h.editor.set_dirty(note_id, true);
    flushSync();
    expect(h.load_timeline).toHaveBeenCalledTimes(1);
  });

  it("does not reload a note whose timeline is already loaded", () => {
    const h = setup();
    unmount = h.unmount;
    h.git.set_timeline([], "a.md");
    h.ui.explorer_timeline_expanded = true;
    open(h.editor, "a.md");
    expect(h.load_timeline).not.toHaveBeenCalled();
  });

  it("reloads after the timeline is invalidated by a commit", () => {
    const h = setup();
    unmount = h.unmount;
    h.git.set_timeline([], "a.md");
    h.ui.explorer_timeline_expanded = true;
    open(h.editor, "a.md");
    h.git.invalidate_history_cache();
    flushSync();
    expect(h.load_timeline).toHaveBeenCalledTimes(1);
  });

  it("does nothing when git is disabled for the vault", () => {
    const h = setup();
    unmount = h.unmount;
    h.git.set_enabled(false);
    h.ui.explorer_timeline_expanded = true;
    open(h.editor, "a.md");
    expect(h.load_timeline).not.toHaveBeenCalled();
  });
});
