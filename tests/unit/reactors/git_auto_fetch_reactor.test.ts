/**
 * @vitest-environment jsdom
 */
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UIStore } from "$lib/app";
import { GitStore } from "$lib/features/git";
import { create_git_auto_fetch_reactor } from "$lib/reactors/git_auto_fetch.reactor.svelte";

describe("git_auto_fetch.reactor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a cleanup function", () => {
    const unmount = create_git_auto_fetch_reactor(
      { enabled: true, has_remote: true, sync_status: "idle" } as never,
      {
        editor_settings: {
          git_auto_fetch_interval_minutes: 5,
        },
      } as never,
      { fetch_remote: vi.fn() } as never,
    );

    expect(typeof unmount).toBe("function");
    unmount();
  });

  it("does not fetch when the interval is disabled", () => {
    vi.useFakeTimers();
    const fetch_remote = vi.fn();

    const unmount = create_git_auto_fetch_reactor(
      { enabled: true, has_remote: true, sync_status: "idle" } as never,
      {
        editor_settings: {
          git_auto_fetch_interval_minutes: 0,
        },
      } as never,
      { fetch_remote } as never,
    );

    vi.advanceTimersByTime(10 * 60_000);

    expect(fetch_remote).not.toHaveBeenCalled();
    unmount();
  });

  function create_harness() {
    vi.useFakeTimers();
    const git_store = new GitStore();
    git_store.set_enabled(true);
    git_store.has_remote = true;
    const ui_store = new UIStore();
    ui_store.editor_settings.git_auto_fetch_interval_minutes = 5;
    const fetch_remote = vi.fn();
    const unmount = create_git_auto_fetch_reactor(git_store, ui_store, {
      fetch_remote,
    } as never);
    flushSync();
    return { git_store, fetch_remote, unmount };
  }

  it("fetches again at the next interval after a failed fetch", () => {
    const { git_store, fetch_remote, unmount } = create_harness();
    fetch_remote.mockImplementation(() => {
      git_store.set_sync_status("error");
    });

    vi.advanceTimersByTime(5 * 60_000);
    expect(fetch_remote).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4 * 60_000);
    expect(fetch_remote).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(fetch_remote).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("does not fetch while git runs", () => {
    const { git_store, fetch_remote, unmount } = create_harness();
    git_store.set_sync_status("pulling");
    vi.advanceTimersByTime(5 * 60_000);
    expect(fetch_remote).not.toHaveBeenCalled();
    unmount();
  });
});
