export function is_plain_enter(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.isComposing
  );
}

export function is_mod_enter(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    !event.isComposing
  );
}

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function is_single_line_field(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(target.type)
  );
}

export function is_submit_key(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false;
  if (is_mod_enter(event)) return true;
  return is_plain_enter(event) && is_single_line_field(event.target);
}

export function submit_keydown(
  submit: () => void,
  can_submit: () => boolean = () => true,
): (event: KeyboardEvent) => void {
  return (event) => {
    if (!is_submit_key(event)) return;
    event.preventDefault();
    if (can_submit()) submit();
  };
}
