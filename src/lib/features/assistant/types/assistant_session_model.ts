import type {
  AssistantScope,
  AssistantSession,
  AssistantSessionSummary,
} from "$lib/features/assistant/types/session";

const MAX_TITLE_LENGTH = 60;

export function derive_session_title(content: string): string {
  const trimmed = content.trim().replace(/\s+/g, " ");
  if (trimmed === "") return "New chat";
  if (trimmed.length <= MAX_TITLE_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_TITLE_LENGTH).trimEnd()}…`;
}

export function should_autotitle(session: AssistantSession): boolean {
  return session.title_source === "derived";
}

function strip_quotes(text: string): string {
  return text
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .trim();
}

function strip_title_markdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/, "")
    .replace(/(\*{1,3}|`+)(?=\S)(.*?\S)\1/g, "$2");
}

export function sanitize_generated_title(raw: string): string | null {
  const stripped = strip_quotes(strip_title_markdown(strip_quotes(raw)));
  if (/^[*#`\s]*$/.test(stripped)) return null;
  if (stripped.includes("\n")) return null;
  if (stripped.length > MAX_TITLE_LENGTH) return null;
  return stripped;
}

type MigratedField =
  | "kind"
  | "title_source"
  | "origin"
  | "mode"
  | "auto_approve"
  | "changed_files";

// `permission_mode` is not a live field — it is what the Safe | Power control
// wrote before consent became `auto_approve`. Declared here because this type
// is the description of what is on disk, and a cast at the read site would let
// a drifted value silently hydrate as "no consent".
type LegacyField = { permission_mode?: "safe" | "power" };

export type StoredAssistantSession = Omit<AssistantSession, MigratedField> &
  Partial<Pick<AssistantSession, MigratedField>> &
  LegacyField;

// The one hydration boundary. Files written before a field existed are missing
// it, so every session reaches the store complete — `kind` is "chat" because
// rag only ever persisted chats.
//
// Every migrated field is OPTIONAL on StoredAssistantSession, which is exactly
// why losing this call would be silent: the load path still typechecks, and
// sessions merely stop matching of_kind("chat") and vanish from the list.
export function migrate_session_fields(
  session: StoredAssistantSession,
): AssistantSession {
  const { permission_mode, ...rest } = session;
  return {
    ...rest,
    kind: session.kind ?? "chat",
    title_source: session.title_source ?? "derived",
    origin: session.origin ?? {},
    mode: session.mode ?? "ask",
    // S13: sessions written under the Safe | Power control carry
    // permission_mode. Power was the only value that meant "do not ask", so
    // it is the only one that hydrates as consent. Destructured out above so
    // the dead key stops being rewritten into every later save.
    auto_approve: session.auto_approve ?? permission_mode === "power",
    changed_files: session.changed_files ?? [],
  };
}

// Both halves of the hydration boundary in one call, so every read path
// (startup list, on-demand body load) migrates identically.
export function migrate_stored_session(
  session: StoredAssistantSession,
): AssistantSession {
  return migrate_session_fields({
    ...session,
    scope: migrate_scope(session.scope),
  });
}

// The list entry the store holds until a body is loaded on demand. The
// migrator owns the body defaults; `attach_body` replaces the whole record,
// so nothing here is ever persisted.
export function stub_session_from_summary(
  summary: AssistantSessionSummary,
): AssistantSession {
  return migrate_session_fields({
    ...summary,
    provider_id: "",
    messages: [],
    scope: {},
  });
}

function to_scope_list(values: unknown, legacy: unknown): string[] {
  const raw = Array.isArray(values)
    ? values
    : typeof legacy === "string"
      ? [legacy]
      : [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

// The scope half of the same hydration boundary: sessions written when a scope
// held a single `folder`/`tag` string rather than an array. Travels with the
// loader that calls it rather than staying with retrieval's scope filtering,
// which never sees a stored session.
export function migrate_scope(raw: unknown): AssistantScope {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const scope: AssistantScope = {};
  const folders = to_scope_list(record.folders, record.folder);
  const tags = to_scope_list(record.tags, record.tag);
  const bases = to_scope_list(record.bases, undefined);
  const notes = to_scope_list(record.notes, undefined);
  if (folders.length) scope.folders = folders;
  if (tags.length) scope.tags = tags;
  if (bases.length) scope.bases = bases;
  if (notes.length) scope.notes = notes;
  return scope;
}
