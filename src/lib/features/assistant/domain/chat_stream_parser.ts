import { MarkdownJoiner } from "$lib/features/ai";
import { resolve_citations } from "$lib/features/assistant/domain/chat_citations";
import type { AssistantCitation } from "$lib/features/assistant/types/session";
import type { AssistantChatStreamEvent } from "$lib/features/assistant/types/chat_stream";

const COMPLETE_PARAGRAPHS = /^[\s\S]*\n[ \t\r]*\n/;

export class ChatStreamParser {
  private readonly joiner = new MarkdownJoiner();
  private readonly seen = new Set<number>();
  private answer = "";
  private settled_length = 0;

  constructor(private readonly citation_map: Map<number, AssistantCitation>) {}

  push(chunk: string): AssistantChatStreamEvent[] {
    const text_events = this.emit_text(this.joiner.process_chunk(chunk));
    // Later text can still turn a marker into code or a link until its
    // paragraph ends, and an emitted citation cannot be taken back.
    const settled = COMPLETE_PARAGRAPHS.exec(this.answer)?.[0] ?? "";
    if (settled.length === this.settled_length) return text_events;
    this.settled_length = settled.length;
    return [...text_events, ...this.emit_citations(settled)];
  }

  flush(): AssistantChatStreamEvent[] {
    return [
      ...this.emit_text(this.joiner.flush()),
      ...this.emit_citations(this.answer),
    ];
  }

  private emit_text(text: string): AssistantChatStreamEvent[] {
    if (text === "") return [];
    this.answer += text;
    return [{ type: "text", text }];
  }

  private emit_citations(text: string): AssistantChatStreamEvent[] {
    const events: AssistantChatStreamEvent[] = [];
    for (const citation of resolve_citations(text, this.citation_map)) {
      if (this.seen.has(citation.index)) continue;
      this.seen.add(citation.index);
      events.push({ type: "citation", citation });
    }
    return events;
  }
}
