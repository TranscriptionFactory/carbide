type PendingSnapshot<T> = {
  value: T;
  serialized: string;
};

type PersistedSnapshotControllerOptions<T> = {
  delay_ms: number;
  serialize: (value: T) => string;
  save: (value: T) => Promise<void>;
  retry?: {
    delay_ms: number;
    on_error: (value: T, error: unknown) => void;
  };
};

type FlushSnapshotOptions = {
  next_saved_serialized?: string | null;
};

type PersistSnapshotNowOptions = FlushSnapshotOptions & {
  force?: boolean;
};

export function create_persisted_snapshot_controller<T>(
  controller_options: PersistedSnapshotControllerOptions<T>,
) {
  let last_saved_serialized: string | null = null;
  let pending_snapshot: PendingSnapshot<T> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Only the save with this number can be tried again: an older one holds an
  // older value.
  let latest_save = 0;

  function clear_timer() {
    if (!timer) {
      return;
    }
    clearTimeout(timer);
    timer = null;
  }

  function persist_snapshot(
    snapshot: PendingSnapshot<T>,
    next_saved_serialized: string | null = snapshot.serialized,
    can_retry = true,
  ) {
    const save_number = ++latest_save;
    const saving = controller_options.save(snapshot.value).then(() => {
      last_saved_serialized = next_saved_serialized;
    });
    const { retry } = controller_options;
    if (!retry) {
      void saving;
      return;
    }
    saving.catch((error: unknown) => {
      retry.on_error(snapshot.value, error);
      if (!can_retry || save_number !== latest_save || pending_snapshot) return;
      persist_after(snapshot, retry.delay_ms);
    });
  }

  function persist_after(snapshot: PendingSnapshot<T>, delay_ms: number) {
    pending_snapshot = snapshot;
    clear_timer();
    timer = setTimeout(() => {
      pending_snapshot = null;
      timer = null;
      persist_snapshot(snapshot);
    }, delay_ms);
  }

  function drop_retry() {
    latest_save += 1;
    clear_pending();
  }

  function schedule(value: T) {
    const serialized = controller_options.serialize(value);
    if (serialized === last_saved_serialized) {
      if (controller_options.retry) drop_retry();
      return;
    }

    persist_after({ value, serialized }, controller_options.delay_ms);
  }

  function flush_pending(options: FlushSnapshotOptions = {}) {
    clear_timer();
    latest_save += 1;
    const snapshot = pending_snapshot;
    pending_snapshot = null;
    if (!snapshot) {
      return;
    }
    const next_saved_serialized =
      options.next_saved_serialized !== undefined
        ? options.next_saved_serialized
        : snapshot.serialized;
    persist_snapshot(snapshot, next_saved_serialized, false);
  }

  function persist_now(value: T, options: PersistSnapshotNowOptions = {}) {
    const snapshot = {
      value,
      serialized: controller_options.serialize(value),
    };
    if (!options.force && snapshot.serialized === last_saved_serialized) {
      if (controller_options.retry) drop_retry();
      return;
    }

    clear_timer();
    pending_snapshot = null;
    const next_saved_serialized =
      options.next_saved_serialized !== undefined
        ? options.next_saved_serialized
        : snapshot.serialized;
    persist_snapshot(snapshot, next_saved_serialized);
  }

  function clear_pending() {
    pending_snapshot = null;
    clear_timer();
  }

  return {
    clear_pending,
    flush_pending,
    has_pending: () => pending_snapshot !== null,
    persist_now,
    reset_saved: () => {
      last_saved_serialized = null;
    },
    schedule,
  };
}
