import { invoke } from "@tauri-apps/api/core";
import { APP_DIR } from "$lib/shared/constants/special_folders";
import {
  create_vault_queue,
  read_json,
  read_json_or_set_aside,
  to_json,
  write_text,
} from "$lib/features/assistant/adapters/vault_json";
import { is_record } from "$lib/features/assistant/domain/proposal_storage";
import { to_assistant_session_summary } from "$lib/features/assistant/types/session";
import type { AssistantSessionPersistencePort } from "$lib/features/assistant/ports";
import type {
  AssistantSession,
  AssistantSessionKind,
  AssistantSessionSummary,
} from "$lib/features/assistant/types/session";

const ASSISTANT_DIR = `${APP_DIR}/assistant`;
const INDEX_PATH = `${ASSISTANT_DIR}/index.json`;

// Pre-C1 sessions lived under rag/ and only ever held chats. Reads fall back
// here and copy the file into ASSISTANT_DIR on the spot, so the fallback is a
// one-way ramp paid once per session rather than two reads on every launch.
const LEGACY_DIR = `${APP_DIR}/rag`;
const LEGACY_INDEX_PATH = `${LEGACY_DIR}/index.json`;

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

// Files written before `kind` existed are missing it, in both the index and
// the session files themselves.
type StoredSummary = Omit<AssistantSessionSummary, "kind"> &
  Partial<Pick<AssistantSessionSummary, "kind">>;

type StoredSession = Omit<AssistantSession, "kind"> &
  Partial<Pick<AssistantSession, "kind">>;

function is_index(value: unknown): value is StoredSummary[] {
  return Array.isArray(value);
}

function is_session(value: unknown): value is StoredSession {
  return is_record(value);
}

function assert_safe_id(id: string): void {
  if (!SAFE_ID.test(id)) {
    throw new Error(`Invalid assistant session id: ${id}`);
  }
}

function session_path(id: string): string {
  assert_safe_id(id);
  return `${ASSISTANT_DIR}/sessions/${id}.json`;
}

function legacy_session_path(id: string): string {
  assert_safe_id(id);
  return `${LEGACY_DIR}/sessions/${id}.json`;
}

async function delete_file(
  vault_id: string,
  relative_path: string,
): Promise<void> {
  try {
    await invoke("delete_vault_file", {
      vaultId: vault_id,
      relativePath: relative_path,
    });
  } catch {
    // the file may already be gone; the index is the source of truth
  }
}

function sort_by_recency(
  summaries: AssistantSessionSummary[],
): AssistantSessionSummary[] {
  return [...summaries].sort((a, b) => b.updated_at - a.updated_at);
}

function stamp_kind<T extends { kind?: AssistantSessionKind }>(
  stored: T,
): T & { kind: AssistantSessionKind } {
  return { ...stored, kind: stored.kind ?? "chat" };
}

export function create_assistant_session_persistence_tauri_adapter(): AssistantSessionPersistencePort {
  // Each save rewrites a whole file, so the order on disk must be the call
  // order. A load is in the queue too: it can write a legacy copy.
  const in_order = create_vault_queue();

  async function read_index(
    vault_id: string,
  ): Promise<AssistantSessionSummary[]> {
    const stored =
      (await read_json_or_set_aside(vault_id, INDEX_PATH, is_index, [])) ??
      (await read_json(vault_id, LEGACY_INDEX_PATH, is_index)) ??
      [];
    return stored.map(stamp_kind);
  }

  async function update_index(
    vault_id: string,
    change: (index: AssistantSessionSummary[]) => AssistantSessionSummary[],
  ): Promise<void> {
    const index = change(await read_index(vault_id));
    await write_text(vault_id, INDEX_PATH, to_json(index));
  }

  async function read_session(
    vault_id: string,
    id: string,
  ): Promise<AssistantSession | null> {
    const current = await read_json(vault_id, session_path(id), is_session);
    if (current) return stamp_kind(current);
    const legacy = await read_json(
      vault_id,
      legacy_session_path(id),
      is_session,
    );
    if (!legacy) return null;
    const session = stamp_kind(legacy);
    try {
      await write_text(vault_id, session_path(id), to_json(session));
    } catch {
      // read-only vault: the body is still good, the copy retries next load
    }
    return session;
  }

  return {
    async list_sessions(vault_id) {
      return sort_by_recency(
        await in_order(vault_id, () => read_index(vault_id)),
      );
    },

    load_session(vault_id, id) {
      return in_order(vault_id, () => read_session(vault_id, id));
    },

    // The caller's session is live state, so its text is taken before the wait.
    async save_session(vault_id, session) {
      const path = session_path(session.id);
      const content = to_json(session);
      const summary = to_assistant_session_summary(session);
      await in_order(vault_id, async () => {
        await write_text(vault_id, path, content);
        await update_index(vault_id, (index) =>
          sort_by_recency([
            summary,
            ...index.filter((s) => s.id !== summary.id),
          ]),
        );
      });
    },

    async delete_session(vault_id, id) {
      await in_order(vault_id, async () => {
        await update_index(vault_id, (index) =>
          index.filter((s) => s.id !== id),
        );
        await delete_file(vault_id, session_path(id));
        await delete_file(vault_id, legacy_session_path(id));
      });
    },
  };
}
