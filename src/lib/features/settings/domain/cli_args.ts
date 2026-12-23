import type { AiCliTransport } from "$lib/shared/types/ai_provider_config";

export function parse_cli_args(value: string): string[] {
  return Array.from(
    value.matchAll(/"([^"]*)"(?=\s|$)|\S+/g),
    (match) => match[1] ?? match[0],
  );
}

export function format_cli_args(args: string[]): string {
  return args
    .map((arg) => (arg === "" || /\s/.test(arg) ? `"${arg}"` : arg))
    .join(" ");
}

export function text_run_args(transport: AiCliTransport): string[] {
  return transport.stream_args ?? transport.args;
}

export function with_text_run_args(
  transport: AiCliTransport,
  args: string[],
): AiCliTransport {
  return transport.stream_args
    ? { ...transport, stream_args: args }
    : { ...transport, args };
}
