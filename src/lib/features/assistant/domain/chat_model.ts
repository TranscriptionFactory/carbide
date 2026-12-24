import type { AssistantModelChoice } from "$lib/features/assistant/types/session";
import {
  BUILTIN_PROVIDER_PRESETS,
  type AiCliTransport,
  type AiProviderConfig,
} from "$lib/shared/types/ai_provider_config";

// The CLIs that Rust gives a model flag (`cli_model.rs`).
const MODEL_FLAG = /^--model(=|$)/;
const MODEL_FLAG_WITH_SHORT_FORM = /^(--model(=|$)|-m)/;
const MODEL_FLAGS = new Map([
  ["claude", MODEL_FLAG],
  ["codex", MODEL_FLAG_WITH_SHORT_FORM],
  ["opencode", MODEL_FLAG_WITH_SHORT_FORM],
  ["pi", MODEL_FLAG],
]);

const CLAUDE_MODEL_ALIASES = ["opus", "sonnet", "haiku"];

function program_name(command: string): string {
  const file_name = command.trim().split(/[/\\]/).at(-1) ?? "";
  return file_name.toLowerCase().replace(/\.(exe|cmd)$/, "");
}

function cli_takes_model(
  provider_id: string,
  transport: AiCliTransport,
): boolean {
  const args = transport.stream_args ?? transport.args;
  if (args.some((arg) => arg.includes("{model}"))) return true;
  const flag =
    MODEL_FLAGS.get(program_name(transport.command)) ??
    MODEL_FLAGS.get(provider_id);
  if (!flag) return false;
  const prompt_start = args.indexOf("--");
  const options = prompt_start === -1 ? args : args.slice(0, prompt_start);
  return !options.some((arg) => flag.test(arg));
}

// False when a text run would ignore the model: the command names no place for
// one, or its arguments already select one.
export function takes_chat_model({ id, transport }: AiProviderConfig): boolean {
  return transport.kind === "api" || cli_takes_model(id, transport);
}

function serves_from({ transport }: AiProviderConfig): string {
  return transport.kind === "api"
    ? `api:${transport.base_url.replace(/\/+$/, "")}`
    : `cli:${program_name(transport.command)}`;
}

// The names that the user set for the same command or server, then the ones that
// ship with Carbide.
export function known_models(
  provider: AiProviderConfig,
  providers: AiProviderConfig[],
): string[] {
  const source = serves_from(provider);
  const names = [provider, ...providers, ...BUILTIN_PROVIDER_PRESETS]
    .filter((other) => serves_from(other) === source)
    .flatMap(({ model }) => (model ? [model] : []));
  if (source === "cli:claude") names.push(...CLAUDE_MODEL_ALIASES);
  return [...new Set(names)];
}

export function provider_for_chat(
  provider: AiProviderConfig,
  choice: AssistantModelChoice | null,
): AiProviderConfig {
  if (choice?.provider_id !== provider.id) return provider;
  return { ...provider, model: choice.model };
}
