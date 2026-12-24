import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { EditorState, Transaction } from "prosemirror-state";
import { DOMSerializer } from "prosemirror-model";
import type { Heading } from "mdast";
import type { Node as ProseNode } from "prosemirror-model";
import type { EditorView, NodeView } from "prosemirror-view";
import { FileText, ExternalLink, ChevronRight, Pencil } from "lucide-static";
import type { VaultFsEvent } from "$lib/features/watcher";
import { create_logger } from "$lib/shared/utils/logger";
import { format_wiki_embed_options } from "./file_embed_plugin";
import { parse_processor } from "./remark_plugins/remark_processor";
import { create_resize_handle, type ResizeHandle } from "./resize_handle";

const log = create_logger("note_embed_view");

export type NoteEmbedCallbacks = {
  on_open_note: (path: string, fragment?: string) => void;
  read_note: (note_path: string) => Promise<string | null>;
  parse_markdown: (markdown: string) => ProseNode;
  subscribe_to_changes: (handler: (event: VaultFsEvent) => void) => () => void;
};

export function embed_src_matches_path(
  src: string,
  note_path: string,
): boolean {
  const norm = (s: string) => s.replace(/\.md$/i, "").toLowerCase();
  const src_norm = norm(src);
  const path_norm = norm(note_path);
  return path_norm === src_norm || path_norm.endsWith(`/${src_norm}`);
}

function heading_source_text(markdown: string, heading: Heading): string {
  const start = heading.children[0]?.position?.start.offset ?? 0;
  const end = heading.children.at(-1)?.position?.end.offset ?? 0;
  return markdown.slice(start, end);
}

