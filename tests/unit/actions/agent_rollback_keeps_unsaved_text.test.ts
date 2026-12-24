import { describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { EditorStore } from "$lib/features/editor";
import { TabStore } from "$lib/features/tab";
import {
  as_markdown_text,
  as_note_path,
  type NoteId,
} from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { diff_against, Disk } from "../helpers/agent_turn_harness";
import { require_fixture } from "../helpers/require_fixture";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

const NOTE = as_note_path("a.md");
const OTHER = as_note_path("other.md");
const FILES = { "a.md": "base\n", "other.md": "other\n" };

function create_harness() {
  const disk = new Disk(FILES);
  const editor = new EditorStore();
  const tabs = new TabStore();
  const secondary: { note: OpenNoteState | null } = { note: null };

  function read(path: string) {
    const note = disk.notes.get(path);
    if (!note) throw new Error("not found");
    return {
      markdown: as_markdown_text(note.text),
      meta: {
        id: path as NoteId,
        path: as_note_path(path),
        name: path,
        title: path,
        blurb: "",
        mtime_ms: note.mtime,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      },
    };
  }
  const load = (path: string): OpenNoteState => ({
    ...read(path),
    buffer_id: path,
    is_dirty: false,
  });

  function guarded_write(path: string, text: string, expected?: number) {
    if (expected && disk.notes.get(path)?.mtime !== expected) {
      throw new Error("conflict:mtime_mismatch");
    }
    disk.set(path, text);
  }

  const h = create_assistant_run_harness({
    services: {
      git: {
        create_checkpoint: () =>
          Promise.resolve({ status: "created", sha: "anchor" }),
        get_working_diff: () =>
          Promise.resolve(diff_against(FILES, disk.files())),
        get_file_at_commit: (path: keyof typeof FILES) =>
          Promise.resolve(FILES[path]),
      },
      note: {
        // eslint-disable-next-line @typescript-eslint/require-await
        read_note: async (_vault_id: string, path: string) => read(path),
        // eslint-disable-next-line @typescript-eslint/require-await
        write_note_content: async (path: string, text: string, at?: number) => {
          guarded_write(path, text, at);
        },
        open_note: vi.fn((path: string) => {
          editor.set_open_note(load(path));
          return Promise.resolve({ status: "opened" });
        }),
        secondary_open_note: () => secondary.note,
      },
      tab: {
        mark_conflict: (path: typeof NOTE) => {
          tabs.mark_conflict(path);
        },
        clear_conflict: (path: typeof NOTE) => {
          tabs.clear_conflict(path);
        },
        invalidate_cache: (path: typeof NOTE) => {
          tabs.invalidate_cache_by_path(path);
        },
      },
      editor: { close_buffer: vi.fn() },
    },
  });
  h.stores.editor = editor;
  h.stores.tab = tabs;
  h.registry.register({
    id: ACTION_IDS.folder_refresh_tree,
    label: "Refresh",
    execute: () => undefined,
  });

  return {
    ...h,
    disk,
    editor,
    tabs,
    secondary,
    load,
    show(path: typeof NOTE) {
      tabs.open_tab(path, path);
      editor.set_open_note(load(path));
    },
    type(text: string) {
      const id = require_fixture(editor.open_note).meta.id;
      editor.set_markdown(id, as_markdown_text(text));
      editor.set_dirty(id, true);
      tabs.set_dirty(require_fixture(tabs.active_tab_id), true);
    },
    save_open_note() {
      const { meta, markdown } = require_fixture(editor.open_note);
      guarded_write(meta.path, markdown, meta.mtime_ms || undefined);
    },
    async agent(run: () => void, tool = "Edit") {
      const call = { id: "w1", name: tool, paths: ["a.md"], mutating: true };
      await h.channel(0).emit({
        ...call,
        type: "tool_start",
        kind: "edit",
        input_summary: "{}",
        locations: [],
      });
      run();
      await h.channel(0).emit({ ...call, type: "tool_end", ok: true });
    },
    async finish(ended: Promise<void>) {
      await h.channel(0).emit({ type: "done" });
      await ended;
    },
  };
}

type Harness = ReturnType<typeof create_harness>;

function agent_edits(h: Harness, text = "base\nagent\n") {
  return h.agent(() => {
    h.disk.set("a.md", text);
  });
}

describe("an edit that is rolled back below unsaved text", () => {
  it("keeps the text, raises no conflict, and lets it be saved", async () => {
    const h = create_harness();
    h.show(NOTE);
    const { ended } = await h.start_turn("edit a", "agent");
    h.type("base\ntyped\n");
    await agent_edits(h);
    await h.finish(ended);

    expect(h.disk.get("a.md")).toBe("base\n");
    expect(h.tabs.has_conflict(NOTE)).toBe(false);
    expect(h.editor.open_note).toMatchObject({
      markdown: "base\ntyped\n",
      is_dirty: true,
    });
    expect(h.proposals.proposals.map((p) => p.target)).toEqual([
      { kind: "note", note_path: "a.md" },
    ]);
    h.save_open_note();
    expect(h.disk.get("a.md")).toBe("base\ntyped\n");
  });

  it("clears the conflict that the write of the agent raised", async () => {
    const h = create_harness();
    h.show(NOTE);
    h.type("base\ntyped\n");
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    h.tabs.mark_conflict(NOTE);
    await h.finish(ended);

    expect(h.tabs.has_conflict(NOTE)).toBe(false);
  });

  it("keeps the unsaved text of a background tab", async () => {
    const h = create_harness();
    h.show(NOTE);
    h.type("base\ntyped\n");
    const tab_id = require_fixture(h.tabs.active_tab_id);
    h.tabs.set_cached_note(tab_id, require_fixture(h.editor.open_note));
    h.show(OTHER);
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    h.tabs.mark_conflict(NOTE);
    await h.finish(ended);

    expect(h.tabs.has_conflict(NOTE)).toBe(false);
    expect(h.tabs.get_cached_note(tab_id)).toMatchObject({
      markdown: "base\ntyped\n",
      is_dirty: true,
      meta: { mtime_ms: h.disk.notes.get("a.md")?.mtime },
    });
  });

  it("keeps the text of a note that the agent deleted", async () => {
    const h = create_harness();
    h.show(NOTE);
    h.type("base\ntyped\n");
    const { ended } = await h.start_turn("delete a", "agent");
    await h.agent(() => {
      h.disk.delete("a.md");
    }, "mcp__carbide__delete_note");
    h.tabs.mark_conflict(NOTE);
    await h.finish(ended);

    expect(h.disk.get("a.md")).toBe("base\n");
    expect(h.tabs.has_conflict(NOTE)).toBe(false);
    h.save_open_note();
    expect(h.disk.get("a.md")).toBe("base\ntyped\n");
  });

  it("gives a clean note that shows the old text its new time", async () => {
    const h = create_harness();
    h.show(NOTE);
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    await h.finish(ended);

    h.type("base\ntyped\n");
    h.save_open_note();
    expect(h.disk.get("a.md")).toBe("base\ntyped\n");
  });
});

describe("a conflict that stands after the rollback", () => {
  it("is older than the turn", async () => {
    const h = create_harness();
    h.show(NOTE);
    h.type("base\ntyped\n");
    h.tabs.mark_conflict(NOTE);
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    await h.finish(ended);

    expect(h.tabs.has_conflict(NOTE)).toBe(true);
    expect(() => {
      h.save_open_note();
    }).toThrow("conflict");
  });

  it("holds text that was typed over the edit of the agent", async () => {
    const h = create_harness();
    h.show(NOTE);
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    h.editor.set_open_note(h.load("a.md"));
    h.type("base\nagent\ntyped\n");
    await h.finish(ended);

    expect(h.tabs.has_conflict(NOTE)).toBe(true);
  });

  it("is about a note the user wrote on disk, which stays", async () => {
    const h = create_harness();
    h.show(NOTE);
    h.type("base\ntyped\n");
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    h.disk.set("a.md", "written elsewhere\n");
    await h.finish(ended);

    expect(h.disk.get("a.md")).toBe("written elsewhere\n");
    expect(h.tabs.has_conflict(NOTE)).toBe(true);
  });

  it("is in the second pane, whose buffer this sync cannot reach", async () => {
    const h = create_harness();
    h.tabs.open_tab(NOTE, "a", "secondary");
    const tab_id = require_fixture(h.tabs.secondary_active_tab_id);
    h.tabs.set_cached_note(tab_id, h.load("a.md"));
    h.tabs.set_dirty(tab_id, true);
    h.secondary.note = { ...h.load("a.md"), is_dirty: true };
    const { ended } = await h.start_turn("edit a", "agent");
    await agent_edits(h);
    await h.finish(ended);

    expect(h.tabs.has_conflict(NOTE)).toBe(true);
  });
});
