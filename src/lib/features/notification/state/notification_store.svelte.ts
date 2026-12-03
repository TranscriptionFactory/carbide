import type {
  ToastKind,
  ToastRecord,
  ToastSink,
} from "$lib/shared/ui/toast_sink";
import type { Notification } from "../types/notification";

export const NOTIFICATION_HISTORY_LIMIT = 100;

export class NotificationStore implements ToastSink {
  entries = $state.raw<Notification[]>([]);
  do_not_disturb = $state(false);
  center_open = $state(false);

  unread_count = $derived(this.entries.filter((entry) => !entry.read).length);

  constructor(private readonly now: () => number = () => Date.now()) {}

  record = (record: ToastRecord) => {
    const entry: Notification = {
      key: record.key,
      kind: record.kind,
      title: record.title,
      ...(record.description !== undefined && {
        description: record.description,
      }),
      time: this.now(),
      action: record.action ?? null,
      loading: record.loading,
      read: this.center_open,
    };
    const existing = this.entries.some((item) => item.key === record.key);
    this.entries = existing
      ? this.entries.map((item) => (item.key === record.key ? entry : item))
      : [entry, ...this.entries].slice(0, NOTIFICATION_HISTORY_LIMIT);
  };

  forget_loading = (key: string | number) => {
    this.entries = this.entries.filter(
      (entry) => !(entry.key === key && entry.loading),
    );
  };

  action_used = (key: string | number) => {
    this.entries = this.entries.map((entry) =>
      entry.key === key ? { ...entry, action: null } : entry,
    );
  };

  suppresses = (kind: ToastKind) => this.do_not_disturb && kind !== "error";

  dismiss(key: string | number) {
    this.entries = this.entries.filter((entry) => entry.key !== key);
  }

  clear() {
    this.entries = [];
  }

  set_center_open(open: boolean) {
    this.center_open = open;
    if (open) {
      this.entries = this.entries.map((entry) =>
        entry.read ? entry : { ...entry, read: true },
      );
    }
  }

  set_do_not_disturb(value: boolean) {
    this.do_not_disturb = value;
  }
}