export function extract_heading_section(
  markdown: string,
  heading_name: string,
): string {
  const heading_lower = heading_name.toLowerCase();
  const headings = parse_processor
    .parse(markdown)
    .children.filter((node) => node.type === "heading");
  const start_idx = headings.findIndex((heading) => {
    const source = heading_source_text(markdown, heading).toLowerCase();
    return (
      source === heading_lower ||
      source.replace(/[\s#]+$/, "") === heading_lower
    );
  });
  const start = headings[start_idx];
  if (!start) return "";

  const end = headings
    .slice(start_idx + 1)
    .find((heading) => heading.depth <= start.depth);
  return markdown.slice(
    start.position?.start.offset,
    end?.position?.start.offset,
  );
}

export function build_embed_edit_transaction(
  state: EditorState,
  pos: number,
  node: ProseNode,
): Transaction | null {
  const display_src =
    (node.attrs["display_src"] as string) ||
    ((node.attrs["src"] as string) || "").replace(/\.md$/i, "");
  // Drop the closing `]]` so the appendTransaction in note_embed_plugin
  // does not immediately re-render the embed. The user closes the syntax
  // (typing `]]` or accepting a wiki_suggest entry) when their edit is
  // complete; that re-triggers the embed conversion.
  const options = format_wiki_embed_options(
    Boolean(node.attrs["collapsed"]),
    node.attrs["height"] as number | null,
  );
  const edit_text = `![[${display_src}${options}`;
  const para_type = state.schema.nodes["paragraph"];
  if (!para_type) return null;
  const text_node = state.schema.text(edit_text);
  const para_node = para_type.create(null, text_node);
  const tr = state.tr.replaceWith(pos, pos + node.nodeSize, para_node);
  const caret = pos + 1 + edit_text.length;
  tr.setSelection(TextSelection.create(tr.doc, caret));
  return tr;
}

function extract_block_by_id(markdown: string, block_id: string): string {
  const lines = markdown.split("\n");
  const suffix = `^${block_id}`;
  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (trimmed.endsWith(suffix)) {
      return trimmed.slice(0, trimmed.length - suffix.length).trimEnd();
    }
  }
  return "";
}

const MIN_NOTE_EMBED_HEIGHT = 60;
const TARGET_ATTRS = ["src", "fragment", "display_src"] as const;

function apply_note_embed_height(content: HTMLElement, height: unknown): void {
  if (typeof height === "number") {
    content.style.height = `${String(height)}px`;
    content.style.overflowY = "auto";
    content.style.overscrollBehavior = "contain";
  } else {
    content.style.removeProperty("height");
    content.style.removeProperty("overflow-y");
    content.style.removeProperty("overscroll-behavior");
  }
}

class NoteEmbedView implements NodeView {
  dom: HTMLElement;
  private _destroyed = false;
  private _content_el: HTMLElement;
  private _unsubscribe: (() => void) | null = null;
  private _src: string;
  private _fragment: string | null;
  private _callbacks: NoteEmbedCallbacks;
  private node: ProseNode;
  private view: EditorView;
  private get_pos: () => number | undefined;
  private collapse_btn: HTMLButtonElement;
  private on_collapse: (e: MouseEvent) => void;
  private edit_btn: HTMLButtonElement;
  private on_edit: (e: MouseEvent) => void;
  private resize_handle: ResizeHandle;

  constructor(
    node: ProseNode,
    view: EditorView,
    get_pos: () => number | undefined,
    callbacks: NoteEmbedCallbacks,
  ) {
    this.node = node;
    this.view = view;
    this.get_pos = get_pos;
    this._src = node.attrs["src"] as string;
    this._fragment = node.attrs["fragment"] as string | null;
    const display_src = node.attrs["display_src"] as string;
    this._callbacks = callbacks;

    const display_name = display_src || this._src.replace(/\.md$/i, "");

    this.dom = document.createElement("div");
    this.dom.className = "note-embed";
    this.dom.contentEditable = "false";
    this.dom.dataset["collapsed"] = String(node.attrs["collapsed"]);

    const toolbar = document.createElement("div");
    toolbar.className = "note-embed__toolbar";

    const icon_el = document.createElement("span");
    icon_el.className = "note-embed__icon";
    icon_el.innerHTML = FileText;
    toolbar.appendChild(icon_el);

    const name_el = document.createElement("span");
    name_el.className = "note-embed__name";
    name_el.textContent = display_name;
    toolbar.appendChild(name_el);

    this.collapse_btn = document.createElement("button");
    this.collapse_btn.className = "note-embed__collapse";
    this.collapse_btn.title = "Toggle preview";
    this.collapse_btn.innerHTML = ChevronRight;
    this.on_collapse = (e: MouseEvent) => {
      e.preventDefault();
      const pos = this.get_pos();
      if (pos == null) return;
      this.view.dispatch(
        this.view.state.tr
          .setNodeMarkup(pos, null, {
            ...this.node.attrs,
            collapsed: !this.node.attrs["collapsed"],
          })
          .setMeta("addToHistory", false),
      );
    };
    this.collapse_btn.addEventListener("click", this.on_collapse);
    toolbar.appendChild(this.collapse_btn);

    this.edit_btn = document.createElement("button");
    this.edit_btn.className = "note-embed__edit";
    this.edit_btn.title = "Edit embed target";
    this.edit_btn.innerHTML = Pencil;
    this.on_edit = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.start_edit_in_place();
    };
    this.edit_btn.addEventListener("click", this.on_edit);
    toolbar.appendChild(this.edit_btn);

    const open_btn = document.createElement("button");
    open_btn.className = "note-embed__open";
    open_btn.title = "Open in tab";
    open_btn.innerHTML = ExternalLink;
    open_btn.addEventListener("click", (e) => {
      e.stopPropagation();
      callbacks.on_open_note(this._src, this._fragment ?? undefined);
    });
    toolbar.appendChild(open_btn);

    this.dom.appendChild(toolbar);

    this._content_el = document.createElement("div");
    this._content_el.className = "note-embed__content";
    this._content_el.contentEditable = "false";
    this.dom.appendChild(this._content_el);
    apply_note_embed_height(this._content_el, node.attrs["height"]);

    this.resize_handle = create_resize_handle(
      this._content_el,
      "y",
      (height) => {
        this.commit_height(height);
      },
      {
        class_name: "embed-resize-handle",
        min_size: MIN_NOTE_EMBED_HEIGHT,
        apply: (height) => {
          apply_note_embed_height(this._content_el, height);
        },
      },
    );
    this.dom.appendChild(this.resize_handle.el);

    void this._render_content();

    this._unsubscribe = callbacks.subscribe_to_changes((event) => {
      if (this._destroyed) return;
      if (
        (event.type === "note_changed_externally" ||
          event.type === "note_added" ||
          event.type === "note_removed") &&
        embed_src_matches_path(this._src, event.note_path)
      ) {
        void this._render_content();
      }
    });
  }

  update(updated: ProseNode): boolean {
    if (updated.type.name !== "note_embed") return false;
    const shows_same_target = TARGET_ATTRS.every(
      (name) => updated.attrs[name] === this.node.attrs[name],
    );
    if (!shows_same_target) return false;
    this.node = updated;
    this.dom.dataset["collapsed"] = String(updated.attrs["collapsed"]);
    apply_note_embed_height(this._content_el, updated.attrs["height"]);
    return true;
  }

  private commit_height(height: number | null): void {
    const pos = this.get_pos();
    if (pos == null) return;
    this.view.dispatch(
      this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        height,
      }),
    );
  }

  private start_edit_in_place(): void {
    const pos = this.get_pos();
    if (pos == null) return;
    const tr = build_embed_edit_transaction(this.view.state, pos, this.node);
    if (!tr) return;
    this.view.dispatch(tr);
    this.view.focus();
  }

  private async _render_content(): Promise<void> {
    try {
      const markdown = await this._callbacks.read_note(this._src);
      if (this._destroyed) return;

      if (markdown === null) {
        this._content_el.textContent = "Note not found";
        return;
      }

      let content_md = markdown;
      if (this._fragment) {
        if (this._fragment.startsWith("^")) {
          content_md = extract_block_by_id(markdown, this._fragment.slice(1));
        } else {
          content_md = extract_heading_section(markdown, this._fragment);
        }
      }

      if (!content_md) {
        this._content_el.textContent = this._fragment
          ? `Fragment "${this._fragment}" not found`
          : "Empty note";
        return;
      }

      const doc = this._callbacks.parse_markdown(content_md);
      const serializer = DOMSerializer.fromSchema(doc.type.schema);
      const fragment = serializer.serializeFragment(doc.content);

      this._content_el.innerHTML = "";
      this._content_el.appendChild(fragment);
    } catch (error: unknown) {
      log.error("Failed to render note embed", { error });
      if (!this._destroyed) {
        this._content_el.textContent = "Failed to load note";
      }
    }
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return false;
    return (
      target.closest("button") !== null ||
      target.closest("a") !== null ||
      target.closest(".embed-resize-handle") !== null
    );
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this._destroyed = true;
    this.resize_handle.cancel();
    this.collapse_btn.removeEventListener("click", this.on_collapse);
    this.edit_btn.removeEventListener("click", this.on_edit);
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  }
}

export function create_note_embed_view_plugin(
  callbacks: NoteEmbedCallbacks,
): Plugin {
  return new Plugin({
    key: new PluginKey("note-embed-view"),
    props: {
      nodeViews: {
        note_embed: (node, view, get_pos) =>
          new NoteEmbedView(node, view, get_pos, callbacks),
      },
    },
  });
}
