import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create_persisted_snapshot_controller } from "$lib/reactors/persisted_snapshot";

const DELAY_MS = 100;

// The starred, recent-notes, recent-commands, pane-size and tab reactors give
// no retry option.
describe("a persisted snapshot with no retry option", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not save again by itself after a failure", async () => {
    const chained = { catch: vi.fn() };
    const failed_save = { then: vi.fn(() => chained) };
    const save = vi.fn(() => failed_save as unknown as Promise<void>);
    const persist = create_persisted_snapshot_controller<string>({
      delay_ms: DELAY_MS,
      serialize: (value) => value,
      save,
    });

    persist.schedule("a");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(save).toHaveBeenCalledTimes(1);
    expect(failed_save.then).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
    );
    expect(chained.catch).not.toHaveBeenCalled();
    expect(persist.has_pending()).toBe(false);
  });

  it("keeps a pending value when the current one is already saved", async () => {
    const save = vi
      .fn<(value: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    const persist = create_persisted_snapshot_controller<string>({
      delay_ms: DELAY_MS,
      serialize: (value) => value,
      save,
    });

    persist.persist_now("a");
    await vi.advanceTimersByTimeAsync(0);
    persist.schedule("b");
    persist.schedule("a");
    await vi.advanceTimersByTimeAsync(DELAY_MS);

    expect(save.mock.calls).toEqual([["a"], ["b"]]);
  });
});
