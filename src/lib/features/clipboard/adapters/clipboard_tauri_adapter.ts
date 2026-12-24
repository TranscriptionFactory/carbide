import type { ClipboardPort } from "$lib/features/clipboard/ports";

async function read_type(items: ClipboardItem[], type: string) {
  const item = items.find(({ types }) => types.includes(type));
  return item ? (await item.getType(type)).text() : "";
}

export function create_clipboard_tauri_adapter(): ClipboardPort {
  return {
    async write_text(text) {
      await navigator.clipboard.writeText(text);
    },
    async write_rich({ html, text }) {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
    },
    async read_rich() {
      const items = await navigator.clipboard.read();
      return {
        html: await read_type(items, "text/html"),
        text: await read_type(items, "text/plain"),
      };
    },
  };
}
