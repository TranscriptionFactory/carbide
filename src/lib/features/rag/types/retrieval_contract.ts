import type { KeywordOnlyReason } from "$lib/shared/types/search";

// Rag's own copy of the retrieval contract. Declared structurally rather than
// imported: the assistant slice declares the port, the DI root builds an object
// literal over this service, and rag never names the assistant's types. Same
// arrangement as RagReadiness alongside RetrievalReadiness.

// Values arrive normalized — the composer canonicalizes them via
// to_retrieval_scope, whose branded return type is the compiler-enforced
// precondition. Folder prefixes therefore already carry their trailing slash,
// which is why matching here is a bare startsWith.
// `notes` holds whole note paths and is matched exactly, which is why it needs
// no counterpart to the folder normalization above.
export type RetrievalScope = {
  folders?: string[];
  tags?: string[];
  bases?: string[];
  notes?: string[];
};

export type RetrievalRequest = {
  query: string;
  pinned_titles: string[];
  boost_paths: string[];
  scope?: RetrievalScope;
  limit?: number;
};

export type RetrievedNote = {
  id: string;
  note_path: string;
  title: string;
  markdown: string;
  score: number;
  source_tag: string;
  sections: { start_line: number; end_line: number }[];
  // The lines of `markdown` that the search matched, the best match first.
  matched_lines: { start_line: number; end_line: number }[];
};

// The time of writing that the question asks for. `applied` is false when no
// note matched inside it and the search ran over all dates. `keyword_only` is
// true when only words were compared inside it, so a miss there proves nothing.
export type RetrievalDateWindow = {
  start_ms: number;
  end_ms: number;
  applied: boolean;
  keyword_only: boolean;
};

// `keyword_only` is absent when the embedding model took part in the search, and
// when the notes were listed by date because the question names no topic.
// `unread_mentions` holds the titles of mentioned notes that gave no text, and
// the mentions that match no note.
export type RetrievalOutcome =
  | {
      status: "hits";
      pinned: RetrievedNote[];
      retrieved: RetrievedNote[];
      unread_mentions?: string[];
      date_window?: RetrievalDateWindow;
      keyword_only?: KeywordOnlyReason | undefined;
    }
  | {
      status: "empty";
      unread_mentions?: string[];
      keyword_only?: KeywordOnlyReason | undefined;
    }
  | { status: "scope_filtered"; unread_mentions?: string[] }
  | { status: "no_vault" }
  | { status: "search_failed" }
  | { status: "scope_failed"; scope_label: string };
