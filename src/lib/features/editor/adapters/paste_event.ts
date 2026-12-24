import type { RichClipboardPayload } from "$lib/features/clipboard";

// A paste event with this content goes through the same handlers as the paste
// key. A script cannot fill the clipboard data of a real event in each webview.
export function create_paste_event({ html, text }: RichClipboardPayload) {
  const content: Record<string, string> = {};
  if (html) content["text/html"] = html;
  if (text) content["text/plain"] = text;
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: Object.keys(content),
      items: [],
      files: [],
      getData: (type: string) => content[type] ?? "",
    },
  });
  return event;
}
