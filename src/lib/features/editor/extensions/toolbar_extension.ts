import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { mount, unmount } from "svelte";
import FormattingToolbar from "../ui/formatting_toolbar.svelte";
import LinkPopover from "../ui/link_popover.svelte";
import {
  create_formatting_toolbar_prose_plugin,
  formatting_toolbar_plugin_key,
  type ToolbarConfig,
} from "../adapters/formatting_toolbar_plugin";
import {
  type FormattingCommand,
  link_selection_state,
  toggle_format,
  pick_image_payload,
} from "../adapters/formatting_toolbar_commands";
import type { PastedImagePayload } from "$lib/shared/types/editor";
import type { EditorExtension } from "./types";

type ToolbarExtension = EditorExtension & {
  edit_link: (view: EditorView) => boolean;
};

export function create_toolbar_extension(
  config: ToolbarConfig = { toolbar_visibility: "always_show" },
  on_image_payload?: (payload: PastedImagePayload) => void,
  get_hotkey_label?: (action_id: string) => string | null,
): ToolbarExtension {
  let toolbar_container: HTMLElement | null = null;
  let toolbar_view: EditorView | null = null;
  let svelte_app: { toggle_link_popover: () => void } | undefined;
  let link_popover: Record<string, unknown> | undefined;
  let state_version = 0;

  function get_view(): EditorView | null {
    return toolbar_view;
  }

  function get_state_version(): number {
    return state_version;
  }

  function ensure_container(): HTMLElement {
    if (!toolbar_container) {
      toolbar_container = document.createElement("div");
      toolbar_container.className = "formatting-toolbar-mount";
      toolbar_container.style.display = "none";
    }
    return toolbar_container;
  }

  function mount_toolbar() {
    if (svelte_app) return;
    const container = ensure_container();
    container.style.display = "";
    svelte_app = mount(FormattingToolbar, {
      target: container,
      props: {
        get_view,
        get_state_version,
        get_hotkey_label: get_hotkey_label ?? (() => null),
        on_command: (command: FormattingCommand) => {
          const view = get_view();
          if (!view) return;
          toggle_format(command, view);
          view.focus();
        },
        ...(on_image_payload
          ? {
              on_image_pick: async () => {
                const payload = await pick_image_payload();
                if (payload) on_image_payload(payload);
              },
            }
          : {}),
      },
    });
  }

  function hide_toolbar() {
    if (svelte_app) {
      void unmount(svelte_app);
      svelte_app = undefined;
    }
    if (toolbar_container) {
      toolbar_container.style.display = "none";
    }
    toolbar_view = null;
  }

  function place_sticky_container(view: EditorView): HTMLElement {
    const container = ensure_container();
    container.classList.add("formatting-toolbar-mount--sticky");
    container.style.position = "sticky";
    container.style.top = "0";
    container.style.zIndex = "10";
    container.style.display = "";
    const parent = view.dom.parentElement;
    if (parent) parent.insertBefore(container, parent.firstChild);
    return container;
  }

  function mount_sticky(view: EditorView) {
    close_link_popover();
    place_sticky_container(view);
    mount_toolbar();
  }

  function open_link_popover(view: EditorView) {
    link_popover = mount(LinkPopover, {
      target: place_sticky_container(view),
      props: {
        view,
        on_close: () => {
          close_link_popover();
          view.focus();
        },
      },
    });
  }

  function close_link_popover() {
    if (!link_popover) return;
    void unmount(link_popover);
    link_popover = undefined;
    reset_sticky_container();
  }

  function edit_link(view: EditorView): boolean {
    if (!link_selection_state(view).can_edit) return false;
    if (svelte_app) svelte_app.toggle_link_popover();
    else if (link_popover) close_link_popover();
    else open_link_popover(view);
    return true;
  }

  function unmount_sticky() {
    hide_toolbar();
    reset_sticky_container();
  }

  function reset_sticky_container() {
    if (toolbar_container) {
      toolbar_container.classList.remove("formatting-toolbar-mount--sticky");
      toolbar_container.style.position = "";
      toolbar_container.style.top = "";
      toolbar_container.style.zIndex = "";
      toolbar_container.style.display = "none";
    }
  }

  const plugin = create_formatting_toolbar_prose_plugin(
    config,
    (view) => mount_sticky(view),
    () => unmount_sticky(),
  );

  const original_view = plugin.spec.view;
  plugin.spec.view = function plugin_view(prose_view: EditorView) {
    toolbar_view = prose_view;
    const inner = original_view?.(prose_view);
    if (!inner) return {};

    const original_update = inner.update;
    return {
      update(view: EditorView, prev_state: EditorState) {
        toolbar_view = view;
        state_version++;
        original_update?.(view, prev_state);
      },
      destroy() {
        close_link_popover();
        hide_toolbar();
        if (toolbar_container) {
          toolbar_container.remove();
          toolbar_container = null;
        }
        inner.destroy?.();
      },
    };
  };

  return { plugins: [plugin], edit_link };
}

export { formatting_toolbar_plugin_key };
export type { ToolbarConfig } from "../adapters/formatting_toolbar_plugin";
