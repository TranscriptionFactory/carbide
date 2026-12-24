import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import type { AiImagePart } from "$lib/features/ai";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { HitSource, KeywordOnlyReason } from "$lib/shared/types/search";
import type {
  MemoryIndexPort,
  RetrievalPort,
} from "$lib/features/assistant/ports";
import type {
  RetrievalReadiness,
  RetrievedNote,
} from "$lib/features/assistant/types/retrieval";
import type {
  AssistantMessage,
  AssistantScope,
} from "$lib/features/assistant/types/session";
import type {
  AssistantChatStreamEvent,
  AssistantRetrievedContext,
} from "$lib/features/assistant/types/chat_stream";
import type { RunHandle, RunStarter } from "$lib/features/assistant/types/run";
import type { ResolvedAttachment } from "$lib/features/assistant/types/attachment";
import { start_run_stream } from "$lib/features/assistant/application/run_stream";
import {
  assemble_context,
  DEFAULT_CONTEXT_BUDGET,
  type AssembledBlock,
  type ContextAssembly,
  type ContextBudget,
} from "$lib/features/assistant/domain/context_assembler";
import type { ContextBlock } from "$lib/features/assistant/domain/context_source";
import { extract_line_range } from "$lib/features/assistant/domain/context_window";
import { build_chat_prompt } from "$lib/features/assistant/domain/chat_prompt_builder";
import { build_citation_map } from "$lib/features/assistant/domain/chat_citations";
import { ChatStreamParser } from "$lib/features/assistant/domain/chat_stream_parser";
import { rewrite_query } from "$lib/features/assistant/domain/query_rewriter";
import { parse_mentions } from "$lib/features/assistant/domain/mention_tokens";
import {
  scope_phrase,
  to_retrieval_scope,
} from "$lib/features/assistant/domain/chat_scope";
import { KEYWORD_ONLY_CAUSES } from "$lib/features/assistant/domain/keyword_only_causes";
import type { AssistantCitation } from "$lib/features/assistant/types/session";

const log = create_logger("assistant_chat_service");

const DEFAULT_RETRIEVE_LIMIT = 15;
const MEMORY_RETRIEVE_LIMIT = 5;
const MIN_SECTION_SLICE_CHARS = 20;
const PINNED_SOURCE = "pinned";
const MEMORY_SOURCE = "memory";
const RETRIEVED_SOURCE = "retrieved";
const VAULT_DEDUP_GROUP = "vault";

const SCOPE_FILTERED_MESSAGE =
  "I found matching notes, but your active scope filtered them all out. Try widening or clearing the scope.";

// source_tag carries the HitSource this block was retrieved by.
function to_contexts(blocks: AssembledBlock[]): AssistantRetrievedContext[] {
  return blocks.map((block) => ({
    index: block.index,
    note_path: block.note_path ?? "",
    title: block.title,
    text: block.text,
    score: block.score,
    source: block.source_tag as HitSource,
    truncated: block.truncated,
  }));
}

// Every note we read, whether or not the budget kept it — the pre-assembly
// count the sources event has always reported.
function distinct_note_paths(assembly: ContextAssembly): number {
  const paths = new Set<string>();
  for (const block of assembly.blocks) {
    if (block.note_path !== null) paths.add(block.note_path);
  }
  for (const dropped of assembly.dropped) {
    if (dropped.note_path !== null) paths.add(dropped.note_path);
  }
  return paths.size;
}

function dropped_mention_titles(
  assembly: ContextAssembly,
  pinned_blocks: ContextBlock[],
): string[] {
  const dropped = new Set(
    assembly.dropped
      .filter((block) => block.reason === "budget_exhausted")
      .map((block) => block.id),
  );
  return pinned_blocks
    .filter((block) => dropped.has(block.id))
    .map((block) => block.title);
}

function no_results_message(scope: AssistantScope | undefined): string {
  const is_scoped = Object.values(scope ?? {}).some(
    (values) => values.length > 0,
  );
  const place = scope && is_scoped ? scope_phrase(scope) : "your vault";
  return `I couldn't find anything in ${place} that answers that.`;
}

function with_keyword_only_cause(
  text: string,
  reason: KeywordOnlyReason | undefined,
): string {
  if (!reason) return text;
  const cause = KEYWORD_ONLY_CAUSES[reason];
  return `${text} Only a keyword search ran: ${cause.charAt(0).toLowerCase()}${cause.slice(1)}`;
}

function with_dropped_mentions(text: string, titles: string[] = []): string {
  return titles.length === 0
    ? text
    : `${text}\n\nMentioned but not sent: ${titles.join(", ")}.`;
}

function to_citation(context: AssistantRetrievedContext): AssistantCitation {
  return {
    index: context.index,
    note_path: context.note_path,
    title: context.title,
  };
}

