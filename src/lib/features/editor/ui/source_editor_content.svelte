<script lang="ts">
  import { onMount, onDestroy, untrack } from "svelte";
  import type {
    CursorInfo,
    EditorSelectionSnapshot,
  } from "$lib/shared/types/editor";
  import type { OutlineHeading } from "$lib/features/outline";
  import { extract_headings_from_markdown } from "$lib/features/editor/domain/extract_headings";
  import { IdleTaskScheduler } from "$lib/features/editor/domain/idle_task_scheduler";
  import {
    compute_text_change,
    rebase_unpublished_edit,
    sync_source_editor_markdown,
  } from "$lib/features/editor/domain/source_editor_sync";
  import {
    build_source_editor_background_theme_spec,
    build_source_editor_base_theme_spec,
    build_source_editor_hide_line_numbers_theme_spec,
    build_source_editor_syntax_theme_spec,
    STRIKETHROUGH_TOKEN_CLASS,
  } from "$lib/features/editor/ui/source_editor_theme";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
  import { as_markdown_text } from "$lib/shared/types/ids";

  import type { NoteId } from "$lib/shared/types/ids";
  import type { EditorView } from "@codemirror/view";
  import type { Annotation } from "@codemirror/state";
  import type { Diagnostic } from "$lib/features/diagnostics";

  interface Props {
    initial_markdown: string;
    initial_cursor_offset?: number;
    initial_scroll_fraction?: number;
    show_line_numbers?: boolean;
    on_markdown_change: (markdown: string) => void;
    on_dirty_change: (is_dirty: boolean) => void;
    on_cursor_change: (info: CursorInfo) => void;
    on_selection_change?: (selection: EditorSelectionSnapshot | null) => void;
    on_outline_change?: (headings: OutlineHeading[]) => void;
    on_destroy?: (state: {
      cursor_offset: number;
      scroll_fraction: number;
    }) => void;
  }

  let {
    initial_markdown,
    initial_cursor_offset = 0,
    initial_scroll_fraction = 0,
    show_line_numbers = true,
    on_markdown_change,
    on_dirty_change,
    on_cursor_change,
    on_selection_change,
    on_outline_change,
    on_destroy,
  }: Props = $props();

  const { stores, action_registry, services } = use_app_context();

  let editor_root: HTMLDivElement | undefined = $state();
  let view: EditorView | undefined;
  let view_mounted = $state(false);
  let last_applied_markdown: string | null = null;
  let dispatching_from_store = false;
  let store_timer: ReturnType<typeof setTimeout> | null = null;
  let remote_change_annotations: readonly Annotation<unknown>[] = [];
  const outline_scheduler = new IdleTaskScheduler();
  let destroyed = false;
  let mounted_markdown_change: ((markdown: string) => void) | null = null;
  let tracked_note_id: NoteId | null = stores.editor.open_note?.meta.id ?? null;
  let mounted_note_id: NoteId | undefined;

  function get_content(): string {
    return view?.state.doc.toString() ?? "";
  }

  function compute_cursor_info(): CursorInfo {
    if (!view) {
      return { line: 1, column: 1, total_lines: 1, total_words: 0 };
    }
    const pos = view.state.selection.main.head;
    const line = view.state.doc.lineAt(pos);
    const total_lines = view.state.doc.lines;
    const content = view.state.doc.toString();
    const total_words = content.trim() ? content.trim().split(/\s+/).length : 0;
    return {
      line: line.number,
      column: pos - line.from + 1,
      total_lines,
      total_words,
    };
  }

  function compute_selection_snapshot(): EditorSelectionSnapshot | null {
    if (!view) return null;
    const { from, to } = view.state.selection.main;
    if (from === to) return null;
    return {
      text: view.state.sliceDoc(from, to),
      start: from,
      end: to,
    };
  }

  function queue_store_sync() {
    on_dirty_change(true);
    if (store_timer !== null) clearTimeout(store_timer);
    store_timer = setTimeout(() => {
      on_markdown_change(get_content());
      store_timer = null;
    }, 50);
  }

  function flush_pending_store_sync(): boolean {
    if (store_timer === null) return false;
    clearTimeout(store_timer);
    store_timer = null;
    on_markdown_change(get_content());
    return true;
  }

  function queue_outline_sync(content: string) {
    if (!on_outline_change) return;
    const cb = on_outline_change;
    outline_scheduler.schedule(() => {
      cb(extract_headings_from_markdown(content));
    });
  }

  function restore_cursor_and_scroll() {
    if (!view) return;
    const pending = stores.editor.pending_cursor_restore;
    const cursor_offset = pending?.source_cursor_offset ?? 0;
    if (cursor_offset > 0) {
      const clamped = Math.min(cursor_offset, view.state.doc.length);
      view.dispatch({
        selection: { anchor: clamped },
        scrollIntoView: false,
      });
    } else {
      view.dispatch({
        selection: { anchor: 0 },
        scrollIntoView: false,
      });
    }

    const scroll_fraction = stores.editor.scroll_fraction;
    if (scroll_fraction > 0) {
      let frames = 0;
      const apply = () => {
        if (!view) return;
        const scroller = editor_root?.querySelector(".cm-scroller");
        if (!scroller) return;
        const max_scroll = scroller.scrollHeight - scroller.clientHeight;
        if (max_scroll > 0) {
          scroller.scrollTop = Math.round(scroll_fraction * max_scroll);
        } else if (frames++ < 8) {
          requestAnimationFrame(apply);
        }
      };
      requestAnimationFrame(apply);
    }

    on_cursor_change(compute_cursor_info());
  }

  $effect.pre(() => {
    if (!view_mounted || !view) return;
    const current_note_id = stores.editor.open_note?.meta.id ?? null;
    const is_note_switch = current_note_id !== tracked_note_id;
    if (is_note_switch) {
      tracked_note_id = current_note_id;
      last_applied_markdown = null;

      if (store_timer !== null) {
        clearTimeout(store_timer);
        store_timer = null;
      }

      if (current_note_id) {
        mounted_note_id = current_note_id;
        const captured_id = current_note_id;
        mounted_markdown_change = (md: string) =>
          stores.editor.set_markdown(captured_id, as_markdown_text(md));
      }
    }
    const store_markdown =
      stores.editor.open_note?.markdown ?? initial_markdown;
    const current_content = untrack(() => get_content());
    const next_state = sync_source_editor_markdown({
      content: current_content,
      applied_markdown: last_applied_markdown,
      next_markdown: store_markdown,
    });

    if (next_state.content === current_content) {
      last_applied_markdown = next_state.applied_markdown;
      if (is_note_switch) {
        restore_cursor_and_scroll();
      }
      return;
    }

    const next_content =
      store_timer !== null && last_applied_markdown !== null
        ? rebase_unpublished_edit({
            base: last_applied_markdown,
            local: current_content,
            next: next_state.content,
          })
        : next_state.content;
    last_applied_markdown = next_state.applied_markdown;
    const change = compute_text_change(current_content, next_content);
    if (change) {
      dispatching_from_store = true;
      view.dispatch({
        changes: change,
        annotations: remote_change_annotations,
      });
      dispatching_from_store = false;
    }

    if (is_note_switch) {
      restore_cursor_and_scroll();
    }

    on_selection_change?.(compute_selection_snapshot());
    if (on_outline_change) {
      on_outline_change(extract_headings_from_markdown(next_content));
    }
  });

  let prev_diagnostics: Diagnostic[] = [];

  $effect(() => {
    if (!view_mounted || !view) return;
    const diagnostics = stores.diagnostics.active_diagnostics;
    if (diagnostics === prev_diagnostics) return;
    prev_diagnostics = diagnostics;

    import("$lib/features/lint/editor/cm_lint_source").then(
      ({ update_cm_diagnostics }) => {
        if (!view || destroyed) return;
        update_cm_diagnostics(view, diagnostics, () => {
          void action_registry.execute(ACTION_IDS.lint_fix_all);
        });
      },
    );
  });

  onMount(() => {
    let canceled = false;
    destroyed = false;

    const init = async () => {
      const [
        { EditorView: EV, basicSetup },
        { EditorState },
        { markdown, markdownLanguage },
        { languages },
        lint_ext,
        cm_view_mod,
        cm_state_mod,
        { syntaxHighlighting },
        { classHighlighter, tagHighlighter, tags },
      ] = await Promise.all([
        import("codemirror"),
        import("@codemirror/state"),
        import("@codemirror/lang-markdown"),
        import("@codemirror/language-data"),
        import("$lib/features/lint/editor/cm_lint_source"),
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/language"),
        import("@lezer/highlight"),
      ]);

      if (canceled || !editor_root) return;

      const update_listener = cm_view_mod.EditorView.updateListener.of(
        (update) => {
          if (update.docChanged && !dispatching_from_store) {
            queue_store_sync();
            queue_outline_sync(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            on_cursor_change(compute_cursor_info());
            on_selection_change?.(compute_selection_snapshot());
            stores.editor.set_cursor_offset(update.state.selection.main.head);
          }
        },
      );

      remote_change_annotations = [
        cm_state_mod.Transaction.addToHistory.of(false),
      ];
      const flush_shared_on_focus = EV.domEventHandlers({
        focus: () => {
          services.editor.publish_visual_edit();
          void action_registry.execute(ACTION_IDS.editor_flush_shared_document);
          return false;
        },
      });

      const { keymap: cm_keymap } = cm_view_mod;
      const { indentWithTab } = await import("@codemirror/commands");

      const extensions = [
        basicSetup,
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        ...lint_ext.create_lint_extensions(),
        cm_keymap.of([indentWithTab]),
        update_listener,
        flush_shared_on_focus,
        EV.lineWrapping,
        EV.theme(build_source_editor_base_theme_spec()),
      ];

      if (!show_line_numbers) {
        extensions.push(
          EV.theme(build_source_editor_hide_line_numbers_theme_spec()),
        );
      }

      extensions.push(
        syntaxHighlighting(classHighlighter),
        syntaxHighlighting(
          tagHighlighter([
            { tag: tags.strikethrough, class: STRIKETHROUGH_TOKEN_CLASS },
          ]),
        ),
      );
      extensions.push(EV.theme(build_source_editor_syntax_theme_spec()));
      extensions.push(EV.theme(build_source_editor_background_theme_spec()));

      const editor_service = services.editor;
      if (editor_service.callbacks_have_lsp_hover) {
        const { create_cm_lsp_hover } =
          await import("$lib/features/editor/adapters/cm_lsp_hover");
        extensions.push(
          create_cm_lsp_hover(editor_service, {
            on_hover_result: (result) => stores.lsp.set_hover(result),
            on_link_navigate: (path) =>
              void action_registry.execute(ACTION_IDS.note_open, path),
            on_link_open_url: (url) =>
              void action_registry.execute(ACTION_IDS.shell_open_url, url),
          }),
        );
      }
      if (editor_service.callbacks_have_lsp_completion) {
        const { create_cm_lsp_completion } =
          await import("$lib/features/editor/adapters/cm_lsp_completion");
        extensions.push(create_cm_lsp_completion(editor_service));
      }
      // Source mode intentionally has no [[ / @ / # suggest dropdowns. The
      // visual-mode suggest stack is a ProseMirror plugin and porting its
      // orchestration to CodeMirror duplicates the surface area for cosmetic
      // parity. Phase 5 P5.1 settled on: LSP for code blocks, raw syntax for
      // wiki/tag/at-palette. See private/carbide/plans/2026-05-28_bugs_implementation_plan.md.

      last_applied_markdown = initial_markdown;
      mounted_note_id = stores.editor.open_note?.meta.id;
      const captured_note_id = mounted_note_id;
      mounted_markdown_change = captured_note_id
        ? (md: string) =>
            stores.editor.set_markdown(captured_note_id, as_markdown_text(md))
        : on_markdown_change;

      const captured_cursor_offset = initial_cursor_offset;

      view = new EV({
        doc: initial_markdown,
        extensions,
        parent: editor_root,
      });
      view_mounted = true;

      if (captured_cursor_offset > 0) {
        const clamped = Math.min(captured_cursor_offset, view.state.doc.length);
        view.dispatch({
          selection: { anchor: clamped },
          scrollIntoView: true,
        });
      }

      if (captured_cursor_offset <= 0 && initial_scroll_fraction > 0) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (!view) return;
            const scroller = editor_root?.querySelector(".cm-scroller");
            if (!scroller) return;
            const max_scroll = scroller.scrollHeight - scroller.clientHeight;
            if (max_scroll > 0) {
              scroller.scrollTop = Math.round(
                initial_scroll_fraction * max_scroll,
              );
            }
          });
        });
      }

      view.focus();
      on_cursor_change(compute_cursor_info());
      on_selection_change?.(compute_selection_snapshot());

      if (on_outline_change) {
        on_outline_change(extract_headings_from_markdown(initial_markdown));
      }

      stores.editor.set_source_content_getter(get_content);
      stores.editor.set_source_view_getter(() => view ?? null);
      stores.editor.set_source_pending_flush(flush_pending_store_sync);
    };

    void init();

    return () => {
      canceled = true;
    };
  });

  onDestroy(() => {
    destroyed = true;
    view_mounted = false;
    let cursor_offset = 0;
    let scroll_fraction = 0;

    if (view) {
      cursor_offset = view.state.selection.main.head;
      const scroller = editor_root?.querySelector(".cm-scroller");
      if (scroller && scroller.scrollHeight > scroller.clientHeight) {
        const max_scroll = scroller.scrollHeight - scroller.clientHeight;
        scroll_fraction = max_scroll > 0 ? scroller.scrollTop / max_scroll : 0;
      }
    }

    const unpublished_markdown = store_timer === null ? null : get_content();
    if (store_timer !== null) clearTimeout(store_timer);
    const publish_markdown = mounted_markdown_change ?? on_markdown_change;
    const restore_state = on_destroy;

    stores.editor.clear_source_content_getter();
    stores.editor.clear_source_view_getter();
    stores.editor.clear_source_pending_flush();

    // During a teardown Svelte gives the value that a state had before the
    // change, so a store write from here would put the last note back.
    queueMicrotask(() => {
      if (stores.editor.open_note?.meta.id !== mounted_note_id) return;
      if (unpublished_markdown !== null) publish_markdown(unpublished_markdown);
      restore_state?.({ cursor_offset, scroll_fraction });
    });

    outline_scheduler.dispose();
    view?.destroy();
    view = undefined;
  });

  $effect(() => {
    if (!view) return;
    const enabled = stores.ui.editor_settings.editor_spellcheck;
    const content_el = view.contentDOM;
    content_el.setAttribute("spellcheck", String(enabled));
  });
</script>

<div class="SourceEditor" bind:this={editor_root}></div>

<style>
  .SourceEditor {
    flex: 1;
    overflow: hidden;
    min-width: 0;
    background: transparent;
    height: 100%;
  }
</style>
