import { Plugin, PluginKey } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";

export type ToolbarConfig = {
  toolbar_visibility: ToolbarVisibility;
};

export const formatting_toolbar_plugin_key = new PluginKey(
  "formatting-toolbar",
);

export function create_formatting_toolbar_prose_plugin(
  config: ToolbarConfig,
  on_sticky_mount: (view: EditorView) => void,
  on_sticky_unmount: () => void,
): Plugin {
  let sticky_mounted = false;

  function follow_setting(view: EditorView) {
    const is_wanted = config.toolbar_visibility === "always_show";
    if (is_wanted === sticky_mounted) return;
    sticky_mounted = is_wanted;
    if (is_wanted) on_sticky_mount(view);
    else on_sticky_unmount();
  }

  return new Plugin({
    key: formatting_toolbar_plugin_key,
    view(editor_view) {
      follow_setting(editor_view);
      return {
        update: follow_setting,
        destroy() {
          if (sticky_mounted) {
            on_sticky_unmount();
            sticky_mounted = false;
          }
        },
      };
    },
  });
}
