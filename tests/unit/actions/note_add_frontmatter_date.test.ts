import { describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";
import { as_markdown_text } from "$lib/shared/types/ids";
import { TEST_TIME_ZONES, use_time_zone } from "../helpers/time_zone";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
    dismiss: vi.fn(),
  },
}));

function create_harness() {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };

  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());

  const editor = {
    get_live_markdown: () => stores.editor.open_note?.markdown ?? null,
    replace_markdown_undoable: (markdown: string) => {
      const note = stores.editor.open_note;
      if (note) {
        stores.editor.set_markdown(note.meta.id, as_markdown_text(markdown));
      }
    },
  };

  const services = {
    reference: {},
    vault: {},
    note: {},
    folder: {},
    settings: {},
    search: {},
    editor,
    clipboard: {},
    shell: {},
    tab: {},
    git: {},
    hotkey: {},
    theme: {},
  };

  register_note_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });

  return { registry, stores };
}

describe.each(TEST_TIME_ZONES)("Add Frontmatter in %s", (time_zone) => {
  use_time_zone(time_zone);

  it.each([
    [0, 5],
    [23, 55],
  ])(
    "a note changed at %i:%i gets the local day of the change",
    async (hour, minute) => {
      const { registry, stores } = create_harness();
      const note = {
        ...create_test_note("alpha", "alpha"),
        mtime_ms: new Date(2026, 11, 22, hour, minute).getTime(),
      };
      stores.editor.set_open_note(create_open_note_state(note, "the claim"));

      await registry.execute(ACTION_IDS.note_add_frontmatter);

      expect(stores.editor.open_note?.markdown).toContain(
        "date_created: 2026-12-22\n",
      );
    },
  );
});
