type TimerCallback = (...args: unknown[]) => void;

export function track_pending_timers() {
  const pending = new Map<unknown, () => void>();
  const { setTimeout: set_timeout, clearTimeout: clear_timeout } = globalThis;

  function tracked_set_timeout(
    callback: TimerCallback,
    delay?: number,
    ...args: unknown[]
  ) {
    const run = () => {
      pending.delete(timer);
      callback(...args);
    };
    const timer = set_timeout(run, delay);
    pending.set(timer, run);
    return timer;
  }

  function tracked_clear_timeout(timer?: Parameters<typeof clear_timeout>[0]) {
    pending.delete(timer);
    clear_timeout(timer);
  }

  globalThis.setTimeout = Object.assign(tracked_set_timeout, set_timeout);
  globalThis.clearTimeout = tracked_clear_timeout;

  return {
    run_pending() {
      for (const [timer, run] of [...pending]) {
        if (!pending.has(timer)) continue;
        clear_timeout(timer as Parameters<typeof clear_timeout>[0]);
        run();
      }
    },
  };
}
