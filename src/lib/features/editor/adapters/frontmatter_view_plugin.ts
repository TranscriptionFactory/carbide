import type { EditorView, NodeView } from "prosemirror-view";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "prosemirror-state";
import type { Node as ProseNode } from "prosemirror-model";
import { mount, unmount } from "svelte";
import { FrontmatterInlineWidget } from "$lib/features/metadata";
import type { MetadataStore } from "$lib/features/metadata";
import { SKIP_FRONTMATTER_GUARD } from "./frontmatter_guard_plugin";

export type FrontmatterWidgetConfig = {
  metadata_store: MetadataStore | null;
  is_enabled: () => boolean;
  on_update: (key: string, value: string) => void;
  on_add: (key: string, value: string) => void;
  on_remove: (key: string) => void;
  on_load_suggestions: () => void;
};

type FrontmatterViewState = {
  just_inserted: boolean;
  is_enabled: () => boolean;
};

const frontmatter_view_key = new PluginKey<FrontmatterViewState>(
  "frontmatter-view",
);

export function mark_frontmatter_inserted(tr: Transaction): Transaction {
  return tr.setMeta(frontmatter_view_key, true);
}

export function are_inline_properties_shown(state: EditorState): boolean {
  return frontmatter_view_key.getState(state)?.is_enabled() ?? true;
}

function is_empty_frontmatter(node: ProseNode): boolean {
  return node.type.name === "frontmatter" && node.textContent.trim() === "";
}

function remove_empty_frontmatter(view: EditorView): void {
  const node = view.state.doc.firstChild;
  if (node && is_empty_frontmatter(node)) {
    view.dispatch(
      view.state.tr
        .delete(0, node.nodeSize)
        .setMeta(SKIP_FRONTMATTER_GUARD, true),
    );
  }
  view.focus();
}

class FrontmatterNodeView implements NodeView {
  dom: HTMLElement;
  private widget: { set_block_empty: (empty: boolean) => void };

  constructor(
    node: ProseNode,
    view: EditorView,
    config: FrontmatterWidgetConfig,
  ) {
    const just_inserted =
      frontmatter_view_key.getState(view.state)?.just_inserted ?? false;
    this.dom = document.createElement("div");
    this.dom.dataset["type"] = "frontmatter";
    this.widget = mount(FrontmatterInlineWidget, {
      target: this.dom,
      props: {
        ...config,
        start_adding: just_inserted,
        start_empty: is_empty_frontmatter(node),
        on_cancel_add: () => {
          if (just_inserted) remove_empty_frontmatter(view);
        },
      },
    });
  }

  update(node: ProseNode): boolean {
    if (node.type.name !== "frontmatter") return false;
    this.widget.set_block_empty(is_empty_frontmatter(node));
    return true;
  }

  destroy() {
    void unmount(this.widget);
  }

  stopEvent(): boolean {
    return true;
  }

  ignoreMutation() {
    return true;
  }
}

export function create_frontmatter_view_plugin(
  config: FrontmatterWidgetConfig,
): Plugin {
  const init = (): FrontmatterViewState => ({
    just_inserted: false,
    is_enabled: () => config.is_enabled(),
  });

  return new Plugin<FrontmatterViewState>({
    key: frontmatter_view_key,
    state: {
      init,
      apply(tr, previous) {
        if (tr.getMeta(frontmatter_view_key) === true) {
          return { ...previous, just_inserted: true };
        }
        if (!previous.just_inserted || tr.getMeta("appendedTransaction")) {
          return previous;
        }
        return init();
      },
    },
    props: {
      nodeViews: {
        frontmatter: (node, view) =>
          new FrontmatterNodeView(node, view, config),
      },
    },
  });
}