// Slicing is a budget decision, so it happens here rather than behind the port.
// Tiny slices fall back to the whole note so a heading-only match still carries
// useful context when the assembler has room for it.
function to_block(note: RetrievedNote, pinned: boolean): ContextBlock | null {
  const section_text = note.sections
    .map((section) =>
      extract_line_range(note.markdown, section.start_line, section.end_line),
    )
    .filter((text) => text.trim().length > 0)
    .join("\n\n");
  const text =
    note.sections.length === 0 ||
    section_text.trim().length < MIN_SECTION_SLICE_CHARS
      ? note.markdown
      : section_text;
  if (text.trim().length === 0) return null;
  return {
    id: note.id,
    note_path: note.note_path,
    title: note.title,
    text,
    score: note.score,
    source_tag: note.source_tag,
    pinned,
  };
}

function to_blocks(notes: RetrievedNote[], pinned: boolean): ContextBlock[] {
  return notes
    .map((note) => to_block(note, pinned))
    .filter((block): block is ContextBlock => block !== null);
}

export type AssistantChatQueryInput = {
  question: string;
  provider_config: AiProviderConfig;
  history?: AssistantMessage[];
  scope?: AssistantScope;
  retrieve_limit?: number;
  assembler_options?: Partial<ContextBudget>;
  history_token_budget?: number;
  image_parts?: AiImagePart[];
  // The chat session the run belongs to. The service cannot reach the chat
  // store, so the id is threaded in from the caller; a surface with no session
  // (the MCP bridge) omits it and its run stays unopenable, correctly.
  session_id?: string;
  // Attached open-tab document (pin 5). Outside the retrieval budget — the
  // legacy panel sent the whole document, and budgeting it here would
  // silently drop the exact content the user pointed at.
  attachment?: ResolvedAttachment;
  // The kernel owns cancellation, so a caller that needs a Stop takes the
  // handle rather than pushing a signal down.
  on_run_started?: (handle: RunHandle) => void;
};

export class AssistantChatService {
  constructor(
    private readonly retrieval: RetrievalPort,
    private readonly memory_index: MemoryIndexPort,
    private readonly run_starter: RunStarter,
    private readonly active_vault_id: () => string | null,
  ) {}

  check_readiness(): Promise<RetrievalReadiness> {
    return this.retrieval.check_readiness();
  }

