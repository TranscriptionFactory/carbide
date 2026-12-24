import type { EditorStore } from "$lib/features/editor";
import type { EditorService } from "$lib/features/editor";
import type { BufferRestorePolicy } from "$lib/features/editor";
import type { PendingCursorRestore } from "$lib/features/editor";

export function resolve_editor_sync_cursor_offset(
  pending: PendingCursorRestore | null,
): number | undefined {
  if (pending && pending.markdown_cursor_offset >= 0) {
    return pending.markdown_cursor_offset;
  }
  return undefined;
}

export function resolve_editor_sync_scroll_fraction(
  pending: PendingCursorRestore | null,
): number | undefined {
  if (pending && pending.scroll_fraction >= 0) {
    return pending.scroll_fraction;
  }
  return undefined;
}

export function resolve_editor_sync_open(input: {
  open_note_id: string;
  open_note_buffer_id: string;
  last_note_id: string | null;
  last_buffer_id: string | null;
}): boolean {
  return (
    input.open_note_id !== input.last_note_id ||
    input.open_note_buffer_id !== input.last_buffer_id
  );
}

export function resolve_editor_sync_restore_policy(input: {
  open_note_id: string;
  last_note_id: string | null;
}): BufferRestorePolicy {
  if (input.open_note_id !== input.last_note_id) {
    return "reuse_cache";
  }
  return "fresh";
}

function restore_position(
  editor_service: EditorService,
  pending: PendingCursorRestore | null,
) {
  const cursor_offset = resolve_editor_sync_cursor_offset(pending);
  if (cursor_offset !== undefined) {
    editor_service.set_cursor_from_markdown_offset(cursor_offset);
  }
  const scroll_fraction = resolve_editor_sync_scroll_fraction(pending);
  if (scroll_fraction !== undefined) {
    editor_service.set_scroll_fraction(scroll_fraction);
  }
}

export function create_editor_sync_reactor(
  editor_store: EditorStore,
  editor_service: EditorService,
): () => void {
  let last_note_id: string | null = null;
  let last_buffer_id: string | null = null;
  let last_session_rev: number | null = null;

  return $effect.root(() => {
    $effect(() => {
      const open_note = editor_store.open_note;
      const session_rev = editor_store.session_revision;
      const is_new_session = session_rev !== last_session_rev;
      last_session_rev = session_rev;

      if (!open_note) {
        last_note_id = null;
        last_buffer_id = null;
        return;
      }

      if (!editor_service.is_mounted()) {
        last_note_id = open_note.meta.id;
        last_buffer_id = open_note.buffer_id;
        return;
      }

      const previous_note_id = last_note_id;
      const should_open = resolve_editor_sync_open({
        open_note_id: open_note.meta.id,
        open_note_buffer_id: open_note.buffer_id,
        last_note_id: previous_note_id,
        last_buffer_id,
      });

      last_note_id = open_note.meta.id;
      last_buffer_id = open_note.buffer_id;

      const is_source_only =
        editor_store.editor_mode === "source" && !editor_store.split_view;

      if (!should_open) {
        // A new session already shows the note, at its top.
        if (is_new_session && !is_source_only) {
          restore_position(
            editor_service,
            editor_store.consume_pending_cursor_restore(),
          );
        }
        return;
      }

      if (is_source_only) {
        editor_service.set_active_note(open_note);
        editor_store.consume_pending_cursor_restore();
        return;
      }

      const restore_policy = resolve_editor_sync_restore_policy({
        open_note_id: open_note.meta.id,
        last_note_id: previous_note_id,
      });

      const pending = editor_store.consume_pending_cursor_restore();
      const restore_cursor_offset = resolve_editor_sync_cursor_offset(pending);

      editor_service.open_buffer(
        open_note,
        restore_policy,
        restore_cursor_offset,
      );

      restore_position(editor_service, pending);
    });
  });
}
