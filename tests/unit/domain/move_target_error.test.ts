import { describe, expect, it } from "vitest";
import {
  move_target_error,
  top_level_items,
} from "$lib/features/folder/domain/filetree";

const FOLDERS = ["docs", "docs/sub", "docs-2", "zoo"];
const folder = (path: string) => ({ path, is_folder: true });
const note = (path: string) => ({ path, is_folder: false });

describe("move_target_error", () => {
  it.each([
    [[note("docs/a.md")], "zoo", null],
    [[note("docs/a.md")], "", null],
    [[note("docs/a.md"), note("zoo/b.md")], "zoo", null],
    [[note("docs/a.md")], "nope", "This folder does not exist"],
    [[note("docs/a.md")], "docs", "The item is already in this folder"],
    [[note("a.md"), note("b.md")], "", "The items are already in this folder"],
    [[folder("docs")], "docs/sub", "Cannot move folder into itself"],
    [[folder("docs")], "docs-2", null],
    [[note("@linked/zotero/a.md")], "zoo", "Cannot move linked source items"],
  ])("%j to %j gives %j", (items, target, error) => {
    expect(move_target_error(items, target, FOLDERS)).toBe(error);
  });
});

it("top_level_items drops what a selected folder holds", () => {
  expect(
    top_level_items([
      folder("docs"),
      note("docs/a.md"),
      folder("docs/sub"),
      note("docs-2/a.md"),
    ]),
  ).toEqual([folder("docs"), note("docs-2/a.md")]);
});
