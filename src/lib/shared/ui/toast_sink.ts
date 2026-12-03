export type ToastKind = "info" | "success" | "warning" | "error";

export type ToastAction = {
  label: string;
  run: (event: MouseEvent) => void;
};

export type ToastRecord = {
  key: string | number;
  kind: ToastKind;
  title: string;
  description?: string;
  action?: ToastAction;
  loading: boolean;
};

export type ToastSink = {
  record(record: ToastRecord): void;
  forget_loading(key: string | number): void;
  action_used(key: string | number): void;
  suppresses(kind: ToastKind): boolean;
};

let active_sink: ToastSink | null = null;

export function set_toast_sink(sink: ToastSink | null) {
  active_sink = sink;
}

export function get_toast_sink(): ToastSink | null {
  return active_sink;
}
