import { describe, expect, it } from "vitest";
import { relocate_removed_subtree } from "$lib/features/note/domain/relocate_removed_subtree";
import { as_note_path } from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";

function note(path: string, title?: string): NoteMeta {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name,
    title: title ?? name,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

const EMPTY = { notes: [], files: [], folder_paths: [], starred_paths: [] };

describe("relocate_removed_subtree", () => {
  it("renames a restored note and keeps a custom title", () => {
    const relocated = relocate_removed_subtree(
      {
        ...EMPTY,
        notes: [note("docs/alpha.md", "Alpha plan")],
        starred_paths: ["docs/alpha.md"],
      },
      "docs/alpha.md",
      "docs/alpha-2.md",
    );

    expect(relocated.notes).toEqual([
      { ...note("docs/alpha-2.md"), title: "Alpha plan" },
    ]);
    expect(relocated.starred_paths).toEqual(["docs/alpha-2.md"]);
  });

  it("moves everything under a restored folder and leaves sibling prefixes alone", () => {
    const relocated = relocate_removed_subtree(
      {
        notes: [note("docs/a.md"), note("docs/deep/b.md")],
        files: [
          {
            path: "docs/img.png",
            name: "img.png",
            extension: "png",
            size_bytes: 0,
            mtime_ms: 0,
          },
        ],
        folder_paths: ["docs", "docs/deep"],
        starred_paths: ["docs/deep/b.md", "docs-old/c.md"],
      },
      "docs",
      "docs-2",
    );

    expect(relocated.notes.map((n) => [n.id, n.name])).toEqual([
      ["docs-2/a.md", "a"],
      ["docs-2/deep/b.md", "b"],
    ]);
    expect(relocated.files.map((f) => f.path)).toEqual(["docs-2/img.png"]);
    expect(relocated.folder_paths).toEqual(["docs-2", "docs-2/deep"]);
    expect(relocated.starred_paths).toEqual([
      "docs-2/deep/b.md",
      "docs-old/c.md",
    ]);
  });
});