  async *query(
    input: AssistantChatQueryInput,
  ): AsyncGenerator<AssistantChatStreamEvent> {
    const vault_id = this.active_vault_id();
    const { mentions, cleaned_question } = parse_mentions(input.question);

    const rewrite = rewrite_query({
      question: cleaned_question,
      history: input.history ?? [],
    });

    const [outcome, memory_blocks] = await Promise.all([
      this.retrieval.retrieve({
        query: rewrite.query,
        pinned_titles: mentions,
        boost_paths: rewrite.boost_paths,
        ...(input.scope ? { scope: to_retrieval_scope(input.scope) } : {}),
        ...(input.retrieve_limit === undefined
          ? {}
          : { limit: input.retrieve_limit }),
      }),
      this.retrieve_memories(rewrite.query),
    ]);

    if (outcome.status === "no_vault") {
      yield { type: "error", error: "No active vault" };
      return;
    }
    if (outcome.status === "search_failed") {
      yield { type: "error", error: "Search failed. Try again." };
      return;
    }
    if (outcome.status === "scope_failed") {
      yield {
        type: "error",
        error: `Couldn't apply the ${outcome.scope_label} scope filter, so I stopped instead of searching outside your scope. Try again.`,
      };
      return;
    }
    // With an attachment, a retrieval non-result no longer ends the turn:
    // the question runs on the attachment alone.
    if (outcome.status === "scope_filtered" && !input.attachment) {
      yield {
        type: "text",
        text: with_dropped_mentions(
          SCOPE_FILTERED_MESSAGE,
          outcome.unread_mentions,
        ),
      };
      yield { type: "done" };
      return;
    }
    if (outcome.status === "empty" && !input.attachment) {
      yield* this.no_results(outcome, input.scope);
      return;
    }

    let contexts: AssistantRetrievedContext[] = [];
    let has_retrieved_note = false;
    if (outcome.status === "hits") {
      const budget = { ...DEFAULT_CONTEXT_BUDGET, ...input.assembler_options };
      const pinned_blocks = to_blocks(outcome.pinned, true);
      const retrieved_blocks = to_blocks(outcome.retrieved, false);
      if (
        pinned_blocks.length +
          memory_blocks.length +
          retrieved_blocks.length ===
          0 &&
        !input.attachment
      ) {
        yield* this.no_results(outcome, input.scope);
        return;
      }

      const pinned_paths = new Set(
        outcome.pinned.map((note) => note.note_path),
      );

      const assembly = assemble_context(
        [
          {
            id: PINNED_SOURCE,
            dedup_group: VAULT_DEDUP_GROUP,
            blocks: pinned_blocks,
          },
          {
            id: MEMORY_SOURCE,
            dedup_group: VAULT_DEDUP_GROUP,
            max_blocks: MEMORY_RETRIEVE_LIMIT,
            blocks: memory_blocks,
          },
          {
            id: RETRIEVED_SOURCE,
            dedup_group: VAULT_DEDUP_GROUP,
            max_blocks: input.retrieve_limit ?? DEFAULT_RETRIEVE_LIMIT,
            blocks: retrieved_blocks,
          },
        ],
        budget,
      );
      contexts = to_contexts(assembly.blocks);
      has_retrieved_note = assembly.blocks.some(
        (block) => block.source_id === RETRIEVED_SOURCE,
      );
      const dropped_mentions = [
        ...(outcome.unread_mentions ?? []),
        ...dropped_mention_titles(assembly, pinned_blocks),
      ];

      yield {
        type: "sources",
        stats: {
          retrieved: distinct_note_paths(assembly),
          used: contexts.length,
          truncated: assembly.stats.truncated,
          chars_used: assembly.stats.chars_used,
          ...(assembly.stats.chars_available === null
            ? {}
            : { chars_available: assembly.stats.chars_available }),
          ...(dropped_mentions.length > 0 ? { dropped_mentions } : {}),
          ...(has_retrieved_note && outcome.keyword_only
            ? { keyword_only: outcome.keyword_only }
            : {}),
        },
        sources: contexts.map((c) => ({
          note_path: c.note_path,
          title: c.title,
          score: c.score,
          truncated: c.truncated === true,
          pinned: pinned_paths.has(c.note_path),
        })),
      };
    } else if (outcome.unread_mentions) {
      yield {
        type: "sources",
        stats: {
          retrieved: 0,
          used: 0,
          truncated: 0,
          dropped_mentions: outcome.unread_mentions,
        },
        sources: [],
      };
    }

    const { system_prompt, history, user_prompt } = build_chat_prompt({
      question: cleaned_question,
      contexts,
      ...(outcome.status === "hits" && outcome.date_window
        ? { date_window: outcome.date_window, has_retrieved_note }
        : {}),
      history: input.history ?? [],
      ...(input.history_token_budget === undefined
        ? {}
        : { history_token_budget: input.history_token_budget }),
      ...(input.attachment ? { attachment: input.attachment } : {}),
    });

    const parser = new ChatStreamParser(
      build_citation_map(contexts.map(to_citation)),
    );

    // The kernel gives a run the path of the vault that is open when it starts,
    // and these contexts belong to the vault the question was asked in.
    if (this.active_vault_id() !== vault_id) return;

    const { handle, events } = await start_run_stream(this.run_starter, {
      kind: "chat",
      label: cleaned_question,
      provider: input.provider_config,
      request: {
        mode: "text",
        system_prompt,
        messages: [
          ...history,
          {
            role: "user",
            content: input.image_parts?.length
              ? [{ type: "text", text: user_prompt }, ...input.image_parts]
              : user_prompt,
          },
        ],
      },
      ...(input.session_id ? { origin: { session_id: input.session_id } } : {}),
    });
    input.on_run_started?.(handle);

    try {
      yield { type: "generating" };
      for await (const event of events) {
        if (event.type === "text") {
          yield* parser.push(event.text);
        } else if (event.type === "reasoning") {
          yield { type: "reasoning", text: event.text };
        } else if (event.type === "end" && event.outcome.status === "error") {
          // The kernel humanized this already; it is the single choke point.
          const { message, detail } = event.outcome.error;
          log.warn("Chat stream failed", { error: message, detail });
          yield* parser.flush();
          yield {
            type: "error",
            error: message,
            ...(detail && detail !== message ? { detail } : {}),
          };
          return;
        } else if (event.type === "end" && event.outcome.status === "aborted") {
          // Keep what the model said, but never report done: a stopped answer
          // must not render as a complete one.
          yield* parser.flush();
          return;
        }
      }

      yield* parser.flush();
      yield { type: "done" };
    } finally {
      handle.stop();
    }
  }

  // Memories are ordinary notes, so they come back through the same retrieval
  // port as everything else — scoped to the paths the index tags `memory: true`.
  // A memory failure must never cost the user the answer, so it degrades to
  // "no memories" rather than surfacing as an error.
  private async retrieve_memories(query: string): Promise<ContextBlock[]> {
    try {
      const paths = await this.memory_index.list_memory_paths();
      if (paths.length === 0) return [];

      const outcome = await this.retrieval.retrieve({
        query,
        pinned_titles: [],
        boost_paths: [],
        scope: to_retrieval_scope({ notes: paths }),
        limit: MEMORY_RETRIEVE_LIMIT,
      });
      return outcome.status === "hits"
        ? to_blocks(outcome.retrieved, false)
        : [];
    } catch (err) {
      log.warn("Memory retrieval failed; answering without memories", {
        error: error_message(err),
      });
      return [];
    }
  }

  private async *no_results(
    outcome: {
      unread_mentions?: string[];
      keyword_only?: KeywordOnlyReason | undefined;
    },
    scope: AssistantScope | undefined,
  ): AsyncGenerator<AssistantChatStreamEvent> {
    const readiness = await this.check_readiness();
    const text =
      readiness.state === "indexing"
        ? `I couldn't find anything yet — your vault is still being indexed (${readiness.embedded} of ${readiness.total} notes). Try again once indexing finishes.`
        : no_results_message(scope);
    yield {
      type: "text",
      text: with_dropped_mentions(
        with_keyword_only_cause(text, outcome.keyword_only),
        outcome.unread_mentions,
      ),
    };
    yield { type: "done" };
  }
}
