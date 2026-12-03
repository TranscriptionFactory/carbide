import type { Transaction } from "prosemirror-state";

// Marks a transaction that replays another view's edit of the same note. The
// source view already ran its plugins' appends; a replaying view must not add
// its own, or the two docs drift apart.
export const REMOTE_REPLAY_META = "note_document_remote";

export function mark_remote_replay(tr: Transaction): Transaction {
  return tr.setMeta(REMOTE_REPLAY_META, true).setMeta("addToHistory", false);
}
