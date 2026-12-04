import type { EditorStore } from "$lib/features/editor";
import type { GitService, GitStore } from "$lib/features/git";
import type { UIStore } from "$lib/app";

export const TIMELINE_LIMIT = 20;

export function create_git_timeline_reactor(
  editor_store: EditorStore,
  git_store: GitStore,
  ui_store: UIStore,
  git_service: GitService,
): () => void {
  return $effect.root(() => {
    const open_note_path = $derived(editor_store.open_note?.meta.path);
    $effect(() => {
      if (!ui_store.explorer_timeline_expanded || !git_store.enabled) {
        return;
      }
      const note_path = open_note_path;
      if (!note_path || git_store.timeline_note_path === note_path) {
        return;
      }
      void git_service.load_timeline(note_path, TIMELINE_LIMIT);
    });
  });
}
