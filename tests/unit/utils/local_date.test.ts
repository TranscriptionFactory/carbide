import { describe, expect, it } from "vitest";
import {
  local_date_key,
  parse_local_date_key,
} from "$lib/shared/utils/local_date";
import { TEST_TIME_ZONES, use_time_zone } from "../helpers/time_zone";

describe.each(TEST_TIME_ZONES)("local dates in %s", (time_zone) => {
  use_time_zone(time_zone);

  it("gives the same key from the first to the last minute of a day", () => {
    expect(local_date_key(new Date(2026, 11, 22, 0, 0))).toBe("2026-12-22");
    expect(local_date_key(new Date(2026, 11, 22, 23, 59))).toBe("2026-12-22");
  });

  it("pads the year, the month and the day", () => {
    const date = new Date(2026, 0, 5);
    date.setFullYear(987);
    expect(local_date_key(date)).toBe("0987-01-05");
  });

  it("parses a key as local midnight", () => {
    expect(parse_local_date_key("2026-12-22")).toEqual(
      new Date(2026, 11, 22, 0, 0, 0, 0),
    );
  });

  it("returns each parsed key unchanged", () => {
    for (const key of ["2026-01-01", "2026-03-08", "2028-02-29"]) {
      const date = parse_local_date_key(key);
      expect(date && local_date_key(date)).toBe(key);
    }
  });

  it.each(["", "2026-02-31", "2026-13-01", "2026-1-5", "2026-12-22T10:00"])(
    "refuses %j",
    (key) => {
      expect(parse_local_date_key(key)).toBeNull();
    },
  );
});
