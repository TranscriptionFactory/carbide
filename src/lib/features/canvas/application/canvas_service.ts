import {
  is_path_same_or_descendant,
  normalize_path_key,
  path_after_moves,
  type IsStoredPath,
  type PathMove,
} from "$lib/shared/utils/path";
import type { CanvasPort } from "$lib/features/canvas/ports";
import type {
  CanvasStore,
  CanvasTabState,
  ExcalidrawScene,
} from "$lib/features/canvas/state/canvas_store.svelte";
import type { VaultStore } from "$lib/features/vault";
import type { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { NotesPort } from "$lib/features/note";
import type { NoteId } from "$lib/shared/types/ids";
import type { CanvasData, FileNode } from "$lib/features/canvas/types/canvas";
import {
  editable_board,
  parse_canvas,
  serialize_canvas,
} from "$lib/features/canvas/domain/canvas_parser";
import {
  EMPTY_CANVAS,
  EMPTY_EXCALIDRAW_SCENE,
} from "$lib/features/canvas/application/canvas_constants";
import {
  render_markdown_to_html,
  extract_subpath_section,
  truncate_for_canvas,
} from "$lib/features/canvas/domain/canvas_note_renderer";

type WriteOutsideMove = (
  path: string,
  write: () => Promise<void>,
) => Promise<boolean>;

type DrawingSave = { vault_id: string; tab_id: string; file_path: string };

export class CanvasService {
  private board_saves = new Map<string, Promise<void>>();
  private reads = new Map<string, symbol>();
  private board_status: Promise<void> | undefined;
  private changing_board = false;
  private loading_tabs = new Set<string>();
  private drawing_saves = new Set<DrawingSave>();

  constructor(
    private readonly canvas_port: CanvasPort,
    private readonly vault_store: VaultStore,
    private readonly canvas_store: CanvasStore,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number = () => Date.now(),
    private readonly notes_port?: NotesPort,
    private readonly write_outside_move: WriteOutsideMove = async (
      _path,
      write,
    ) => {
      await write();
      return true;
    },
  ) {}

  private load_board_status(): Promise<void> {
    return (this.board_status ??= this.canvas_port
      .watched_board_status()
      .then((board) => {
        this.canvas_store.watched_board = board;
      })
      .catch((error: unknown) => {
        this.board_status = undefined;
        throw error;
      }));
  }

  async issue_board(tab_id: string): Promise<string> {
    await this.load_board_status();
    if (this.canvas_store.watched_board || this.changing_board) {
      throw new Error("Revoke the existing board credential first.");
    }
    const tab = this.canvas_store.get_state(tab_id);
    if (
      !tab ||
      tab.vault_id !== this.vault_store.vault?.id ||
      tab.file_type !== "canvas" ||
      tab.status !== "ready"
    ) {
      throw new Error("Open an existing .canvas file in Canvas view first.");
    }
    this.changing_board = true;
    this.canvas_store.watched_board = {
      vaultId: tab.vault_id,
      path: tab.file_path,
    };
    try {
      await this.flush_board(tab_id);
      const current = this.canvas_store.get_state(tab_id);
      if (
        !current ||
        current.is_dirty ||
        current.vault_id !== this.vault_store.vault?.id
      ) {
        throw new Error(
          current?.board?.save_error ??
            "Cannot share until local changes are saved.",
        );
      }
      const token = await this.canvas_port.watched_board_issue(
        tab.vault_id,
        tab.file_path,
      );
      this.canvas_store.patch_board(tab_id, { past: [], future: [] });
      return token;
    } catch (error) {
      this.canvas_store.watched_board = null;
      throw error;
    } finally {
      this.changing_board = false;
    }
  }

  async revoke_board(): Promise<void> {
    if (this.changing_board)
      throw new Error("Board credential change in progress.");
    this.changing_board = true;
    try {
      await this.canvas_port.watched_board_revoke();
      // An older status read must settle before clearing the cached binding, even if it failed.
      await Promise.allSettled([this.board_status]);
      this.board_status = Promise.resolve();
      const board = this.canvas_store.watched_board;
      if (board) {
        const tab = [...this.canvas_store.states.values()].find(
          (s) => s.vault_id === board.vaultId && s.file_path === board.path,
        );
        if (tab) {
          this.canvas_store.set_status(tab.tab_id, "loading");
          await this.load_canvas(
            tab.tab_id,
            board.path,
            board.vaultId,
            "canvas",
            false,
          );
          if (this.canvas_store.get_state(tab.tab_id)?.status === "error")
            throw new Error(
              "Board access revoked but reload failed. Retry revocation to reload.",
            );
        }
      }
      this.canvas_store.watched_board = null;
    } finally {
      this.changing_board = false;
    }
  }

  async restore_board_version(
    tab_id: string,
    base: string,
    restore: () => Promise<void>,
  ): Promise<void> {
    const tab = this.canvas_store.get_state(tab_id);
    if (
      !tab ||
      tab.vault_id !== this.vault_store.vault?.id ||
      tab.board?.base !== base ||
      tab.status !== "ready" ||
      tab.is_dirty ||
      tab.board.saving ||
      this.changing_board ||
      this.canvas_store.watched_board === undefined ||
      this.canvas_store.watches(tab.vault_id, tab.file_path)
    ) {
      throw new Error(
        "Save local edits and reopen versions on the current, unshared board.",
      );
    }
    this.reads.delete(tab_id);
    this.canvas_store.set_status(tab_id, "restoring");
    try {
      await restore();
    } catch (error) {
      if (this.canvas_store.get_state(tab_id)?.status === "restoring")
        this.canvas_store.set_status(tab_id, "ready");
      throw error;
    }
    if (
      this.canvas_store.get_state(tab_id)?.status === "restoring" &&
      this.vault_store.vault?.id === tab.vault_id
    ) {
      await this.load_canvas(
        tab_id,
        tab.file_path,
        tab.vault_id,
        "canvas",
        false,
      );
    }
  }

  async reload_board(vault_id: string, path: string): Promise<void> {
    if (this.changing_board || vault_id !== this.vault_store.vault?.id) return;
    const tab = [...this.canvas_store.states.values()].find(
      (state) => state.file_path === path && state.vault_id === vault_id,
    );
    if (!tab || tab.is_dirty || tab.file_type !== "canvas") return;
    await this.load_board_status();
    const current = this.canvas_store.get_state(tab.tab_id);
    if (this.changing_board || !current || current.status === "restoring")
      return;
    await this.load_canvas(tab.tab_id, path, vault_id, "canvas", false);
  }

  async open_canvas(
    tab_id: string,
    file_path: string,
    file_type: "canvas" | "excalidraw" = "canvas",
  ): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;

    const prior = this.canvas_store.get_state(tab_id);
    if (
      prior?.vault_id === vault_id &&
      (prior.is_dirty || prior.status === "restoring")
    )
      return;
    if (prior && (prior.vault_id !== vault_id || prior.file_path !== file_path))
      this.close_canvas(tab_id);
    this.canvas_store.init_state(tab_id, file_path, file_type, vault_id);
    this.canvas_store.set_status(tab_id, "loading");
    await this.load_canvas(tab_id, file_path, vault_id, file_type, true);
  }

  private async load_canvas(
    tab_id: string,
    file_path: string,
    vault_id: string,
    file_type: "canvas" | "excalidraw",
    restore_camera: boolean,
  ): Promise<void> {
    const revision = Symbol();
    this.reads.set(tab_id, revision);

    try {
      const [content, camera] = await Promise.all([
        this.canvas_port.read_file(vault_id, file_path),
        restore_camera
          ? this.canvas_port.read_camera(vault_id, file_path)
          : null,
        file_type === "canvas" ? this.load_board_status() : null,
      ]);

      if (
        revision !== this.reads.get(tab_id) ||
        this.canvas_store.get_state(tab_id)?.is_dirty
      )
        return;

      if (file_type === "excalidraw") {
        const scene = JSON.parse(content) as ExcalidrawScene;
        this.canvas_store.set_excalidraw_scene(tab_id, scene);
      } else {
        const tab = this.canvas_store.get_state(tab_id);
        if (
          !restore_camera &&
          tab?.status === "ready" &&
          tab.board?.base === content
        )
          return;
        const result = parse_canvas(content);
        if (!result.ok) {
          this.canvas_store.set_status(tab_id, "error", result.error);
          return;
        }
        this.canvas_store.set_canvas_data(
          tab_id,
          result.data,
          content,
          editable_board(content, result.data),
        );
      }

      if (camera) {
        this.canvas_store.set_camera(tab_id, camera);
      }
    } catch (error) {
      if (
        revision !== this.reads.get(tab_id) ||
        this.canvas_store.get_state(tab_id)?.is_dirty
      )
        return;
      const message = error instanceof Error ? error.message : String(error);
      this.canvas_store.set_status(tab_id, "error", message);
    }
  }

  async save_canvas(tab_id: string): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;

    const state = this.canvas_store.get_state(tab_id);
    if (
      !state ||
      state.vault_id !== vault_id ||
      this.canvas_store.watches(vault_id, state.file_path)
    )
      return;
    if (state.file_type === "canvas") {
      await this.flush_board(tab_id);
      return;
    }

    const save = { vault_id, tab_id, file_path: state.file_path };
    this.drawing_saves.add(save);
    try {
      await this.write_drawing(save, state.excalidraw_scene);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to save canvas";
      this.canvas_store.set_status(save.tab_id, "error", message);
    } finally {
      this.drawing_saves.delete(save);
    }
  }

  // `follow_moves` changes the path of a save that waits for its scene or for a
  // move, so each step reads the path from `save`.
  private async write_drawing(
    save: DrawingSave,
    stored_scene: ExcalidrawScene | null,
  ): Promise<void> {
    const first_tab_id = save.tab_id;
    const provider = this.canvas_store.get_scene_provider(first_tab_id);
    const answer = provider ? await provider() : stored_scene;
    // A move gives the drawing a new frame. Its strokes are newer than the
    // answer of the old one.
    const shown = this.canvas_store.get_state(save.tab_id)?.excalidraw_scene;
    const is_answer_old =
      save.tab_id !== first_tab_id && shown !== stored_scene;
    const scene = is_answer_old ? (shown ?? answer) : answer;
    if (!scene) return;
    if (provider) this.canvas_store.set_excalidraw_scene(save.tab_id, scene);
    const text = JSON.stringify(scene, null, 2);
    let is_written = false;
    while (!is_written) {
      const { file_path } = save;
      is_written = await this.write_outside_move(file_path, () =>
        this.canvas_port.write_file(save.vault_id, file_path, text),
      );
    }
    const { vault_id, tab_id, file_path } = save;
    if (this.canvas_store.get_state(tab_id)?.excalidraw_scene === scene)
      this.canvas_store.set_dirty(tab_id, false);
    void this.#export_svg_preview(tab_id, vault_id, file_path);
  }

  async save_excalidraw_scene(
    tab_id: string,
    scene: ExcalidrawScene,
  ): Promise<void> {
    this.canvas_store.set_excalidraw_scene(tab_id, scene);
    this.canvas_store.set_dirty(tab_id, true);
    await this.save_canvas(tab_id);
  }

  async save_camera(tab_id: string): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;

    const state = this.canvas_store.get_state(tab_id);
    if (!state) return;

    await this.canvas_port.write_camera(
      vault_id,
      state.file_path,
      state.camera,
    );
  }

  private flush_board(tab_id: string): Promise<void> {
    const pending = this.board_saves.get(tab_id);
    if (pending) return pending;
    const save = this.write_board_changes(tab_id).finally(() =>
      this.board_saves.delete(tab_id),
    );
    this.board_saves.set(tab_id, save);
    return save;
  }

  private async write_board_changes(tab_id: string): Promise<void> {
    let tab = this.canvas_store.get_state(tab_id);
    while (
      tab?.is_dirty &&
      tab.board?.document &&
      tab.vault_id === this.vault_store.vault?.id
    ) {
      const { base, document } = tab.board;
      const source = serialize_canvas(document);
      this.reads.delete(tab_id);
      this.canvas_store.patch_board(tab_id, { saving: true, save_error: null });
      const { vault_id, file_path } = tab;
      let is_written: boolean;
      try {
        is_written = await this.write_outside_move(file_path, () =>
          this.canvas_port.write_file(vault_id, file_path, source, false, base),
        );
      } catch (error) {
        this.canvas_store.patch_board(tab_id, {
          saving: false,
          save_error: String(error),
        });
        return;
      }
      const current = this.canvas_store.get_state(tab_id);
      if (!is_written) {
        tab = current;
        continue;
      }
      if (
        current?.vault_id !== tab.vault_id ||
        current.file_path !== tab.file_path
      )
        return;
      this.canvas_store.patch_board(
        tab_id,
        { base: source, saving: false },
        current.board?.document !== document,
      );
      tab = this.canvas_store.get_state(tab_id);
    }
  }

  add_card(tab_id: string, x: number, y: number): void {
    if (
      this.canvas_store.get_state(tab_id)?.vault_id !==
      this.vault_store.vault?.id
    )
      return;
    this.canvas_store.add_node(tab_id, {
      id: crypto.randomUUID(),
      type: "text",
      x,
      y,
      width: 280,
      height: 160,
      text: "",
    });
  }

  edit_card(
    tab_id: string,
    id: string,
    fields:
      | { text: string }
      | { x: number; y: number }
      | { width: number; height: number },
  ): void {
    const state = this.canvas_store.get_state(tab_id);
    if (
      state?.vault_id !== this.vault_store.vault?.id ||
      !state?.board?.document?.nodes.some(
        (node) => node.id === id && node.type === "text",
      )
    )
      return;
    this.canvas_store.update_node(tab_id, id, fields);
  }

  connect(tab_id: string, from: string, to: string, label?: string): void {
    const tab = this.canvas_store.get_state(tab_id);
    const nodes = tab?.board?.document?.nodes;
    if (
      tab?.vault_id !== this.vault_store.vault?.id ||
      !nodes?.some((n) => n.id === from) ||
      !nodes.some((n) => n.id === to)
    )
      return;
    this.canvas_store.add_edge(tab_id, {
      id: crypto.randomUUID(),
      fromNode: from,
      toNode: to,
      ...(label === undefined ? {} : { label }),
    });
  }

  delete_item(tab_id: string, id: string): void {
    const tab = this.canvas_store.get_state(tab_id);
    const doc = tab?.board?.document;
    if (tab?.vault_id !== this.vault_store.vault?.id || !doc) return;
    if (doc.nodes.some((n) => n.id === id))
      this.canvas_store.remove_node(tab_id, id);
    else if (doc.edges.some((e) => e.id === id))
      this.canvas_store.remove_edge(tab_id, id);
  }

  step_history(tab_id: string, redo: boolean): void {
    if (
      this.canvas_store.get_state(tab_id)?.vault_id ===
      this.vault_store.vault?.id
    )
      this.canvas_store.step_history(tab_id, redo);
  }

  close_canvas(tab_id: string): void {
    this.reads.delete(tab_id);
    this.canvas_store.remove_state(tab_id);
  }

  async create_canvas(vault_id: string, file_path: string): Promise<void> {
    const content = serialize_canvas(EMPTY_CANVAS);
    await this.canvas_port.write_file(vault_id, file_path, content, true);
  }

  async create_drawing(vault_id: string, file_path: string): Promise<void> {
    const content = JSON.stringify(EMPTY_EXCALIDRAW_SCENE, null, 2);
    await this.canvas_port.write_file(vault_id, file_path, content, true);
  }

  async read_svg_preview(file_path: string): Promise<string | null> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return null;
    return this.canvas_port.read_svg_preview(vault_id, file_path);
  }

  follow_moves(moves: readonly PathMove[], is_stored: IsStoredPath): void {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;
    for (const save of this.drawing_saves) {
      const new_path = path_after_moves(save.file_path, moves, is_stored);
      if (save.vault_id !== vault_id || new_path === save.file_path) continue;
      save.tab_id = new_path;
      save.file_path = new_path;
    }
    for (const state of [...this.canvas_store.states.values()]) {
      const new_path = path_after_moves(state.file_path, moves, is_stored);
      if (state.vault_id !== vault_id || new_path === state.file_path) continue;
      this.reads.delete(state.tab_id);
      this.canvas_store.rename_state(state.tab_id, new_path);
      if (state.status === "loading") {
        void this.load_canvas(
          new_path,
          new_path,
          vault_id,
          state.file_type,
          true,
        );
      }
    }
  }

  // The repair changes the text of a board on the disk. A board with unsaved
  // cards could not be saved over it, so its cards are written first.
  async repair_refs(moves: readonly PathMove[]): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || moves.length === 0) return;
    await this.save_dirty((state) => state.file_type === "canvas");
    await this.canvas_port.rewrite_refs_for_moves(vault_id, moves);
  }

  // The state of a board stays after its tab closes. The user cannot repair such
  // a board, so only an open one can report that it is not saved.
  async save_dirty_under(
    path: string,
    is_open: (tab_id: string) => boolean,
  ): Promise<string | null> {
    const failed = await this.save_dirty((state) =>
      is_path_same_or_descendant(
        normalize_path_key(state.file_path),
        normalize_path_key(path),
      ),
    );
    const unsaved = failed.find(({ tab_id }) => is_open(tab_id));
    if (!unsaved) return null;
    const cause = unsaved.board?.save_error ?? unsaved.error_message;
    return `${unsaved.file_path}: ${cause ?? "not saved"}`;
  }

  private async save_dirty(
    is_included: (state: CanvasTabState) => boolean,
  ): Promise<CanvasTabState[]> {
    const vault_id = this.vault_store.vault?.id;
    const dirty = [...this.canvas_store.states.values()].filter(
      (state) =>
        state.is_dirty && state.vault_id === vault_id && is_included(state),
    );
    const failed: CanvasTabState[] = [];
    for (const { tab_id } of dirty) {
      await this.save_canvas(tab_id);
      const saved = this.canvas_store.get_state(tab_id);
      const has_failed = saved?.status === "error" || saved?.board?.save_error;
      if (saved?.is_dirty && has_failed) failed.push(saved);
    }
    return failed;
  }

  async load_file_node_contents(tab_id: string): Promise<void> {
    if (this.loading_tabs.has(tab_id)) return;
    const vault_id = this.vault_store.vault?.id;
    const notes_port = this.notes_port;
    if (!vault_id || !notes_port) return;

    const state = this.canvas_store.get_state(tab_id);
    if (!state?.canvas_data) return;

    const md_file_nodes = state.canvas_data.nodes.filter(
      (n): n is FileNode => n.type === "file" && n.file.endsWith(".md"),
    );
    if (md_file_nodes.length === 0) return;

    this.loading_tabs.add(tab_id);
    try {
      const contents = new Map<string, string>();

      await Promise.all(
        md_file_nodes.map(async (node) => {
          try {
            const doc = await notes_port.read_note(
              vault_id,
              node.file as NoteId,
            );
            let md = String(doc.markdown);
            if (node.subpath) {
              md = extract_subpath_section(md, node.subpath);
            }
            md = truncate_for_canvas(md);
            contents.set(node.id, render_markdown_to_html(md));
          } catch {
            // Skip nodes whose files can't be read
          }
        }),
      );

      if (contents.size > 0) {
        this.canvas_store.set_note_contents(tab_id, contents);
      }
    } finally {
      this.loading_tabs.delete(tab_id);
    }
  }

  async write_canvas_data(
    vault_id: string,
    file_path: string,
    data: CanvasData,
  ): Promise<void> {
    const content = serialize_canvas(data);
    await this.canvas_port.write_file(vault_id, file_path, content);
  }

  async #export_svg_preview(
    tab_id: string,
    vault_id: string,
    file_path: string,
  ): Promise<void> {
    const provider = this.canvas_store.get_svg_export_provider(tab_id);
    if (!provider) return;
    try {
      const svg = await provider();
      if (svg) {
        await this.canvas_port.write_svg_preview(vault_id, file_path, svg);
      }
    } catch {
      // SVG preview is best-effort; don't fail the save
    }
  }
}
