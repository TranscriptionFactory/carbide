import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import type { VaultStore } from "$lib/features/vault";
import type { AiPort } from "$lib/features/ai/ports";
import { start_run_stream } from "$lib/features/assistant";
import type {
  RunHandle,
  RunKind,
  RunOrigin,
  RunStarter,
} from "$lib/features/assistant";
import type { SearchPort } from "$lib/features/search";
import type {
  AiCliProbe,
  AiDialogNoteContext,
  AiExecutionResult,
  AiMode,
  AiProviderConfig,
  AiVaultContext,
  AiVaultContextNote,
  VaultContextSettings,
} from "$lib/features/ai/domain/ai_types";
import { provider_command } from "$lib/features/ai/domain/ai_types";
import { build_ai_prompt } from "$lib/features/ai/domain/ai_prompt_builder";
import { build_editor_sources } from "$lib/features/ai/domain/ai_context_sources";
import { resolve_policy } from "$lib/shared/domain/prompt_recipes";
import { assemble_context } from "$lib/features/assistant";
import { as_note_path } from "$lib/shared/types/ids";
import type {
  AiStreamChunk,
  AiImagePart,
} from "$lib/features/ai/domain/ai_stream_types";
import { MarkdownJoiner } from "$lib/features/ai/domain/markdown_joiner";
import { humanize_ai_error } from "$lib/features/ai/domain/ai_error_messages";

const log = create_logger("ai_service");

type AiExecuteInput = {
  provider_config: AiProviderConfig;
  prompt: string;
  context: AiDialogNoteContext;
  mode: AiMode;
  timeout_seconds?: number | null;
  vault_context_settings?: VaultContextSettings;
};

function to_vault_context_note(n: {
  path: string;
  title: string;
  blurb: string;
}): AiVaultContextNote {
  return { path: n.path, title: n.title, blurb: n.blurb };
}

export class AiService {
  constructor(
    private readonly ai_port: AiPort,
    private readonly vault_store: VaultStore,
    private readonly run_starter: RunStarter,
    private readonly search_port?: SearchPort,
  ) {}

  async check_availability(config: AiProviderConfig): Promise<boolean> {
    return (await this.detect(config)).status === "present";
  }

  async detect(config: AiProviderConfig): Promise<AiCliProbe> {
    const command = provider_command(config);
    if (!command) {
      return {
        status: "present",
        resolved_path: null,
        version: null,
        error: null,
      };
    }
    return await this.ai_port.detect_cli({ command });
  }

  async set_api_key(provider_id: string, key: string): Promise<void> {
    await this.ai_port.set_api_key(provider_id, key);
  }

  async delete_api_key(provider_id: string): Promise<void> {
    await this.ai_port.delete_api_key(provider_id);
  }

  async get_api_key_hint(provider_id: string): Promise<string | null> {
    return await this.ai_port.get_api_key_hint(provider_id);
  }

  async test_provider(config: AiProviderConfig): Promise<string> {
    return await this.ai_port.test_provider(config);
  }

  async open_vault_in_agent(
    config: AiProviderConfig,
    vault_path: string,
  ): Promise<void> {
    await this.ai_port.open_vault_in_agent(config, vault_path);
  }

  async fetch_vault_context(
    note_path: string,
    settings: VaultContextSettings,
  ): Promise<AiVaultContext> {
    const empty: AiVaultContext = {
      similar_notes: [],
      backlinks: [],
      outlinks: [],
    };

    const vault = this.vault_store.vault;
    if (!vault || !this.search_port) return empty;

    const promises: [
      Promise<AiVaultContextNote[]>,
      Promise<{
        backlinks: AiVaultContextNote[];
        outlinks: AiVaultContextNote[];
      }>,
    ] = [
      this.search_port
        .find_similar_notes(
          vault.id,
          note_path,
          settings.similar_limit,
          true,
          settings.include_linked_sources,
        )
        .then((hits) =>
          hits
            .filter((h) => h.distance <= settings.similarity_threshold)
            .map((h) => to_vault_context_note(h.note)),
        )
        .catch((err) => {
          log.warn("Failed to fetch similar notes for AI context", {
            error: error_message(err),
          });
          return [];
        }),
      settings.include_links
        ? this.search_port
            .get_note_links_snapshot(vault.id, note_path)
            .then((snapshot) => ({
              backlinks: snapshot.backlinks.map(to_vault_context_note),
              outlinks: snapshot.outlinks.map(to_vault_context_note),
            }))
            .catch((err) => {
              log.warn("Failed to fetch note links for AI context", {
                error: error_message(err),
              });
              return { backlinks: [], outlinks: [] };
            })
        : Promise.resolve({ backlinks: [], outlinks: [] }),
    ];

    const [similar_notes, links] = await Promise.all(promises);

    return {
      similar_notes,
      backlinks: links.backlinks,
      outlinks: links.outlinks,
    };
  }

  async build_execution_prompt(
    input: AiExecuteInput,
  ): Promise<{ prompt: string; working_path: string }> {
    const { context } = input;

    let vault_context: AiVaultContext | undefined;
    if (input.vault_context_settings?.enabled) {
      vault_context = await this.fetch_vault_context(
        context.note_path,
        input.vault_context_settings,
      );
    }
    // budget null: the panel has never capped the note it sends, and changing
    // that is a policy decision this cycle deliberately does not make.
    const assembly = assemble_context(
      build_editor_sources(resolve_policy(undefined, "panel").context_sources, {
        ...(context.selection ? { selection: context.selection.text } : {}),
        active_document: context.note_markdown,
        ...(vault_context ? { vault: vault_context } : {}),
      }),
      null,
    );
    return {
      prompt: build_ai_prompt({
        note_path: context.note_path,
        assembly,
        user_prompt: input.prompt,
        target: context.target,
        mode: input.mode,
      }),
      working_path: context.note_path,
    };
  }

