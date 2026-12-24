import { Plugin, PluginKey } from "prosemirror-state";
import { get } from "node-emoji";
import { inline_text } from "./inline_text";

const SHORTCODE_REGEX = /^[a-zA-Z0-9_+-]+$/;

export function extract_emoji_shortcode(
  text: string,
  to: number,
): { shortcode: string; from: number } | null {
  const before = text.slice(0, to);
  if (!before.endsWith(":")) return null;

  const inner = before.slice(0, -1);
  const colon_idx = inner.lastIndexOf(":");
  if (colon_idx === -1) return null;

  const shortcode = inner.slice(colon_idx + 1);
  if (!shortcode || !SHORTCODE_REGEX.test(shortcode)) return null;

  return { shortcode, from: colon_idx };
}

export const emoji_plugin_key = new PluginKey("emoji-shortcode");

export function create_emoji_prose_plugin(): Plugin {
  return new Plugin({
    key: emoji_plugin_key,
    props: {
      handleTextInput(view, from, to, text) {
        if (text !== ":") return false;

        const { state } = view;
        const $from = state.doc.resolve(from);
        const marks = state.storedMarks ?? $from.marks();

        if ($from.parent.type.name === "code_block") return false;
        if (
          marks.some(
            (m) => m.type.name === "code_inline" || m.type.name === "code",
          )
        )
          return false;

        const text_before = inline_text($from.parent, $from.parentOffset);

        const match = extract_emoji_shortcode(
          text_before + ":",
          text_before.length + 1,
        );
        if (!match) return false;

        const emoji = get(match.shortcode);
        if (!emoji) return false;

        const parent_start = $from.start();
        const replace_from = parent_start + match.from;
        const replace_to = to;
        const tr = state.tr.replaceWith(
          replace_from,
          replace_to,
          state.schema.text(emoji, marks),
        );
        view.dispatch(tr);
        return true;
      },
    },
  });
}
