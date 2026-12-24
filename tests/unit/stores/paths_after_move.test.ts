import { describe, expect, it } from "vitest";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { CanvasStore } from "$lib/features/canvas";
import { as_note_path } from "$lib/shared/types/ids";
import { note_meta } from "../helpers/open_note_rename_harness";

describe("the lists after a move of a file that is not a note", () => {
  it.each(["a.pdf", "LICENSE"])("keep the name of %s", (name) => {
    const store = new NotesStore();
    store.set_indexed_paths([name, "b.md"]);
    store.set_starred_paths([name]);

    store.rename_note(as_note_path(name), as_note_path(`archive/${name}`));

    expect(store.indexed_paths).toEqual([`archive/${name}`, "b.md"]);
    expect(store.starred_paths).toEqual([`archive/${name}`]);
  });
});

describe("a new list of the folders on the disk", () => {
  it("keeps the linked sources, and drops the folders that are gone", () => {
    const store = new NotesStore();
    store.set_folder_paths(["@linked", "@linked/papers", "gone"]);

    store.set_folder_paths(["docs"]);

    expect(store.folder_paths).toEqual(["@linked", "@linked/papers", "docs"]);
  });
});

describe("a dirty board state at the new path of a move", () => {
  it("is not replaced by the state from the old path", () => {
    const store = new CanvasStore();
    for (const path of ["old.canvas", "new.canvas"]) {
      store.init_state(path, path, "canvas", "vault");
      store.set_canvas_data(path, { nodes: [], edges: [] }, path);
    }
    store.set_dirty("new.canvas", true);

    store.rename_state("old.canvas", "new.canvas");

    expect(store.get_state("new.canvas")).toMatchObject({
      is_dirty: true,
      board: { base: "new.canvas" },
    });
    expect(store.get_state("old.canvas")).toBeUndefined();
  });
});

describe("note tabs whose folders differ only in case", () => {
  const stored = new Set(["docs", "Docs", "Docs/a.md"]);
  const is_stored = (path: string) => stored.has(path);

  function open_tabs(...paths: string[]) {
    const tabs = new TabStore();
    for (const path of paths) tabs.open_tab(as_note_path(path), path);
    return tabs;
  }
  const paths = (tabs: TabStore) =>
    tabs.tabs.map((tab) => (tab.kind === "note" ? tab.note_path : tab.id));

  it("follow only the folder that moved", () => {
    const tabs = open_tabs("docs/a.md", "Docs/b.md");
    tabs.update_tab_path_prefix("docs/", "archive/docs/", is_stored);
    expect(paths(tabs)).toEqual(["archive/docs/a.md", "Docs/b.md"]);
  });

  it("follow only the note that moved", () => {
    const tabs = open_tabs("Docs/a.md");
    tabs.update_tab_path(
      as_note_path("docs/a.md"),
      as_note_path("dest/a.md"),
      undefined,
      is_stored,
    );
    expect(paths(tabs)).toEqual(["Docs/a.md"]);
  });

  it("follow a folder that only the tab writes in a different case", () => {
    const tabs = open_tabs("DOCS/a.md");
    tabs.update_tab_path_prefix("docs/", "archive/docs/", is_stored);
    expect(paths(tabs)).toEqual(["archive/docs/a.md"]);
  });
});

describe("a recent note that the tree did not load", () => {
  it("stays in the list with its new path", () => {
    const store = new NotesStore();
    store.set_recent_notes([note_meta("b.md"), note_meta("docs/a.md")]);

    store.repath_recent_note(
      as_note_path("docs/a.md"),
      as_note_path("docs/c.md"),
    );

    expect(store.recent_notes.map(({ id, name }) => [id, name])).toEqual([
      ["b.md", "b"],
      ["docs/c.md", "c"],
    ]);
  });
});
