import type { Node as ProseNode, ResolvedPos } from "prosemirror-model";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";

export type ImageContextMenuState = {
  open: boolean;
  pos: number;
  clientX: number;
  clientY: number;
  src: string;
  alt: string;
  width: string;
  isLocal: boolean;
};

const INITIAL_STATE: ImageContextMenuState = {
  open: false,
  pos: -1,
  clientX: 0,
  clientY: 0,
  src: "",
  alt: "",
  width: "",
  isLocal: false,
};

export const image_context_menu_plugin_key =
  new PluginKey<ImageContextMenuState>("image-context-menu");

export function image_pos_from_resolved(resolved: ResolvedPos): number {
  let image_pos = resolved.pos;
  for (let d = resolved.depth; d >= 1; d--) {
    if (is_image(resolved.node(d))) {
      image_pos = resolved.before(d);
      break;
    }
  }
  return image_pos;
}

function is_image(node: ProseNode | null): node is ProseNode {
  return node?.type.name === "image-block" || node?.type.name === "image";
}

// `pos` is the position after the image for a click on its right half, and
// `inside` is the image itself.
function image_at(
  doc: ProseNode,
  coords: { pos: number; inside: number },
): { pos: number; node: ProseNode } | null {
  const inside_node = coords.inside < 0 ? null : doc.nodeAt(coords.inside);
  if (is_image(inside_node)) return { pos: coords.inside, node: inside_node };
  const pos = image_pos_from_resolved(doc.resolve(coords.pos));
  const node = doc.nodeAt(pos);
  return is_image(node) ? { pos, node } : null;
}

function follow_image(
  prev: ImageContextMenuState,
  tr: Transaction,
): ImageContextMenuState {
  if (!prev.open || !tr.docChanged) return prev;
  const pos = tr.mapping.map(prev.pos);
  const node = tr.doc.nodeAt(pos);
  const is_same_image = is_image(node) && node.attrs["src"] === prev.src;
  return is_same_image ? { ...prev, pos } : { ...INITIAL_STATE };
}

export function create_image_context_menu_prose_plugin(): Plugin {
  return new Plugin({
    key: image_context_menu_plugin_key,
    state: {
      init(): ImageContextMenuState {
        return { ...INITIAL_STATE };
      },
      apply(tr, prev): ImageContextMenuState {
        const meta = tr.getMeta(image_context_menu_plugin_key);
        if (!meta) return follow_image(prev, tr);
        if (meta.type === "open") {
          return {
            open: true,
            pos: meta.pos,
            clientX: meta.clientX,
            clientY: meta.clientY,
            src: meta.src,
            alt: meta.alt,
            width: meta.width,
            isLocal: meta.isLocal,
          };
        }
        if (meta.type === "close") {
          return { ...INITIAL_STATE };
        }
        return prev;
      },
    },
    props: {
      handleDOMEvents: {
        contextmenu(view, event) {
          const target = event.target;
          if (!(target instanceof HTMLImageElement)) return false;

          const image_block = target.closest(".milkdown-image-block");
          if (!image_block) {
            const inline_image = target.closest(
              ".ProseMirror img:not(.milkdown-image-block img)",
            );
            if (!inline_image) return false;
          }

          const posAtCoords = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          });
          if (!posAtCoords) return false;

          const image = image_at(view.state.doc, posAtCoords);
          if (!image) return false;
          const { pos, node } = image;

          const src = String(node.attrs["src"] || "");
          const alt = String(node.attrs["alt"] || node.attrs["caption"] || "");
          const width =
            typeof node.attrs["width"] === "string" ? node.attrs["width"] : "";
          const isLocal = !/^[a-z][a-z0-9+.-]*:/i.test(src);

          const tr = view.state.tr.setMeta(image_context_menu_plugin_key, {
            type: "open",
            pos,
            clientX: event.clientX,
            clientY: event.clientY,
            src,
            alt,
            width,
            isLocal,
          });
          view.dispatch(tr);

          event.preventDefault();
          event.stopPropagation();
          return true;
        },
        mousedown(view) {
          const state = image_context_menu_plugin_key.getState(view.state);
          if (state?.open) {
            const tr = view.state.tr.setMeta(image_context_menu_plugin_key, {
              type: "close",
            });
            view.dispatch(tr);
          }
          return false;
        },
      },
    },
  });
}
