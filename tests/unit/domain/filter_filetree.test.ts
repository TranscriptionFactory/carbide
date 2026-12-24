import { describe, expect, it } from "vitest";
import { filter_filetree } from "$lib/features/folder";
import { note_meta } from "../helpers/open_note_rename_harness";

const file = (path: string) => ({
  path,
  name: path.split("/").at(-1) ?? path,
  extension: "pdf",
  size_bytes: 1,
  mtime_ms: 1,
});

function rows(
  query: string,
  options: Partial<Parameters<typeof filter_filetree>[0]> = {},
) {
  return filter_filetree({
    query,
    notes: [],
    files: [],
    indexed_paths: [],
    collapsed_paths: new Set(),
    show_hidden_files: false,
    ...options,
  });
}

const paths = (nodes: ReturnType<typeof rows>) => nodes.map(({ path }) => path);

describe("filter_filetree", () => {
  it("finds a note in folders that the tree did not load, below its open folders", () => {
    const nodes = rows("budget", {
      notes: [note_meta("readme.md")],
      indexed_paths: ["readme.md", "work/2026/budget.md", "work/plan.md"],
    });

    expect(
      nodes.map(({ path, depth, is_folder, is_expanded }) => [
        path,
        depth,
        is_folder,
        is_expanded,
      ]),
    ).toEqual([
      ["work", 0, true, true],
      ["work/2026", 1, true, true],
      ["work/2026/budget.md", 2, false, false],
    ]);
    expect(nodes[2]?.note).toMatchObject({
      id: "work/2026/budget.md",
      name: "budget",
    });
  });

  it("shows no folder and no row when nothing matches", () => {
    expect(rows("zzz", { indexed_paths: ["work/plan.md"] })).toEqual([]);
  });

  it("matches the name of the file, not the name of its folder", () => {
    expect(rows("work", { indexed_paths: ["work/plan.md"] })).toEqual([]);
  });

  it("keeps the loaded data of a note that the index lists too", () => {
    const loaded = { ...note_meta("a/plan.md"), blurb: "Loaded" };

    const nodes = rows("plan", {
      notes: [loaded],
      indexed_paths: ["a/plan.md"],
    });

    expect(paths(nodes)).toEqual(["a", "a/plan.md"]);
    expect(nodes[1]?.note?.blurb).toBe("Loaded");
  });

  it("gives a file that is not a note a file row", () => {
    const nodes = rows("paper", {
      files: [file("a/paper-1.pdf")],
      indexed_paths: ["b/paper-2.pdf"],
    });

    expect(
      nodes.map(({ path, file_meta }) => [path, file_meta?.extension]),
    ).toEqual([
      ["a", undefined],
      ["a/paper-1.pdf", "pdf"],
      ["b", undefined],
      ["b/paper-2.pdf", "pdf"],
    ]);
  });

  it("closes a folder that the user closed in the result", () => {
    const nodes = rows("plan", {
      indexed_paths: ["a/b/plan.md", "c/plan.md"],
      collapsed_paths: new Set(["a"]),
    });

    expect(paths(nodes)).toEqual(["a", "c", "c/plan.md"]);
  });

  it("leaves out a hidden folder", () => {
    expect(rows("plan", { indexed_paths: [".private/plan.md"] })).toEqual([]);
  });
});
