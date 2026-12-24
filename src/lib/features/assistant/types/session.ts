// C1 contracts — frozen for the cycle (E1). A lane needing a change files it
// to the orchestrator instead of editing.
//
// One session model for every conversational AI surface (I4): the chat panel,
// inline ⌁ history, and note-scoped threads are renderings of the same live
// object, never copies. Message shapes mirror rag's today; AU-010 re-points
// rag to these so there is a single source, and C3's inversion (AU-040/050)
// leaves them living here.

import type {
  PermissionOptionSpec,
  ToolContent,
  ToolKind,
  ToolLocation,
} from "$lib/features/assistant/types/agent_events";
import type { KeywordOnlyReason } from "$lib/shared/types/search";

// The prompt that gated a tool call, persisted with the transcript so reloads
// show settled outcomes and an orphaned prompt can render "no longer active".
export type AssistantToolPermission = {
  request_id: string;
  options: PermissionOptionSpec[];
  resolved?: { outcome: string; auto: boolean };
};

export type AssistantSessionKind = "inline" | "note" | "chat";

export type AssistantTitleSource = "derived" | "generated" | "manual";

export type AssistantChatMode = "ask" | "agent";

// `notes` (C3 amendment, AU-050) holds whole note paths, not prefixes: it is
// how the composer's "this note" chip narrows a chat to the note it was armed
// on. Snapshotted at the moment the chip is turned on rather than tracking the
// active note, because a session persists this and a live binding would
// silently restate what every past turn in it searched.
export type AssistantScope = {
  folders?: string[];
  tags?: string[];
  bases?: string[];
  notes?: string[];
};

export function scope_is_empty(scope: AssistantScope): boolean {
  return !(
    scope.folders?.length ||
    scope.tags?.length ||
    scope.bases?.length ||
    scope.notes?.length
  );
}

export type AssistantRole = "user" | "assistant" | "tool";

export type AssistantCitation = {
  index: number;
  note_path: string;
  title: string;
};

// chars_used/chars_available are the Ask-mode retrieval budget in characters —
// how much retrieved vault text was assembled, not the model's token window.
// Optional: sessions persisted before the meter landed carry neither, and a
// turn assembled without a budget has no denominator.
export type AssistantContextStats = {
  retrieved: number;
  used: number;
  truncated: number;
  chars_used?: number;
  chars_available?: number;
  dropped_mentions?: string[];
  // Set when keywords alone found the retrieved notes.
  keyword_only?: KeywordOnlyReason;
};

// id/kind/locations/content are optional so sessions persisted before the
// ACP vocabulary landed load untouched. Persisted as folded — content is
// capped at fold time, which is what bounds the session file.
export type AssistantToolEvent = {
  name: string;
  input_summary: string;
  paths?: string[];
  ok?: boolean;
  result_summary?: string | null;
  id?: string;
  kind?: ToolKind;
  locations?: ToolLocation[];
  content?: ToolContent[];
  permission?: AssistantToolPermission;
};

export type AssistantToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type AssistantTurnTarget = {
  kind: "note" | "document";
  path: string;
  title: string;
};

// How a user message was run, so a retry repeats that and not the mode the
// composer shows at the time.
export type AssistantTurnRun =
  // `open_note` is the path that an agent turn named, so a retry names it too.
  | { kind: AssistantChatMode; open_note?: string }
  | { kind: "edit"; target: AssistantTurnTarget };

export type AssistantMessage = {
  id: string;
  role: AssistantRole;
  content: string;
  citations: AssistantCitation[];
  context_stats?: AssistantContextStats;
  reasoning?: string;
  tool_events?: AssistantToolEvent[];
  tool_calls?: AssistantToolCall[];
  tool_call_id?: string;
  // On user messages only. Absent in sessions saved before it existed.
  run?: AssistantTurnRun;
  error?: string;
  error_detail?: string;
  // A turn the user stopped is not a turn that failed. `error` is the only
  // other status field, and reusing it here would re-merge the two states the
  // run stream exists to keep apart (C1 amendment D1-4).
  stopped?: boolean;
  // How long the turn took, from the question to its end. Absent in sessions
  // saved before it existed.
  duration_ms?: number;
  // On the reply of an agent run: the run, and the files that it wrote.
  run_id?: string;
  changed_files?: string[];
  // The app wrote this about the turn. It is not the agent's reply.
  notice?: boolean;
};

// A turn that ran tools or reasoned before it stopped is worth keeping even
// with no text: the trail is the only record of what the agent touched. One
// with nothing in it is an empty bubble.
export function has_turn_evidence(message: AssistantMessage): boolean {
  return (
    message.content !== "" ||
    (message.tool_events?.length ?? 0) > 0 ||
    (message.reasoning ?? "") !== ""
  );
}

// The model that the user picked for one chat. It belongs to a provider: another
// provider runs with its own model.
export type AssistantModelChoice = {
  provider_id: string;
  model: string;
};

export type AssistantSessionSummary = {
  id: string;
  kind: AssistantSessionKind;
  title: string;
  created_at: number;
  updated_at: number;
};

// Flat rather than discriminated by kind: promote keeps kind + history (R3),
// so every kind must be able to carry the full conversational state. Fields a
// kind does not use hold their defaults.
export type AssistantSession = AssistantSessionSummary & {
  title_source: AssistantTitleSource;
  provider_id: string;
  messages: AssistantMessage[];
  origin: { note_path?: string };
  scope: AssistantScope;
  mode: AssistantChatMode;
  // Live consent for agent turns. Persists with the session (so reopening a
  // long conversation does not silently revoke it) but is never seeded from a
  // global default — a new session always starts off.
  auto_approve: boolean;
  changed_files: string[];
  agent_session_id?: string;
  model_choice?: AssistantModelChoice;
  // Set when the user removed the open note from the agent turns of this chat.
  omit_open_note?: boolean;
};

export function to_assistant_session_summary(
  session: AssistantSession,
): AssistantSessionSummary {
  return {
    id: session.id,
    kind: session.kind,
    title: session.title,
    created_at: session.created_at,
    updated_at: session.updated_at,
  };
}
