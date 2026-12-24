import { describe, expect, it } from "vitest";
import {
  known_models,
  takes_chat_model,
} from "$lib/features/assistant/domain/chat_model";
import {
  BUILTIN_PROVIDER_PRESETS,
  type AiProviderConfig,
} from "$lib/shared/types/ai_provider_config";

function preset(id: string): AiProviderConfig {
  const found = BUILTIN_PROVIDER_PRESETS.find((p) => p.id === id);
  if (!found) throw new Error(id);
  return found;
}

function cli(
  command: string,
  args: string[],
  overrides: Partial<AiProviderConfig> = {},
): AiProviderConfig {
  return {
    id: "custom",
    name: "Custom",
    transport: { kind: "cli", command, args },
    ...overrides,
  };
}

// The same rule as `with_model_flag` in the Rust module `cli_model`.
describe("takes_chat_model", () => {
  it.each(BUILTIN_PROVIDER_PRESETS.map((p) => p.id))("preset %s", (id) => {
    expect(takes_chat_model(preset(id))).toBe(true);
  });

  it.each([
    ["a custom command with no place for it", cli("tool", ["-p"]), false],
    ["a custom command with {model}", cli("tool", ["{model}"]), true],
    ["a known program by its path", cli("/opt/bin/claude.exe", []), true],
    ["a wrapper of a preset", cli("wrap.sh", [], { id: "codex" }), true],
    ["arguments that name a model", cli("claude", ["--model", "opus"]), false],
    [
      "arguments that name a model in one word",
      cli("claude", ["--model=opus"]),
      false,
    ],
    ["the short flag of codex", cli("codex", ["exec", "-m", "x"]), false],
    ["a -m that is not a model flag", cli("claude", ["-m"]), true],
    ["prompt text after --", cli("claude", ["--", "--model"]), true],
  ])("%s", (_name, provider, expected) => {
    expect(takes_chat_model(provider)).toBe(expected);
  });
});

describe("known_models", () => {
  it("gives the names of entries for the same command or server", () => {
    const first = cli("ollama", ["{model}"], { id: "a", model: "one" });
    const others = [
      cli("ollama", ["{model}"], { id: "b", model: "two" }),
      cli("tool", ["{model}"], { id: "c", model: "three" }),
      cli("/usr/bin/ollama", ["{model}"], { id: "d", model: "one" }),
    ];
    expect(known_models(first, [first, ...others])).toEqual([
      "one",
      "two",
      "qwen3:8b",
    ]);
  });

  it("gives the default name of a preset that the user changed", () => {
    const ollama = { ...preset("ollama"), model: "mine" };
    expect(known_models(ollama, [ollama])).toEqual(["mine", "qwen3:8b"]);
  });

  it("gives the names that Claude Code knows", () => {
    expect(known_models(preset("claude"), [])).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
  });
});
