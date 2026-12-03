import { toast as sonner } from "svelte-sonner";
import { create_logger } from "$lib/shared/utils/logger";
import {
  get_toast_sink,
  type ToastKind,
  type ToastSink,
} from "$lib/shared/ui/toast_sink";

const log = create_logger("toast");

type SonnerToast = typeof sonner;
type ToastData = NonNullable<Parameters<SonnerToast>[1]>;
type ShowToast = (
  message: Parameters<SonnerToast>[0],
  ...rest: [data?: ToastData]
) => string | number;

let next_key = 0;

function log_toast(level: "error" | "warn", message: unknown, data?: unknown) {
  if (typeof message !== "string") return;
  const description = (data as { description?: unknown } | undefined)
    ?.description;
  const suffix = typeof description === "string" ? ` — ${description}` : "";
  log[level](`${message}${suffix}`);
}

function once_action(
  sink: ToastSink,
  key: string | number,
  action: ToastData["action"],
) {
  if (!action || typeof action !== "object" || !("onClick" in action)) {
    return undefined;
  }
  const { label, onClick } = action;
  if (typeof label !== "string") return undefined;
  let used = false;
  const run = (event: MouseEvent) => {
    if (used) return;
    used = true;
    sink.action_used(key);
    onClick(event as Parameters<typeof onClick>[0]);
    sonner.dismiss(key);
  };
  return { label, run };
}

function recorded(
  kind: ToastKind,
  show: ShowToast,
  loading = false,
): ShowToast {
  return (message, ...rest) => {
    const data = rest[0];
    const sink = get_toast_sink();
    if (!sink || typeof message !== "string") return show(message, ...rest);

    const key = data?.id ?? `notification-${String(++next_key)}`;
    const action = once_action(sink, key, data?.action);
    const description =
      typeof data?.description === "string" ? data.description : undefined;
    sink.record({
      key,
      kind,
      title: message,
      ...(description !== undefined && { description }),
      ...(action && { action }),
      loading,
    });
    if (sink.suppresses(kind)) return key;
    show(message, {
      ...data,
      id: key,
      ...(action && { action: { label: action.label, onClick: action.run } }),
    });
    return key;
  };
}

const base = recorded("info", (message, ...rest) => sonner(message, ...rest));

export const toast: SonnerToast = Object.assign(base as SonnerToast, sonner, {
  message: base as SonnerToast["message"],
  info: recorded("info", sonner.info) as SonnerToast["info"],
  success: recorded("success", sonner.success) as SonnerToast["success"],
  loading: recorded("info", sonner.loading, true) as SonnerToast["loading"],
  error: ((message, ...rest) => {
    log_toast("error", message, rest[0]);
    return recorded("error", sonner.error)(message, ...rest);
  }) as SonnerToast["error"],
  warning: ((message, ...rest) => {
    log_toast("warn", message, rest[0]);
    return recorded("warning", sonner.warning)(message, ...rest);
  }) as SonnerToast["warning"],
  dismiss: ((id) => {
    if (id !== undefined) get_toast_sink()?.forget_loading(id);
    return sonner.dismiss(id);
  }) as SonnerToast["dismiss"],
});
