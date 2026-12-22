import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { mount, unmount } from "svelte";
import ImageContextMenu from "../ui/image_context_menu.svelte";
import {
  create_image_context_menu_prose_plugin,
  image_context_menu_plugin_key,
} from "../adapters/image_context_menu_plugin";
import type { EditorExtension } from "./types";

export function create_image_context_menu_extension(
  on_action?: (action_id: string, src: string) => void,
): EditorExtension {
  let menu_container: HTMLElement | null = null;
  let svelte_app: Record<string, unknown> | undefined;

  function show_menu(view: EditorView) {
    if (svelte_app) return;
    if (!menu_container) {
      menu_container = document.createElement("div");
      menu_container.className = "image-context-menu-mount";
      document.body.appendChild(menu_container);
    }
    svelte_app = mount(ImageContextMenu, {
      target: menu_container,
      props: {
        view,
        on_action: (action_id: string, src: string) =>
          on_action?.(action_id, src),
        on_close: () => {
          if (!image_context_menu_plugin_key.getState(view.state)?.open) return;
          view.dispatch(
            view.state.tr.setMeta(image_context_menu_plugin_key, {
              type: "close",
            }),
          );
        },
      },
    });
  }

  function hide_menu() {
    if (!svelte_app) return;
    void unmount(svelte_app);
    svelte_app = undefined;
  }

  const plugin = create_image_context_menu_prose_plugin();

  plugin.spec.view = () => ({
    update(view: EditorView, prev_state: EditorState) {
      const prev = image_context_menu_plugin_key.getState(prev_state);
      const curr = image_context_menu_plugin_key.getState(view.state);
      if (curr?.open && !prev?.open) {
        show_menu(view);
      } else if (!curr?.open && prev?.open) {
        hide_menu();
      }
    },
    destroy() {
      hide_menu();
      menu_container?.remove();
      menu_container = null;
    },
  });

  return { plugins: [plugin] };
}

export { image_context_menu_plugin_key };
