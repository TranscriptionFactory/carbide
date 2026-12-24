import { describe, it, expect } from "vitest";
import { sanitize_note_name } from "$lib/features/note/domain/sanitize_note_name";

describe("sanitize_note_name", () => {
  it("returns Untitled.md for empty input", () => {
    expect(sanitize_note_name("")).toBe("Untitled.md");
    expect(sanitize_note_name("   ")).toBe("Untitled.md");
  });

  it("trims whitespace", () => {
    expect(sanitize_note_name("  my-note  ")).toBe("my-note.md");
  });

  it("replaces slashes with dashes", () => {
    expect(sanitize_note_name("foo/bar")).toBe("foo-bar.md");
    expect(sanitize_note_name("a/b/c")).toBe("a-b-c.md");
  });

  it("replaces leading dot with underscore", () => {
    expect(sanitize_note_name(".hidden")).toBe("_hidden.md");
    expect(sanitize_note_name(".gitignore")).toBe("_gitignore.md");
  });

  it("truncates to max length", () => {
    const long_name = "a".repeat(250);
    const result = sanitize_note_name(long_name);
    expect(result.length).toBeLessThanOrEqual(203);
  });

  it("appends underscore to Windows reserved names", () => {
    expect(sanitize_note_name("con")).toBe("con_.md");
    expect(sanitize_note_name("PRN")).toBe("PRN_.md");
    expect(sanitize_note_name("aux")).toBe("aux_.md");
    expect(sanitize_note_name("nul")).toBe("nul_.md");
    expect(sanitize_note_name("com1")).toBe("com1_.md");
    expect(sanitize_note_name("lpt1")).toBe("lpt1_.md");
  });

  it("adds .md extension if missing", () => {
    expect(sanitize_note_name("my-note")).toBe("my-note.md");
  });

  it.each([
    ["my-note.md", "my-note.md"],
    ["my-note.MD", "my-note.md"],
    ["a.md.md", "a.md.md"],
  ])("takes one typed .md as the extension: %s", (typed, name) => {
    expect(sanitize_note_name(typed)).toBe(name);
  });

  it.each([
    ["v1.2", "v1.2.md"],
    ["v1.2.md", "v1.2.md"],
    ["v1.", "v1..md"],
    ["Dr. Smith", "Dr. Smith.md"],
    ["2026.12.23", "2026.12.23.md"],
    ["my-note.txt", "my-note.txt.md"],
  ])("keeps other text after a dot: %s", (typed, name) => {
    expect(sanitize_note_name(typed)).toBe(name);
  });
});
