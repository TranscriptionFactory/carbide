import { toast } from "$lib/shared/ui/toast";
import {
  describe_error,
  type DescribedError,
} from "$lib/shared/utils/error_message";

// Repeated failures of a save show one message.
export const SAVE_TOAST_ID = "note-save";

type ErrorToastOptions = {
  id?: string | number;
  description?: string;
};

function join_message_and_hint({ message, hint }: DescribedError): string {
  return hint ? `${message} — ${hint}` : message;
}

export function error_toast_description(error: unknown): string {
  return join_message_and_hint(describe_error(error));
}

export function toast_error(
  title: string,
  error: unknown,
  options: ErrorToastOptions = {},
) {
  const described = describe_error(error);
  return toast.error(title, {
    ...(options.id !== undefined && { id: options.id }),
    description: options.description ?? join_message_and_hint(described),
    action: {
      label: "Copy details",
      onClick: () => {
        void navigator.clipboard.writeText(described.details);
      },
    },
  });
}
