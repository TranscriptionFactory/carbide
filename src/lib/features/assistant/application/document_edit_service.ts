import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { create_logger } from "$lib/shared/utils/logger";
import type { RunHandle, RunStarter } from "$lib/features/assistant/types/run";
import { start_run_stream } from "$lib/features/assistant/application/run_stream";
import {
  build_document_edit_prompt,
  build_note_edit_prompt,
} from "$lib/features/assistant/domain/edit_target_prompt";
import {
  apply_edit_blocks,
  parse_edit_blocks,
} from "$lib/features/assistant/domain/edit_blocks";

const log = create_logger("document_edit_service");

export type EditOpenTabTarget = {
  kind: "note" | "document";
  path: string;
  title: string;
  content: string;
};

export type EditOpenTabRequest = {
  provider_config: AiProviderConfig;
  target: EditOpenTabTarget;
  instructions: string;
  on_run_started?: (handle: RunHandle) => void;
};

// `draft` is the target content with the reply's edit blocks applied.
// `stopped` and `empty` are distinct non-results: neither may become a
// proposal — a partial or vacuous stream must never turn into a whole-file
// rewrite. `no_edits` carries the model's reason for proposing nothing.
export type EditOpenTabResult =
  | { status: "done"; draft: string }
  | { status: "no_edits"; reply: string }
  | { status: "stopped" }
  | { status: "empty" }
  | { status: "error"; message: string; detail?: string };

// Runs through start_run_stream so Stop and presence come for free (I1) —
// no AbortController here.
export class DocumentEditService {
  constructor(private readonly run_starter: RunStarter) {}

  async edit(request: EditOpenTabRequest): Promise<EditOpenTabResult> {
    const { target } = request;
    const prompt =
      target.kind === "document"
        ? build_document_edit_prompt({
            file_path: target.path,
            file_title: target.title,
            content: target.content,
            instructions: request.instructions,
          })
        : build_note_edit_prompt({
            note_path: target.path,
            content: target.content,
            instructions: request.instructions,
          });

    const { handle, events } = await start_run_stream(this.run_starter, {
      kind: "note",
      label: request.instructions,
      provider: request.provider_config,
      origin: target.kind === "note" ? { note_path: target.path } : {},
      request: {
        mode: "text",
        system_prompt: "",
        messages: [{ role: "user", content: prompt }],
      },
    });
    request.on_run_started?.(handle);

    let output = "";
    try {
      for await (const event of events) {
        if (event.type === "text") {
          output += event.text;
        } else if (event.type === "end") {
          if (event.outcome.status === "aborted") return { status: "stopped" };
          if (event.outcome.status === "error") {
            const { message, detail } = event.outcome.error;
            log.warn("AI edit failed", { error: message, detail });
            return {
              status: "error",
              message,
              ...(detail !== message ? { detail } : {}),
            };
          }
        }
      }
      if (output.trim() === "") return { status: "empty" };
      return draft_from_reply(request, output);
    } finally {
      handle.stop();
    }
  }
}

function draft_from_reply(
  request: EditOpenTabRequest,
  reply: string,
): EditOpenTabResult {
  const parsed = parse_edit_blocks(reply);
  if (parsed.status === "no_edits") return parsed;
  const provider = request.provider_config.name;
  const { title } = request.target;
  if (parsed.status === "malformed") {
    return {
      status: "error",
      message: `${provider} replied with an incomplete edit block, so no changes to ${title} were proposed.`,
    };
  }
  const applied = apply_edit_blocks(request.target.content, parsed.blocks);
  if (applied.status === "failed") {
    return {
      status: "error",
      message: `${provider}'s edits do not match ${title}, so no changes were proposed. ${applied.message}`,
    };
  }
  return { status: "done", draft: applied.content };
}