  async execute(input: AiExecuteInput): Promise<AiExecutionResult> {
    const vault_path = this.vault_store.vault?.path;
    if (!vault_path) {
      throw new Error("No active vault");
    }

    const { context } = input;
    const { prompt, working_path } = await this.build_execution_prompt(input);

    const result = await this.ai_port.execute({
      provider_config: input.provider_config,
      vault_path,
      note_path: as_note_path(working_path),
      prompt,
      timeout_seconds: input.timeout_seconds ?? null,
    });

    if (!result.success) {
      log.warn("AI execution failed", {
        provider: input.provider_config.id,
        error: result.error,
      });
    }

    return {
      ...result,
      error: result.error
        ? humanize_ai_error(result.error, input.provider_config).message
        : result.success
          ? null
          : `${input.provider_config.name} failed to ${input.mode === "ask" ? "answer the question" : `edit the ${context.kind}`}`,
    };
  }

  // Covers streaming and blocking providers alike: the kernel's transport picks
  // the wire channel, and both are cancellable through the returned handle.
  async execute_streaming(
    input: AiExecuteInput & {
      on_run_started?: (handle: RunHandle) => void;
      // Unattended callers announce themselves as background work with a label
      // a human wrote, because the runs popover has no user prompt to show.
      run?: { kind: RunKind; label: string };
    },
    on_chunk?: (partial: string) => void,
    on_reasoning?: (partial: string) => void,
  ): Promise<AiExecutionResult> {
    const { prompt, working_path } = await this.build_execution_prompt(input);
    const joiner = new MarkdownJoiner();
    let output = "";
    let reasoning = "";
    let error: string | null = null;
    let aborted = false;

    const push = (text: string) => {
      if (!text) return;
      output += text;
      on_chunk?.(output);
    };

    const { handle, events } = await start_run_stream(this.run_starter, {
      kind: input.run?.kind ?? "note",
      label: input.run?.label ?? input.prompt,
      provider: input.provider_config,
      origin: { note_path: working_path },
      request: {
        mode: "text",
        system_prompt: "",
        messages: [{ role: "user", content: prompt }],
        note_path: working_path,
        timeout_seconds: input.timeout_seconds ?? null,
      },
    });
    input.on_run_started?.(handle);

    for await (const event of events) {
      if (event.type === "text") {
        push(joiner.process_chunk(event.text));
        continue;
      }
      if (event.type === "reasoning") {
        reasoning += event.text;
        on_reasoning?.(reasoning);
        continue;
      }
      push(joiner.flush());
      if (event.type === "end") {
        aborted = event.outcome.status === "aborted";
        if (event.outcome.status === "error") {
          // Already humanized by the kernel, the single choke point.
          const { message, detail } = event.outcome.error;
          error = message;
          log.warn("AI streaming execution failed", {
            provider: input.provider_config.id,
            error: message,
            detail,
          });
        }
      }
    }
    push(joiner.flush());

    // A stopped run is not a failed one, so `error` stays null — but it is not
    // a success either, or the caller writes half a sentence into the note.
    if (aborted) {
      return { success: false, output, error: null, aborted: true };
    }
    if (error) {
      return { success: false, output, error };
    }
    return { success: true, output, error: null };
  }

  async *stream_inline(input: {
    provider_config: AiProviderConfig;
    system_prompt: string;
    user_prompt: string;
    images?: AiImagePart[];
    note_path?: string;
    // Carries the run back to the note and the transcript it belongs to, so
    // the runs popover can name a live inline run and open its session.
    origin?: RunOrigin;
    on_run_started?: (handle: RunHandle) => void;
  }): AsyncGenerator<AiStreamChunk> {
    const joiner = new MarkdownJoiner();

    const { handle, events } = await start_run_stream(this.run_starter, {
      kind: "inline",
      label: input.user_prompt,
      provider: input.provider_config,
      ...(input.origin ? { origin: input.origin } : {}),
      request: {
        mode: "text",
        system_prompt: input.system_prompt,
        messages: [
          {
            role: "user",
            content: input.images?.length
              ? [{ type: "text", text: input.user_prompt }, ...input.images]
              : input.user_prompt,
          },
        ],
        ...(input.note_path ? { note_path: input.note_path } : {}),
      },
    });
    input.on_run_started?.(handle);

    for await (const event of events) {
      if (event.type === "reasoning") {
        continue;
      }
      if (event.type === "text") {
        const text = joiner.process_chunk(event.text);
        if (text) yield { type: "text", text };
      } else {
        const remaining = joiner.flush();
        if (remaining) yield { type: "text", text: remaining };
        if (event.type === "done") {
          yield { type: "done" };
        } else if (event.type === "end") {
          // The stream's terminal item. A stopped run keeps the text it
          // produced and simply never reports done. A failed run is reported
          // from here because only the outcome holds the detail.
          if (event.outcome.status === "error") {
            const { message, detail } = event.outcome.error;
            log.warn("AI inline stream failed", { error: message, detail });
            yield { type: "error", error: message };
          }
          return;
        }
      }
    }
  }
}
