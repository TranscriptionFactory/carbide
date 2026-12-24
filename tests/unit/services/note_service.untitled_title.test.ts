import { describe, expect, it } from "vitest";
import { create_untitled_open_note } from "$lib/features/note";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { create_note_service_harness } from "../helpers/note_service_harness";

const NOW_MS = new Date(2026, 11, 23).getTime();

async function save_draft(
  path: string,
  options: { title?: string; edit?: (markdown: string) => string } = {},
) {
  const harness = create_note_service_harness();
  const draft = create_untitled_open_note({
    open_titles: [],
    now_ms: NOW_MS,
    ...(options.title === undefined ? {} : { title: options.title }),
  });
  const markdown = as_markdown_text(
    options.edit?.(draft.markdown) ?? draft.markdown,
  );
  harness.editor_store.set_open_note({ ...draft, markdown });
  const result = await harness.service.save_note(as_note_path(path), false);
  expect(result.status).toBe("saved");
  const written = String(harness.notes_port._calls.create_note[0]?.markdown);
  expect(harness.editor_store.open_note?.markdown).toBe(written);
  return { ...harness, written };
}

describe("the title of a new note that is saved with a name", () => {
  it("is the name of the file, on disk and in the editor", async () => {
    const { written, editor_service } = await save_draft("docs/Plan: B.md", {
      edit: (markdown) => `${markdown}typed\n`,
    });

    expect(written).toBe(
      '---\ntitle: "Plan: B"\ndate_created: 2026-12-23\n---\n\ntyped\n',
    );
    expect(
      editor_service.sync_visual_from_markdown_undoable,
    ).toHaveBeenCalledExactlyOnceWith(written);
  });

  it("changes also after another property comes before it", async () => {
    const { written } = await save_draft("onlya.md", {
      edit: (markdown) => markdown.replace("---\n", "---\ntags: [x]\n"),
    });

    expect(written).toContain('tags: [x]\ntitle: "onlya"\n');
  });

  it.each([
    ["a title that the user wrote", "title: Mine\n"],
    ["no title", ""],
  ])("keeps %s", async (_case, line) => {
    const { written, editor_service } = await save_draft("onlya.md", {
      edit: (markdown) => markdown.replace('title: "Untitled-1"\n', line),
    });

    expect(written).toBe(`---\n${line}date_created: 2026-12-23\n---\n\n`);
    expect(
      editor_service.sync_visual_from_markdown_undoable,
    ).not.toHaveBeenCalled();
  });

  it("keeps the title that the user typed to create the note", async () => {
    const { written } = await save_draft("a-b.md", { title: "a/b" });

    expect(written).toContain('title: "a/b"');
  });

  it("does not change the same text in the body", async () => {
    const { written } = await save_draft("onlya.md", {
      edit: (markdown) => `${markdown}title: "Untitled-1"\n`,
    });

    expect(written.endsWith('\n\ntitle: "Untitled-1"\n')).toBe(true);
    expect(written).toContain('---\ntitle: "onlya"\n');
  });

  it("is the second name when the first name is taken on the disk", async () => {
    const harness = create_note_service_harness();
    harness.editor_store.set_open_note(
      create_untitled_open_note({ open_titles: [], now_ms: NOW_MS }),
    );
    const create_note = harness.notes_port.create_note.bind(harness.notes_port);
    harness.notes_port.create_note = () =>
      Promise.reject(new Error("note already exists"));
    const refused = await harness.service.save_note(
      as_note_path("taken.md"),
      false,
    );
    expect(refused.status).toBe("conflict");

    harness.notes_port.create_note = create_note;
    await harness.service.save_note(as_note_path("free.md"), false);

    expect(harness.notes_port._calls.create_note[0]?.markdown).toContain(
      'title: "free"',
    );
  });
});
