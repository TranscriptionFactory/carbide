import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { LintService } from "$lib/features/lint/application/lint_service";
import type { LintStore } from "$lib/features/lint/state/lint_store.svelte";
import type { EditorStore, EditorService } from "$lib/features/editor";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { DiagnosticsStore } from "$lib/features/diagnostics";
import { apply_lint_text_edits } from "$lib/features/lint/domain/apply_text_edits";
import { toast } from "$lib/shared/ui/toast";

export function register_lint_actions(input: {
  registry: ActionRegistry;
  lint_service: LintService;
  lint_store: LintStore;
  editor_store: EditorStore;
  editor_service: EditorService;
  ui_store: UIStore;
  diagnostics_store: DiagnosticsStore;
}): void {
  const {
    registry,
    lint_service,
    lint_store,
    editor_store,
    editor_service,
    ui_store,
    diagnostics_store,
  } = input;

  // Text typed while the linter runs wins over its result.
  async function rewrite_open_note(
    verb: string,
    rewrite: (path: string, markdown: string) => Promise<string | null>,
  ) {
    if (!diagnostics_store.active_file_path) return;
    const note = editor_store.open_note;
    const markdown = editor_service.get_live_markdown();
    if (!note || markdown === null) return;

    const rewritten = await rewrite(note.meta.path, markdown);
    if (rewritten === null || rewritten === markdown) return;

    const is_same_note = editor_store.open_note?.meta.id === note.meta.id;
    if (!is_same_note || editor_service.get_live_markdown() !== markdown) {
      toast.info(`${note.meta.name} changed, so it was not ${verb}`);
      return;
    }
    editor_service.replace_markdown_undoable(rewritten);
  }

  registry.register({
    id: ACTION_IDS.lint_format_file,
    label: "Format File",
    shortcut: "CmdOrCtrl+Shift+F",
    when: () => lint_store.is_running,
    execute: () =>
      rewrite_open_note("formatted", async (path, markdown) => {
        const formatter = ui_store.editor_settings.lint_formatter;
        const edits = await lint_service.format_file(path, markdown, formatter);
        return apply_lint_text_edits(markdown, edits);
      }),
  });

  registry.register({
    id: ACTION_IDS.lint_format_vault,
    label: "Format All Files",
    when: () => lint_store.is_running,
    execute: () => {
      void lint_service.format_vault();
    },
  });

  registry.register({
    id: ACTION_IDS.lint_fix_all,
    label: "Fix All Lint Issues",
    when: () => lint_store.is_running,
    execute: async () => {
      // The fixes apply to the file, so unsaved text would be lost.
      editor_service.flush();
      if (editor_store.open_note?.is_dirty) {
        toast.info("Save the note first, then fix its lint issues");
        return;
      }
      await rewrite_open_note("fixed", (path) => lint_service.fix_all(path));
    },
  });

  registry.register({
    id: ACTION_IDS.lint_check_vault,
    label: "Lint All Files",
    execute: () => {
      void lint_service.check_vault();
    },
  });

  registry.register({
    id: ACTION_IDS.lint_toggle_problems,
    label: "Toggle Problems Panel",
    shortcut: "CmdOrCtrl+Shift+M",
    execute: () => {
      ui_store.toggle_view("problems");
    },
  });

  registry.register({
    id: ACTION_IDS.lint_next_diagnostic,
    label: "Next Diagnostic",
    shortcut: "F8",
    when: () =>
      lint_store.is_running && diagnostics_store.active_diagnostics.length > 0,
    execute: () => {
      ui_store.show_view("problems");
    },
  });

  registry.register({
    id: ACTION_IDS.lint_prev_diagnostic,
    label: "Previous Diagnostic",
    shortcut: "Shift+F8",
    when: () =>
      lint_store.is_running && diagnostics_store.active_diagnostics.length > 0,
    execute: () => {
      ui_store.show_view("problems");
    },
  });
}
