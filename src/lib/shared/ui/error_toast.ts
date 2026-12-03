import { toast } from "$lib/shared/ui/toast";
import { describe_error } from "$lib/shared/utils/error_message";

export type ErrorToastOptions = {
  id?: string | number;
  description?: string;
};

export function error_toast_description(error: unknown): string {
  const { message, hint } = describe_error(error);
  return hint ? `${message} — ${hint}` : message;
}

export function toast_error(
  title: string,
  error: unknown,
  options: ErrorToastOptions = {},
) {
  const { details } = describe_error(error);
  return toast.error(title, {
    ...(options.id !== undefined && { id: options.id }),
    description: options.description ?? error_toast_description(error),
    action: {
      label: "Copy details",
      onClick: () => {
        void navigator.clipboard.writeText(details);
      },
    },
  });
}
