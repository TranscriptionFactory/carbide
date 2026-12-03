import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_HISTORY_LIMIT,
  NotificationStore,
} from "$lib/features/notification/state/notification_store.svelte";
import { format_relative_time } from "$lib/features/notification/domain/format_relative_time";
import type { ToastRecord } from "$lib/shared/ui/toast_sink";

function record(
  key: number | string,
  overrides: Partial<ToastRecord> = {},
): ToastRecord {
  return {
    key,
    kind: "info",
    title: `n${String(key)}`,
    loading: false,
    ...overrides,
  };
}

describe("NotificationStore", () => {
  it("lists newest first", () => {
    const store = new NotificationStore();
    store.record(record(1));
    store.record(record(2));
    expect(store.entries.map((entry) => entry.key)).toEqual([2, 1]);
  });

  it("counts unread and marks everything read when the center opens", () => {
    const store = new NotificationStore();
    store.record(record(1));
    store.record(record(2));
    expect(store.unread_count).toBe(2);
    store.set_center_open(true);
    expect(store.unread_count).toBe(0);
  });

  it("records read while the center is open", () => {
    const store = new NotificationStore();
    store.set_center_open(true);
    store.record(record(1));
    expect(store.unread_count).toBe(0);
  });

  it("counts again after the center closes", () => {
    const store = new NotificationStore();
    store.set_center_open(true);
    store.set_center_open(false);
    store.record(record(1));
    expect(store.unread_count).toBe(1);
  });

  it("caps history and drops the oldest", () => {
    const store = new NotificationStore();
    for (let i = 0; i < NOTIFICATION_HISTORY_LIMIT + 5; i++)
      store.record(record(i));
    expect(store.entries).toHaveLength(NOTIFICATION_HISTORY_LIMIT);
    expect(store.entries.at(-1)?.key).toBe(5);
    expect(store.entries[0]?.key).toBe(NOTIFICATION_HISTORY_LIMIT + 4);
  });

  it("updates a row with the same key in place", () => {
    const store = new NotificationStore();
    store.record(record("a", { loading: true }));
    store.record(record(2));
    store.record(record("a", { title: "done" }));
    expect(store.entries.map((entry) => entry.key)).toEqual([2, "a"]);
    expect(store.entries[1]).toMatchObject({ title: "done", loading: false });
  });

  it("dismisses one row and clears all", () => {
    const store = new NotificationStore();
    store.record(record(1));
    store.record(record(2));
    store.dismiss(1);
    expect(store.entries.map((entry) => entry.key)).toEqual([2]);
    store.clear();
    expect(store.entries).toEqual([]);
  });

  it("suppresses everything but errors under do not disturb", () => {
    const store = new NotificationStore();
    expect(store.suppresses("success")).toBe(false);
    store.set_do_not_disturb(true);
    expect(store.suppresses("success")).toBe(true);
    expect(store.suppresses("warning")).toBe(true);
    expect(store.suppresses("error")).toBe(false);
  });
});

describe("format_relative_time", () => {
  it.each([
    [0, "just now"],
    [59_000, "just now"],
    [60_000, "1m ago"],
    [3_600_000, "1h ago"],
    [86_400_000 * 2, "2d ago"],
    [-5_000, "just now"],
  ])("formats an elapsed %d ms as %s", (elapsed, expected) => {
    expect(format_relative_time(1_000_000, 1_000_000 + elapsed)).toBe(expected);
  });
});
