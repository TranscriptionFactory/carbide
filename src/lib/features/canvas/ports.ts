import type { PathMove } from "$lib/shared/utils/path";
import type { Camera, WatchedBoard } from "$lib/features/canvas/types/canvas";

export interface CanvasPort {
  watched_board_status(): Promise<WatchedBoard | null>;
  watched_board_issue(vault_id: string, path: string): Promise<string>;
  watched_board_revoke(): Promise<void>;
  read_file(vault_id: string, relative_path: string): Promise<string>;
  write_file(
    vault_id: string,
    relative_path: string,
    content: string,
    create_only?: boolean,
    expected_content?: string,
  ): Promise<void>;
  read_camera(vault_id: string, canvas_path: string): Promise<Camera | null>;
  write_camera(
    vault_id: string,
    canvas_path: string,
    camera: Camera,
  ): Promise<void>;
  rewrite_refs_for_moves(
    vault_id: string,
    moves: readonly PathMove[],
  ): Promise<number>;
  read_svg_preview(
    vault_id: string,
    canvas_path: string,
  ): Promise<string | null>;
  write_svg_preview(
    vault_id: string,
    canvas_path: string,
    svg: string,
  ): Promise<void>;
}
