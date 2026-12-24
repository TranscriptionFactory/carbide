import type { NotePath } from "$lib/shared/types/ids";
import type { RemovedSubtree } from "$lib/features/note/state/note_store.svelte";

export type NoteOpenResult =
  | {
      status: "opened";
      selected_folder_path: string;
    }
  | {
      status: "skipped";
    }
  | {
      status: "not_found";
    }
  | {
      status: "failed";
      error: string;
    };

export type FileTrashResult =
  | {
      status: "deleted";
      trash_id: string;
    }
  | {
      status: "skipped";
    }
  | {
      status: "failed";
      error: string;
    };

export type TrashDeleteResult =
  | {
      status: "deleted";
      trash_id: string;
      removed: RemovedSubtree;
    }
  | {
      status: "skipped";
    }
  | {
      status: "failed";
      error: string;
    };

export type TrashedEntriesDeleteResult =
  | { status: "deleted" }
  | { status: "skipped" }
  | { status: "failed"; error: string };

export type NoteRenameResult =
  | {
      status: "renamed";
    }
  | {
      status: "conflict";
    }
  | {
      status: "skipped";
    }
  | {
      status: "failed";
      error: string;
    };

export type NoteSaveResult =
  | {
      status: "saved";
      saved_path: NotePath;
    }
  | {
      status: "conflict";
    }
  | {
      status: "skipped";
    }
  | {
      status: "failed";
      error: string;
    };

export type DeletedItemRestoreResult =
  | {
      status: "restored";
      path: string;
    }
  | {
      status: "skipped";
    }
  | {
      status: "failed";
      error: string;
    };
