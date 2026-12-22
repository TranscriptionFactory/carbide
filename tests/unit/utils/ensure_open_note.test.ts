import { describe, expect, test } from "vitest";
import { create_untitled_open_note } from "$lib/features/note";
import { use_time_zone } from "../helpers/time_zone";
import type { NotePath } from "$lib/shared/types/ids";
import { as_markdown_text } from "$lib/shared/types/ids";

describe("create_untitled_open_note", () => {
  use_time_zone("UTC");

  test("creates Untitled-1 when no open titles exist", () => {
    const result = create_untitled_open_note({
      open_titles: [],
      now_ms: 1000,
    });

    expect(result.meta.path).toBe("draft:1000:Untitled-1" as NotePath);
    expect(result.meta.title).toBe("Untitled-1");
    expect(result.is_dirty).toBe(true);
    expect(result.markdown).toBe(
      as_markdown_text(
        '---\ntitle: "Untitled-1"\ndate_created: 1970-01-01\n---\n\n',
      ),
    );
  });

  test("creates Untitled-2 when Untitled-1 is open", () => {
    const result = create_untitled_open_note({
      open_titles: ["Untitled-1"],
      now_ms: 1000,
    });

    expect(result.meta.path).toBe("draft:1000:Untitled-2" as NotePath);
    expect(result.meta.title).toBe("Untitled-2");
  });

  test("picks max+1 without gap-filling", () => {
    const result = create_untitled_open_note({
      open_titles: ["Untitled-1", "Untitled-3"],
      now_ms: 1000,
    });

    expect(result.meta.path).toBe("draft:1000:Untitled-4" as NotePath);
    expect(result.meta.title).toBe("Untitled-4");
  });

  test("ignores non-untitled names", () => {
    const result = create_untitled_open_note({
      open_titles: ["foo", "bar", "welcome"],
      now_ms: 1000,
    });

    expect(result.meta.path).toBe("draft:1000:Untitled-1" as NotePath);
  });

  test("ignores names that partially match untitled pattern", () => {
    const result = create_untitled_open_note({
      open_titles: ["Untitled-1-draft", "My-Untitled-2", "Untitled-abc"],
      now_ms: 1000,
    });

    expect(result.meta.path).toBe("draft:1000:Untitled-1" as NotePath);
  });
});

describe("create_untitled_open_note with template", () => {
  const now_ms = new Date(2024, 0, 5, 9, 3, 7).getTime();

  test("uses formatted name from template", () => {
    const result = create_untitled_open_note({
      open_titles: [],
      now_ms,
      template: "%Y-%m-%d",
    });

    expect(result.meta.title).toBe("2024-01-05");
    expect(result.meta.name).toBe("2024-01-05");
  });

  test("appends -2 suffix when formatted name collides with open title", () => {
    const result = create_untitled_open_note({
      open_titles: ["2024-01-05"],
      now_ms,
      template: "%Y-%m-%d",
    });

    expect(result.meta.title).toBe("2024-01-05-2");
  });

  test("increments suffix past -2 when both collide", () => {
    const result = create_untitled_open_note({
      open_titles: ["2024-01-05", "2024-01-05-2"],
      now_ms,
      template: "%Y-%m-%d",
    });

    expect(result.meta.title).toBe("2024-01-05-3");
  });

  test("falls back to Untitled-N when template is empty string", () => {
    const result = create_untitled_open_note({
      open_titles: [],
      now_ms,
      template: "",
    });

    expect(result.meta.title).toBe("Untitled-1");
  });

  test("falls back to Untitled-N when template is undefined", () => {
    const result = create_untitled_open_note({
      open_titles: [],
      now_ms,
    });

    expect(result.meta.title).toBe("Untitled-1");
  });
});
