import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { start_run_stream } from "$lib/features/assistant/application/run_stream";
import type { RunStarter } from "$lib/features/assistant/types/run";
import type { AssistantSessionPersistencePort } from "$lib/features/assistant/ports";
import type {
  AssistantMessage,
  AssistantSession,
  AssistantSessionSummary,
} from "$lib/features/assistant/types/session";
import {
  DamagedFileError,
  type StorageProblemNotice,
} from "$lib/features/assistant/types/storage_problem";
import {
  migrate_stored_session,
  sanitize_generated_title,
} from "$lib/features/assistant/types/assistant_session_model";
import { searchable_text } from "$lib/features/assistant/domain/session_search";

const log = create_logger("assistant_session_service");

const TITLE_EXCHANGE_LIMIT = 1000;
const TITLE_SYSTEM_PROMPT =
  "Reply with only a 2-4 word noun phrase title for this conversation. Sentence case. No punctuation, no quotes.";

// I4: sessions are the assistant's, whatever surface opened them. This owns
// reading and writing them plus the field migration every load runs through;
// retrieval never sees a stored session.
//
// No CRUD method throws: a chat that cannot reach disk must still answer, and
// the callers are UI actions with nowhere to put an exception. The notice tells
// the user about an index that was not read and a chat that was not saved.
export class AssistantSessionService {
  constructor(
    private readonly persistence_port: AssistantSessionPersistencePort,
    private readonly run_starter: RunStarter,
    private readonly notice?: StorageProblemNotice,
  ) {}

  async list_sessions(vault_id: string): Promise<AssistantSessionSummary[]> {
    try {
      const summaries = await this.persistence_port.list_sessions(vault_id);
      this.notice?.recovered("read", vault_id);
      return summaries;
    } catch (err) {
      this.notice?.failed("read", vault_id, err);
      log.warn("Assistant list_sessions failed", { error: error_message(err) });
      return [];
    }
  }

  // The one hydration boundary (R3/I8). migrate_stored_session fills fields
  // that predate their own existence and upgrades a legacy single-string
  // scope; dropping it loses sessions silently, because it migrates optional
  // fields and the load still typechecks without them.
  async load_session(
    vault_id: string,
    id: string,
  ): Promise<AssistantSession | null> {
    try {
      const stored = await this.persistence_port.load_session(vault_id, id);
      return stored ? migrate_stored_session(stored) : null;
    } catch (err) {
      log.warn("Assistant load_session failed", { error: error_message(err) });
      return null;
    }
  }

  // The text that a search looks in, or null when the chat cannot be read.
  async read_text(vault_id: string, id: string): Promise<string | null> {
    const session = await this.load_session(vault_id, id);
    return session ? searchable_text(session.messages) : null;
  }

  async save_session(
    vault_id: string,
    session: AssistantSession,
  ): Promise<void> {
    try {
      await this.past_damaged_index(vault_id, () =>
        this.persistence_port.save_session(vault_id, session),
      );
      this.notice?.recovered("save", vault_id);
    } catch (err) {
      this.notice?.failed("save", vault_id, err);
      log.warn("Assistant save_session failed", { error: error_message(err) });
    }
  }

  // The adapter has replaced a damaged index when it reports one, so a second
  // try changes the new index.
  private async past_damaged_index(
    vault_id: string,
    change: () => Promise<void>,
  ): Promise<void> {
    try {
      await change();
    } catch (err) {
      if (!(err instanceof DamagedFileError)) throw err;
      this.notice?.failed("read", vault_id, err);
      await change();
    }
  }

  async delete_session(vault_id: string, id: string): Promise<void> {
    try {
      await this.past_damaged_index(vault_id, () =>
        this.persistence_port.delete_session(vault_id, id),
      );
    } catch (err) {
      log.warn("Assistant delete_session failed", {
        error: error_message(err),
      });
    }
  }

  async generate_title(
    provider_config: AiProviderConfig,
    messages: AssistantMessage[],
  ): Promise<string | null> {
    const user = messages.find((m) => m.role === "user");
    const assistant = messages.find((m) => m.role === "assistant");
    if (!user || !assistant) return null;
    const exchange =
      `User: ${user.content}\n\nAssistant: ${assistant.content}`.slice(
        0,
        TITLE_EXCHANGE_LIMIT,
      );
    try {
      const { events } = await start_run_stream(this.run_starter, {
        kind: "background",
        label: "Name this chat",
        provider: provider_config,
        request: {
          mode: "text",
          system_prompt: TITLE_SYSTEM_PROMPT,
          messages: [{ role: "user", content: exchange }],
        },
      });
      let text = "";
      for await (const event of events) {
        if (event.type === "text") text += event.text;
        else if (event.type === "error") return null;
        // Half a title is not a title. A stopped run writes nothing rather
        // than naming the chat after whatever arrived first.
        else if (event.type === "end" && event.outcome.status === "aborted") {
          return null;
        }
      }
      return sanitize_generated_title(text);
    } catch (err) {
      log.warn("Assistant title generation failed", {
        error: error_message(err),
      });
      return null;
    }
  }
}
