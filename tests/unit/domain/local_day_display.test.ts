import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse_task_due_date } from "$lib/features/editor/adapters/task_decoration_plugin";
import { group_rows_by_tree } from "$lib/features/bases/domain/tree_grouping";
import { format_relative_time } from "$lib/shared/utils/relative_time";
import { make_base_row } from "../helpers/bases_fixtures";
import { TEST_TIME_ZONES, use_time_zone } from "../helpers/time_zone";

function group_label(value: string): string | undefined {
  const row = make_base_row("a.md");
  row.properties["due"] = { value, property_type: "date" };
  return group_rows_by_tree([row], ["due"], "YYYY-MM-DD")[0]?.label;
}

describe.each(TEST_TIME_ZONES)("local days in %s", (time_zone) => {
  use_time_zone(time_zone);

  describe.each([
    [0, 5],
    [23, 55],
  ])("at %i:%i", (hour, minute) => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 22, hour, minute));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("the editor marks a due date by the local day", () => {
      const marks = (date: string) => {
        const due = parse_task_due_date(`Pay @${date}`);
        return [due?.overdue, due?.today];
      };
      expect(marks("2026-12-21")).toEqual([true, false]);
      expect(marks("2026-12-22")).toEqual([false, true]);
      expect(marks("2026-12-23")).toEqual([false, false]);
    });
  });

  it("a date group keeps the day of a date value", () => {
    expect(group_label("2026-12-22")).toBe("2026-12-22");
  });

  it("a date group uses the local day of a value with a time", () => {
    const value = new Date(2026, 11, 22, 23, 55).toISOString();
    expect(group_label(value)).toBe("2026-12-22");
  });

  it("a date group shows a value that is not a date as it is", () => {
    expect(group_label("someday")).toBe("someday");
  });

  it.each([
    [0, 5],
    [23, 55],
  ])("an old timestamp at %i:%i shows its local day", (hour, minute) => {
    const then = new Date(2026, 11, 22, hour, minute).getTime();
    const now = new Date(2027, 1, 1).getTime();
    expect(format_relative_time(then, now)).toBe("2026-12-22");
  });
});
