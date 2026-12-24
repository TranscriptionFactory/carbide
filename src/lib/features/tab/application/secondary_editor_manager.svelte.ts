import { EditorService, EditorStore } from "$lib/features/editor";
import type { EditorPort, EditorServiceCallbacks } from "$lib/features/editor";
import { OutlineStore } from "$lib/features/outline";
import type { VaultStore } from "$lib/features/vault";
import type { OpStore } from "$lib/app";
import type { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { NoteId, NotePath } from "$lib/shared/types/ids";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("secondary_editor_manager");

export type NotePlace = {
  fragment?: string | null | undefined;
  line?: number | undefined;
};

export class SecondaryEditorManager {
  private editor: EditorService | null = null;
  private store = $state.raw<EditorStore | null>(null);

  private toolbar_visibility: ToolbarVisibility | null = null;
  private pending_place: { note_path: NotePath; place: NotePlace } | null =
    null;

  constructor(
    private readonly editor_port: EditorPort,
    private readonly vault_store: VaultStore,
    private readonly op_store: OpStore,
    private readonly tab_store: TabStore,
    private readonly callbacks: EditorServiceCallbacks,
  ) {}

  get_editor(): EditorService | null {
    return this.editor;
  }

  get_editor_store(): EditorStore | null {
    return this.store;
  }

  get_open_note(): OpenNoteState | null {
    return this.store?.open_note ?? null;
  }

  is_active(): boolean {
    return this.tab_store.is_split;
  }

  get_active_pane() {
    return this.tab_store.active_pane;
  }

  async mount(note: OpenNoteState, root: HTMLDivElement): Promise<void> {
    if (this.pending_place?.note_path !== note.meta.path) {
      this.pending_place = null;
    }
    if (!this.editor) {
      log.info("Mounting secondary editor", { note_id: note.meta.id });
      this.store = new EditorStore();
      this.editor = new EditorService(
        this.editor_port,
        this.vault_store,
        this.store,
        this.op_store,
        this.callbacks,
        undefined,
        new OutlineStore(),
      );
      if (this.toolbar_visibility) {
        this.editor.set_toolbar_visibility(this.toolbar_visibility);
      }
      this.store.set_open_note(note);
      await this.editor.mount({ root, note });
      this.apply_pending_place();
      return;
    }

    if (this.shows_same_or_newer(note)) return;

    log.info("Switching secondary editor note", { note_id: note.meta.id });
    this.store?.set_open_note(note);
    await this.editor.mount({ root, note });
    this.apply_pending_place();
  }

  set_toolbar_visibility(mode: ToolbarVisibility): void {
    this.toolbar_visibility = mode;
    this.editor?.set_toolbar_visibility(mode);
  }

  /** Waits for the note when the pane does not show it yet. */
  scroll_to_place(note_path: NotePath, place: NotePlace): void {
    this.pending_place = { note_path, place };
    this.apply_pending_place();
  }

  private apply_pending_place(): void {
    const pending = this.pending_place;
    if (!pending || !this.editor?.is_mounted()) return;
    if (this.store?.open_note?.meta.path !== pending.note_path) return;
    this.pending_place = null;
    const { fragment, line } = pending.place;
    if (fragment) this.editor.scroll_to_heading_fragment(fragment);
    if (line !== undefined) this.editor.scroll_to_line(line);
  }

  // A newer copy of the same note is a reload from disk; anything else with
  // the same path is the buffer the pane already shows.
  private shows_same_or_newer(note: OpenNoteState): boolean {
    const current = this.store?.open_note;
    if (current?.meta.path !== note.meta.path) return false;
    return note.meta.mtime_ms <= current.meta.mtime_ms;
  }

  unmount(): void {
    if (this.editor) {
      this.editor.unmount();
      this.editor = null;
    }
    this.store = null;
    this.pending_place = null;
  }

  propagate_mtime(note_id: NoteId, new_mtime: number): void {
    if (!this.store) return;
    const note = this.store.open_note;
    if (!note || note.meta.id !== note_id) return;
    this.store.update_mtime(note_id, new_mtime);
  }

  destroy(): void {
    this.unmount();
  }
}
