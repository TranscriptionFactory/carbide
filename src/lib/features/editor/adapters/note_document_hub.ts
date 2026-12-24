import type { Node as ProseNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import type { Step } from "prosemirror-transform";
import { create_logger } from "$lib/shared/utils/logger";
import { mark_remote_replay } from "$lib/features/editor/domain/remote_replay_meta";

const log = create_logger("note_document_hub");

export type NoteDocumentSnapshot = {
  doc: ProseNode;
  markdown: string;
  saved_markdown: string;
  is_dirty: boolean;
};

export type SharedDocChange = {
  steps: readonly Step[];
  before_size: number;
};

export type NoteDocumentMember = {
  get_state: () => EditorState;
  get_snapshot: () => NoteDocumentSnapshot;
  // Returns false when the member's plugins rejected the replay or answered
  // it with further doc changes: either way its doc no longer matches.
  apply_remote: (tr: Transaction) => boolean;
  resync: (doc: ProseNode) => void;
  // `saved_doc` is the document that `saved_markdown` stands for, if the source
  // knows it. A member with the same document takes that text as its own, so
  // another style of its serializer does not count as a change.
  adopt_baseline: (saved_markdown: string, saved_doc?: ProseNode) => void;
  // Pushes an edit still pending outside the ProseMirror doc (the source
  // editor's debounce) into it, and serializes the doc's pending change.
  flush_pending: () => void;
  // Brings a view that nobody shared yet up to the live content: in source
  // mode its ProseMirror doc trails the source editor by design.
  catch_up: () => void;
};

export type NoteDocumentHub = {
  attach: (note_path: string, member: NoteDocumentMember) => void;
  detach: (note_path: string, member: NoteDocumentMember) => void;
  rename: (
    old_note_path: string,
    new_note_path: string,
    member: NoteDocumentMember,
  ) => void;
  has_peers: (note_path: string, member: NoteDocumentMember) => boolean;
  live_snapshot: (note_path: string) => NoteDocumentSnapshot | null;
  broadcast_steps: (
    note_path: string,
    source: NoteDocumentMember,
    change: SharedDocChange,
  ) => void;
  resync_peers: (
    note_path: string,
    source: NoteDocumentMember,
    doc: ProseNode,
  ) => void;
  broadcast_baseline: (
    note_path: string,
    source: NoteDocumentMember,
    saved_markdown: string,
    saved_doc?: ProseNode,
  ) => void;
  flush_pending: (note_path: string) => void;
};

function replay_steps(
  peer: NoteDocumentMember,
  source: NoteDocumentMember,
  change: SharedDocChange,
): void {
  const tr = peer.get_state().tr;
  if (tr.doc.content.size !== change.before_size) {
    resync_peer(peer, source, "peer doc differs from the source's base");
    return;
  }
  for (const step of change.steps) {
    if (tr.maybeStep(step).failed) {
      resync_peer(peer, source, "step failed on peer");
      return;
    }
  }
  if (!peer.apply_remote(mark_remote_replay(tr))) {
    resync_peer(peer, source, "peer diverged while applying replay");
  }
}

function resync_peer(
  peer: NoteDocumentMember,
  source: NoteDocumentMember,
  reason: string,
): void {
  log.error("Resyncing note view from live document", { reason });
  peer.resync(source.get_state().doc);
}

export function create_note_document_hub(): NoteDocumentHub {
  const documents = new Map<string, Set<NoteDocumentMember>>();

  function has_peers(note_path: string, member: NoteDocumentMember): boolean {
    const members = documents.get(note_path);
    if (!members) return false;
    return members.size > (members.has(member) ? 1 : 0);
  }

  function for_each_peer(
    note_path: string,
    member: NoteDocumentMember,
    fn: (peer: NoteDocumentMember) => void,
  ) {
    const members = documents.get(note_path);
    if (!members) return;
    for (const peer of members) {
      if (peer !== member) fn(peer);
    }
  }

  function attach(note_path: string, member: NoteDocumentMember) {
    if (!note_path) return;
    const members = documents.get(note_path);
    if (members) {
      members.add(member);
    } else {
      documents.set(note_path, new Set([member]));
    }
  }

  function detach(note_path: string, member: NoteDocumentMember) {
    const members = documents.get(note_path);
    if (!members) return;
    members.delete(member);
    if (members.size === 0) documents.delete(note_path);
  }

  function flush_all(note_path: string) {
    const members = documents.get(note_path);
    if (!members) return;
    for (const member of members) member.flush_pending();
  }

  return {
    attach,
    detach,
    rename(old_note_path, new_note_path, member) {
      if (!documents.get(old_note_path)?.has(member)) return;
      detach(old_note_path, member);
      attach(new_note_path, member);
    },
    has_peers,
    // Callers ask before attaching, so a lone existing member means sharing
    // starts now and that member may still trail its source editor.
    live_snapshot(note_path) {
      const members = documents.get(note_path);
      const [first] = members ?? [];
      if (!members || !first) return null;
      if (members.size === 1) first.catch_up();
      flush_all(note_path);
      return first.get_snapshot();
    },
    broadcast_steps(note_path, source, change) {
      if (change.steps.length === 0) return;
      for_each_peer(note_path, source, (peer) => {
        replay_steps(peer, source, change);
      });
    },
    resync_peers(note_path, source, doc) {
      for_each_peer(note_path, source, (peer) => {
        peer.resync(doc);
      });
    },
    broadcast_baseline(note_path, source, saved_markdown, saved_doc) {
      for_each_peer(note_path, source, (peer) => {
        peer.adopt_baseline(saved_markdown, saved_doc);
      });
    },
    flush_pending: flush_all,
  };
}
