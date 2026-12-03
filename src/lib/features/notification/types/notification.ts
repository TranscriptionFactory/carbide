import type { ToastAction, ToastKind } from "$lib/shared/ui/toast_sink";

export type Notification = {
  key: string | number;
  kind: ToastKind;
  title: string;
  description?: string;
  time: number;
  action: ToastAction | null;
  loading: boolean;
  read: boolean;
};
