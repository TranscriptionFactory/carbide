import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create_persisted_snapshot_controller } from "$lib/reactors/persisted_snapshot";

const DELAY_MS = 100;
const RETRY_MS = 1000;

function create(save: (value: string) => Promise<void>) {
  const on_error = vi.fn<(value: string, error: unknown) => void>();
  const persist = create_persisted_snapshot_controller<string>({
    delay_ms: DELAY_MS,
    serialize: (value) => value,
    save,
    retry: { delay_ms: RETRY_MS, on_error },
  });
  return { persist, on_error };
}

function failing_once() {
  return vi
    .fn<(value: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("disk full"))
    .mockResolvedValue(undefined);
}

describe("a persisted snapshot whose save fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports the failure and saves the snapshot again", async () => {
    const save = failing_once();
    const { persist, on_error } = create(save);

    persist.persist_now("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(on_error).toHaveBeenCalledExactlyOnceWith("a", expect.any(Error));

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(save.mock.calls).toEqual([["a"], ["a"]]);

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves the newer value in place of the failed one", async () => {
    const save = failing_once();
    const { persist } = create(save);

    persist.persist_now("a");
    await vi.advanceTimersByTimeAsync(0);
    persist.schedule("b");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);

    expect(save.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("does not retry a failed save after a later save", async () => {
    let fail_first: (error: Error) => void = () => {};
    const save = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => (fail_first = reject)),
      )
      .mockResolvedValue(undefined);
    const { persist } = create(save);

    persist.persist_now("a");
    persist.persist_now("b");
    fail_first(new Error("disk full"));
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);

    expect(save.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("does not retry a value that went back to the saved one", async () => {
    const save = vi
      .fn<(value: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const { persist } = create(save);

    persist.persist_now("a");
    await vi.advanceTimersByTimeAsync(0);
    persist.persist_now("b");
    await vi.advanceTimersByTimeAsync(0);
    persist.schedule("a");
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);

    expect(save.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("tries one more time on a flush and then stops", async () => {
    const save = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValue(new Error("disk full"));
    const { persist, on_error } = create(save);

    persist.persist_now("a");
    await vi.advanceTimersByTimeAsync(0);
    persist.flush_pending();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect(save).toHaveBeenCalledTimes(2);
    expect(on_error).toHaveBeenCalledTimes(2);
  });

  it("does not retry a save that was in progress at a flush", async () => {
    let fail: (error: Error) => void = () => {};
    const save = vi.fn<(value: string) => Promise<void>>(
      () => new Promise<void>((_resolve, reject) => (fail = reject)),
    );
    const { persist, on_error } = create(save);

    persist.persist_now("a");
    persist.flush_pending();
    fail(new Error("disk full"));
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect(on_error).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
