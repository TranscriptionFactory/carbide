import { tick } from "svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  create_app_context,
  type AppContext,
} from "$lib/app/di/create_app_context";
import NoteEditor from "$lib/features/note/ui/note_editor.svelte";
import { SecondaryNoteEditor } from "$lib/features/tab";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { vi } from "vitest";
import { create_test_ports } from "../../adapters/test_ports";
import { render_with_app_context } from "./render_with_app_context";
import { create_test_vault } from "./test_fixtures";

// The first mount in a file also loads the editor modules.
const FIRST_IMPORT_TIMEOUT = { timeout: 15_000 };

function stub_match_media() {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

function stub_text_geometry() {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

function stub_tauri() {
  mockWindows("main");
  mockIPC(() => null, { shouldMockEvents: true });
}

// A pane teardown and the effects that follow it take more than one tick.
async function settle() {
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await tick();
}

export async function open_note_workspace(files: Record<string, string>) {
  stub_match_media();
  stub_text_geometry();
  stub_tauri();
  const ports = create_test_ports();
  const vault = create_test_vault();
  for (const [path, markdown] of Object.entries(files)) {
    await ports.notes.write_note(
      vault.id,
      as_note_path(path),
      as_markdown_text(markdown),
    );
  }

  const app: AppContext = create_app_context({
    ports,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  const { stores, action_registry } = app;
  stores.vault.set_vault(vault);
  stores.notes.set_notes(await ports.notes.list_notes(vault.id));
  stores.ui.set_editor_settings({
    ...stores.ui.editor_settings,
    autosave_enabled: false,
  });
  const view = render_with_app_context(NoteEditor, { app_context: app });
  let side_pane: ReturnType<typeof render_with_app_context> | null = null;

  const visual_text = () =>
    view.target.querySelector(".ProseMirror")?.textContent ?? null;
  const mounted_source_view = () =>
    stores.editor.source_view_getter?.() ?? null;
  const source_view = () => {
    const mounted = mounted_source_view();
    if (!mounted) throw new Error("no source pane");
    return mounted;
  };
  const source_text = () => mounted_source_view()?.state.doc.toString() ?? null;
  const source_ready = () =>
    vi.waitFor(() => void source_view(), FIRST_IMPORT_TIMEOUT);

  return {
    app,
    ports,
    stores,
    settle,
    source_ready,
    visual_text,
    source_text,
    run: (id: string, ...args: unknown[]) =>
      action_registry.execute(id, ...args),
    async open(path: string) {
      await action_registry.execute(ACTION_IDS.note_open, path);
      await settle();
      await vi.waitFor(() => {
        if (!app.services.editor.is_mounted()) throw new Error("no editor");
      }, FIRST_IMPORT_TIMEOUT);
    },
    async split() {
      await action_registry.execute(ACTION_IDS.editor_toggle_split_view);
      await source_ready();
    },
    type_in_visual_pane(text: string) {
      const visual = app.services.editor.get_editor_view();
      if (!visual) throw new Error("no visual pane");
      visual.dispatch(visual.state.tr.insertText(text, 1));
    },
    type_in_source_pane(text: string) {
      source_view().dispatch({ changes: { from: 0, insert: text } });
    },
    place_source_cursor(offset: number) {
      source_view().dispatch({ selection: { anchor: offset } });
    },
    async show_side_pane() {
      side_pane = render_with_app_context(SecondaryNoteEditor, {
        app_context: app,
      });
      await settle();
    },
    async side_view() {
      return vi.waitFor(() => {
        const side_editor = app.secondary_editor_manager.get_editor();
        const side_view = side_editor?.get_editor_view();
        if (!side_view) throw new Error("no side editor");
        return side_view;
      }, FIRST_IMPORT_TIMEOUT);
    },
    hold_read(path: string, failure?: Error) {
      const read = ports.notes.read_note.bind(ports.notes);
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read_note = vi
        .spyOn(ports.notes, "read_note")
        .mockImplementation(async (vault_id, note_id) => {
          if (note_id === as_note_path(path)) {
            await released;
            if (failure) throw failure;
          }
          return read(vault_id, note_id);
        });
      return {
        release,
        started: () =>
          vi.waitFor(() => {
            if (!read_note.mock.calls.some(([, note_id]) => note_id === path)) {
              throw new Error(`${path}: no read`);
            }
          }),
      };
    },
    async read(path: string): Promise<string> {
      return (await ports.notes.read_note(vault.id, as_note_path(path)))
        .markdown;
    },
    close() {
      side_pane?.cleanup();
      view.cleanup();
      app.destroy();
    },
  };
}

export type NoteWorkspace = Awaited<ReturnType<typeof open_note_workspace>>;
