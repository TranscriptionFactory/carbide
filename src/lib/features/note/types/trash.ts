export type TrashListEntry = {
  trash_id: string;
  original_path: string;
  is_dir: boolean;
  is_copy: boolean;
  deleted_at_ms: number;
  expires_at_ms: number;
};
