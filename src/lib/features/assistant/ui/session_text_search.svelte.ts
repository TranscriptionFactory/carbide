import { SvelteMap } from "svelte/reactivity";
import {
  find_excerpt,
  search_words,
} from "$lib/features/assistant/domain/session_search";
import type { AssistantSessionSummary } from "$lib/features/assistant/types/session";

export type SessionTextReader = (id: string) => Promise<string | null>;

type ReadText = { updated_at: number; text: string | null };

// Looks in the text of each chat, one chat at a time. A chat that is not loaded
// is a file, so the results arrive while the search runs. Texts stay for the
// next query, and a new query ends the search before it.
export class SessionTextSearch {
  readonly excerpts = new SvelteMap<string, string>();
  is_running = $state(false);
  unread_count = $state(0);
  private readonly texts = new Map<string, ReadText>();
  private last_run = 0;

  constructor(private readonly read_text: SessionTextReader) {}

  async run(query: string, sessions: AssistantSessionSummary[]): Promise<void> {
    this.last_run += 1;
    const run = this.last_run;
    const words = search_words(query);
    this.excerpts.clear();
    this.unread_count = 0;
    this.is_running = words.length > 0;
    if (words.length === 0) return;

    for (const session of sessions) {
      const known = this.known_text(session);
      const text = known ? known.text : await this.read(session);
      if (run !== this.last_run) return;
      if (text === null) {
        this.unread_count += 1;
        continue;
      }
      const excerpt = find_excerpt(session.title, text, words);
      if (excerpt !== null) this.excerpts.set(session.id, excerpt);
    }
    this.is_running = false;
  }

  stop(): void {
    this.last_run += 1;
    this.is_running = false;
  }

  private known_text({ id, updated_at }: AssistantSessionSummary) {
    const known = this.texts.get(id);
    return known?.updated_at === updated_at ? known : null;
  }

  private async read({
    id,
    updated_at,
  }: AssistantSessionSummary): Promise<string | null> {
    const text = await this.read_text(id);
    this.texts.set(id, { updated_at, text });
    return text;
  }
}
