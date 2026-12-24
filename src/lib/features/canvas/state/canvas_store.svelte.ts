import type {
  Camera,
  CanvasData,
  WatchedBoard,
} from "$lib/features/canvas/types/canvas";

export type ExcalidrawScene = {
  type?: string;
  version?: number;
  source?: string;
  elements: unknown[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
};

export type BoardDraft = {
  base: string;
  document: CanvasData | null;
  readonly_reason: string | null;
  past: CanvasData[];
  future: CanvasData[];
  saving: boolean;
  save_error: string | null;
};

export type CanvasTabState = {
  vault_id: string;
  tab_id: string;
  file_path: string;
  file_type: "canvas" | "excalidraw";
  canvas_data: CanvasData | null;
  board?: BoardDraft;
  excalidraw_scene: ExcalidrawScene | null;
  camera: Camera;
  is_dirty: boolean;
  status: "idle" | "loading" | "restoring" | "ready" | "error";
  error_message: string | null;
  note_contents: Map<string, string>;
};

export class CanvasStore {
  watched_board = $state<WatchedBoard | null>();

  watches(vault_id: string, path: string): boolean {
    return (
      this.watched_board?.vaultId === vault_id &&
      this.watched_board.path === path
    );
  }

  states = $state<Map<string, CanvasTabState>>(new Map());
  #scene_providers = new Map<string, () => Promise<ExcalidrawScene>>();
  #svg_export_providers = new Map<string, () => Promise<string>>();

  register_scene_provider(
    tab_id: string,
    provider: () => Promise<ExcalidrawScene>,
  ): void {
    this.#scene_providers.set(tab_id, provider);
  }

  unregister_scene_provider(tab_id: string): void {
    this.#scene_providers.delete(tab_id);
  }

  get_scene_provider(
    tab_id: string,
  ): (() => Promise<ExcalidrawScene>) | undefined {
    return this.#scene_providers.get(tab_id);
  }

  register_svg_export_provider(
    tab_id: string,
    provider: () => Promise<string>,
  ): void {
    this.#svg_export_providers.set(tab_id, provider);
  }

  unregister_svg_export_provider(tab_id: string): void {
    this.#svg_export_providers.delete(tab_id);
  }

  get_svg_export_provider(tab_id: string): (() => Promise<string>) | undefined {
    return this.#svg_export_providers.get(tab_id);
  }

  get_state(tab_id: string): CanvasTabState | undefined {
    return this.states.get(tab_id);
  }

  set_state(tab_id: string, state: CanvasTabState): void {
    this.states = new Map(this.states).set(tab_id, state);
  }

  remove_state(tab_id: string): void {
    const next = new Map(this.states);
    next.delete(tab_id);
    this.states = next;
    this.#scene_providers.delete(tab_id);
    this.#svg_export_providers.delete(tab_id);
  }

  rename_state(tab_id: string, new_path: string): void {
    const state = this.get_state(tab_id);
    if (!state) return;
    const scene_provider = this.#scene_providers.get(tab_id);
    const svg_provider = this.#svg_export_providers.get(tab_id);
    this.remove_state(tab_id);
    const present = this.get_state(new_path);
    if (present?.is_dirty && present.vault_id === state.vault_id) return;
    this.set_state(new_path, {
      ...state,
      tab_id: new_path,
      file_path: new_path,
      ...(state.board ? { board: { ...state.board, saving: false } } : {}),
    });
    if (scene_provider) this.#scene_providers.set(new_path, scene_provider);
    if (svg_provider) this.#svg_export_providers.set(new_path, svg_provider);
  }

  init_state(
    tab_id: string,
    file_path: string,
    file_type: "canvas" | "excalidraw" = "canvas",
    vault_id = "",
  ): void {
    if (this.states.has(tab_id)) return;
    this.set_state(tab_id, {
      tab_id,
      vault_id,
      file_path,
      file_type,
      canvas_data: null,
      excalidraw_scene: null,
      camera: { x: 0, y: 0, zoom: 1 },
      is_dirty: false,
      status: "idle",
      error_message: null,
      note_contents: new Map(),
    });
  }

  set_canvas_data(
    tab_id: string,
    data: CanvasData,
    base = JSON.stringify(data),
    document: CanvasData | null = data,
  ): void {
    this.#patch(tab_id, {
      canvas_data: data,
      board: {
        base,
        document,
        readonly_reason: document
          ? null
          : "Read-only: this board contains data the editor cannot safely rewrite.",
        past: [],
        future: [],
        saving: false,
        save_error: null,
      },
      status: "ready",
      error_message: null,
    });
  }

  set_excalidraw_scene(tab_id: string, scene: ExcalidrawScene): void {
    this.#patch(tab_id, {
      excalidraw_scene: scene,
      status: "ready",
      error_message: null,
    });
  }

  set_camera(tab_id: string, camera: Camera): void {
    this.#patch(tab_id, { camera });
  }

  set_dirty(tab_id: string, dirty: boolean): void {
    this.#patch(tab_id, { is_dirty: dirty });
  }

  set_status(
    tab_id: string,
    status: CanvasTabState["status"],
    error_message: string | null = null,
  ): void {
    this.#patch(tab_id, { status, error_message });
  }

  set_note_contents(tab_id: string, contents: Map<string, string>): void {
    this.#patch(tab_id, { note_contents: contents });
  }

  can_edit(tab_id: string): boolean {
    const tab = this.get_state(tab_id);
    return !!(
      tab?.board?.document &&
      tab.status === "ready" &&
      this.watched_board !== undefined &&
      !this.watches(tab.vault_id, tab.file_path)
    );
  }

  patch_board(
    tab_id: string,
    fields: Partial<BoardDraft>,
    dirty?: boolean,
  ): void {
    const tab = this.get_state(tab_id);
    if (tab?.board)
      this.#patch(tab_id, {
        board: { ...tab.board, ...fields },
        is_dirty: dirty ?? tab.is_dirty,
      });
  }

  private edit(tab_id: string, change: (doc: CanvasData) => CanvasData): void {
    const board = this.get_state(tab_id)?.board;
    if (!board?.document || !this.can_edit(tab_id)) return;
    const next = change(board.document);
    if (next === board.document) return;
    this.#patch(tab_id, {
      board: {
        ...board,
        document: next,
        past: [...board.past.slice(-99), board.document],
        future: [],
      },
      canvas_data: next,
      is_dirty: true,
    });
  }

  step_history(tab_id: string, redo: boolean): void {
    const board = this.get_state(tab_id)?.board;
    if (!board?.document || !this.can_edit(tab_id)) return;
    const from = redo ? board.future : board.past;
    const next = from.at(-1);
    if (!next) return;
    const past = redo ? [...board.past, board.document] : from.slice(0, -1);
    const future = redo ? from.slice(0, -1) : [...board.future, board.document];
    this.#patch(tab_id, {
      board: { ...board, document: next, past, future },
      canvas_data: next,
      is_dirty: true,
    });
  }

  update_node(
    tab_id: string,
    node_id: string,
    fields: Record<string, unknown>,
  ): void {
    this.edit(tab_id, (doc) => {
      const node = doc.nodes.find((n) => n.id === node_id);
      if (!node || Object.entries(fields).every(([k, v]) => node[k] === v))
        return doc;
      return {
        ...doc,
        nodes: doc.nodes.map((n) => (n === node ? { ...n, ...fields } : n)),
      };
    });
  }

  add_node(tab_id: string, node: CanvasData["nodes"][number]): void {
    this.edit(tab_id, (doc) => ({ ...doc, nodes: [...doc.nodes, node] }));
  }

  remove_node(tab_id: string, id: string): void {
    this.edit(tab_id, (doc) => ({
      ...doc,
      nodes: doc.nodes.filter((n) => n.id !== id),
      edges: doc.edges.filter((e) => e.fromNode !== id && e.toNode !== id),
    }));
  }

  add_edge(tab_id: string, edge: CanvasData["edges"][number]): void {
    this.edit(tab_id, (doc) => ({ ...doc, edges: [...doc.edges, edge] }));
  }

  remove_edge(tab_id: string, id: string): void {
    this.edit(tab_id, (doc) => ({
      ...doc,
      edges: doc.edges.filter((e) => e.id !== id),
    }));
  }

  #patch(tab_id: string, fields: Partial<CanvasTabState>): void {
    const state = this.states.get(tab_id);
    if (!state) return;
    this.states = new Map(this.states).set(tab_id, { ...state, ...fields });
  }
}
