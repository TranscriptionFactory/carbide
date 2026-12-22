import { describe, expect, it } from "vitest";
import { migrate_ai_settings } from "$lib/features/ai/domain/ai_settings_migration";
import { BUILTIN_PROVIDER_PRESETS } from "$lib/shared/types/ai_provider_config";
import { provider_supports_streaming } from "$lib/features/ai/domain/ai_provider_capabilities";

// A migrated preset carries the preset's whole transport, streaming
// invocation included — spelled out here so the pin stays a real one.
const CLAUDE_STREAM_ARGS = [
  "-p",
  "--output-format",
  "stream-json",
  "--include-partial-messages",
  "--verbose",
  "--strict-mcp-config",
  "--tools",
  "",
];

// A provider list exactly as it was persisted before presets declared a
// streaming invocation: current transport shape, no stream_args.
function stored_before_stream_args(
  transport: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ai_providers: [
      {
        id: "claude",
        name: "Claude Code",
        transport: {
          kind: "cli",
          command: "claude",
          args: ["-p", "--output-format", "text"],
          acp: { kind: "preset", id: "claude" },
          ...transport,
        },
        is_preset: true,
      },
    ],
    ai_default_provider_id: "claude",
  };
}

const RETIRED_CODEX_ARGS = [
  "exec",
  "--skip-git-repo-check",
  "--output-last-message",
  "{output_file}",
  "-",
];

const CODEX_PRESET_ARGS = [
  "exec",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  "--ephemeral",
  "--output-last-message",
  "{output_file}",
  "-",
];

function stored_codex(args: string[]): Record<string, unknown> {
  return {
    ai_providers: [
      {
        id: "codex",
        name: "Codex",
        transport: {
          kind: "cli",
          command: "codex",
          args,
          acp: { kind: "preset", id: "codex" },
        },
      },
    ],
    ai_default_provider_id: "codex",
  };
}

describe("upgrading a config stored before stream_args existed", () => {
  it("grants streaming to a stored preset that was never customised", () => {
    const result = migrate_ai_settings(stored_before_stream_args());

    expect(result).not.toBeNull();
    const claude = result!.ai_providers[0]!;
    expect(provider_supports_streaming(claude)).toBe(true);
    expect(
      claude.transport.kind === "cli" ? claude.transport.stream_args : null,
    ).toEqual(CLAUDE_STREAM_ARGS);
  });

  it("keeps a customised command and still grants streaming", () => {
    const result = migrate_ai_settings(
      stored_before_stream_args({ command: "/opt/homebrew/bin/claude" }),
    );

    const claude = result!.ai_providers[0]!;
    if (claude.transport.kind !== "cli") throw new Error("expected cli");
    expect(claude.transport.command).toBe("/opt/homebrew/bin/claude");
    expect(claude.transport.stream_args).toEqual(CLAUDE_STREAM_ARGS);
    expect(claude.transport.acp).toEqual({ kind: "preset", id: "claude" });
  });

  // Streaming is declared here, never inferred. Grafting the preset's list onto
  // an invocation the user rewrote would run arguments they never wrote.
  it("adds the preset context window without replacing customised args", () => {
    const result = migrate_ai_settings(
      stored_before_stream_args({ args: ["-p", "--model", "opus"] }),
    );

    expect(result?.ai_providers[0]?.context_window_tokens).toBe(200_000);
    const provider = result?.ai_providers[0];
    expect(
      provider?.transport.kind === "cli" ? provider.transport.args : [],
    ).toEqual(["-p", "--model", "opus"]);
  });

  it("does not graft stream_args onto a preset whose args were customised", () => {
    const result = migrate_ai_settings(
      stored_before_stream_args({ args: ["-p", "--model", "opus"] }),
    );

    const provider = result?.ai_providers[0];
    expect(
      provider?.transport.kind === "cli"
        ? provider.transport.stream_args
        : "not cli",
    ).toBeUndefined();
  });

  it("leaves a provider that is not a builtin preset alone", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "my-own-cli",
          name: "Mine",
          transport: { kind: "cli", command: "mine", args: ["-p"] },
        },
      ],
      ai_default_provider_id: "my-own-cli",
    });

    expect(result).toBeNull();
  });

  it("leaves codex without stream_args, because it declares no streaming invocation", () => {
    const result = migrate_ai_settings(stored_codex(CODEX_PRESET_ARGS));

    expect(result).toBeNull();
  });

  it("is idempotent — a config already carrying stream_args is not rewritten", () => {
    const already = stored_before_stream_args({
      stream_args: ["-p", "--output-format", "stream-json"],
    });
    const provider = (already["ai_providers"] as Record<string, unknown>[])[0];
    if (provider) provider["context_window_tokens"] = 200_000;

    expect(migrate_ai_settings(already)).toBeNull();
  });

  it("adds the declared context window to a stored builtin preset", () => {
    const result = migrate_ai_settings(stored_before_stream_args());

    expect(result?.ai_providers[0]?.context_window_tokens).toBe(200_000);
  });
});

describe("upgrading a codex preset stored before its read-only sandbox", () => {
  it("moves an uncustomised codex preset to the read-only, ephemeral args", () => {
    const result = migrate_ai_settings(stored_codex(RETIRED_CODEX_ARGS));

    expect(result?.ai_providers).toEqual([
      {
        id: "codex",
        name: "Codex",
        transport: {
          kind: "cli",
          command: "codex",
          args: CODEX_PRESET_ARGS,
          acp: { kind: "preset", id: "codex" },
        },
      },
    ]);
  });

  it("keeps codex args the user customised", () => {
    const customised = ["exec", "--model", "o3", "{output_file}", "-"];

    expect(migrate_ai_settings(stored_codex(customised))).toBeNull();
  });

  it("is idempotent — a codex config already on the current args is not rewritten", () => {
    expect(migrate_ai_settings(stored_codex(CODEX_PRESET_ARGS))).toBeNull();
  });
});

function stored_cli(
  id: string,
  transport: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ai_providers: [
      {
        id,
        name: id,
        transport: { kind: "cli", command: id, ...transport },
        context_window_tokens: 200_000,
        ...extra,
      },
    ],
    ai_default_provider_id: id,
  };
}

function migrated_transport(raw: Record<string, unknown>) {
  return migrate_ai_settings(raw)?.ai_providers[0]?.transport;
}

function migrate_twice(raw: Record<string, unknown>) {
  const first = migrate_ai_settings(raw);
  expect(first).not.toBeNull();
  return migrate_ai_settings({ ...first });
}

describe("upgrading a pi provider stored before its text runs lost their tools", () => {
  const acp = { kind: "preset", id: "pi" };

  it("disables tools in both invocations and keeps the custom command", () => {
    const stored = stored_cli("pi", {
      command: "/opt/pi",
      args: ["-p"],
      stream_args: ["-p"],
      acp,
    });

    expect(migrated_transport(stored)).toEqual({
      kind: "cli",
      command: "/opt/pi",
      args: ["-p", "--no-tools"],
      stream_args: ["-p", "--no-tools"],
      acp,
    });
  });

  it("keeps every customised argument in order and adds the restriction last", () => {
    const stored = stored_cli("pi", {
      args: ["-p", "--model", "sonnet"],
      stream_args: ["-p"],
      acp,
    });

    expect(migrated_transport(stored)).toMatchObject({
      args: ["-p", "--model", "sonnet", "--no-tools"],
      stream_args: ["-p", "--no-tools"],
    });
  });

  it("grants streaming with the restriction to a config that had no stream_args", () => {
    const stored = stored_cli("pi", { args: ["-p"], acp });

    expect(migrated_transport(stored)).toMatchObject({
      args: ["-p", "--no-tools"],
      stream_args: ["-p", "--no-tools"],
    });
  });

  it.each([["--no-tools"], ["-nt"], ["--tools", "read"], ["-t", "read"]])(
    "leaves a list where the user selected tools alone: %s",
    (...selection) => {
      const list = ["-p", ...selection];
      const stored = stored_cli("pi", { args: list, stream_args: list, acp });

      expect(migrate_ai_settings(stored)).toBeNull();
    },
  );

  it.each([["--no-builtin-tools"], ["--exclude-tools", "bash"]])(
    "restricts a list that only narrows the default tools: %s",
    (...narrowing) => {
      const list = ["-p", ...narrowing];
      const stored = stored_cli("pi", { args: list, stream_args: list, acp });

      expect(migrated_transport(stored)).toMatchObject({
        args: [...list, "--no-tools"],
        stream_args: [...list, "--no-tools"],
      });
    },
  );

  it.each(["pi", "/usr/local/bin/pi", "C:\\tools\\pi.exe", "C:\\npm\\pi.cmd"])(
    "restricts a custom provider that runs %s",
    (command) => {
      const stored = stored_cli("my-agent", { command, args: ["-p"] });

      expect(migrated_transport(stored)).toEqual({
        kind: "cli",
        command,
        args: ["-p", "--no-tools"],
      });
      expect(migrate_twice(stored)).toBeNull();
    },
  );

  it.each(["mine", "/opt/pi/bin/mine", "/usr/bin/rasppi", "pi-hole"])(
    "leaves a custom provider that runs %s alone",
    (command) => {
      expect(
        migrate_ai_settings(stored_cli("my-agent", { command, args: ["-p"] })),
      ).toBeNull();
    },
  );

  it("has nothing to add to the builtin presets", () => {
    expect(
      migrate_ai_settings({ ai_providers: BUILTIN_PROVIDER_PRESETS }),
    ).toBeNull();
  });

  it("leaves an api provider that carries the pi id alone", () => {
    expect(
      migrate_ai_settings({
        ai_providers: [
          {
            id: "pi",
            name: "pi",
            transport: { kind: "api", base_url: "http://localhost:1/v1" },
          },
        ],
      }),
    ).toBeNull();
  });

  it("changes nothing on a second run", () => {
    expect(
      migrate_twice(
        stored_cli("pi", {
          args: ["-p", "--model", "sonnet"],
          stream_args: ["-p"],
          acp,
        }),
      ),
    ).toBeNull();
  });
});

describe("upgrading an ollama provider stored before reasoning was hidden", () => {
  const retired = ["run", "{model}"];
  const current = ["run", "--hidethinking", "{model}"];

  it("hides reasoning in both uncustomised invocations and keeps the model", () => {
    const result = migrate_ai_settings(
      stored_cli(
        "ollama",
        { args: retired, stream_args: retired },
        { model: "llama3:8b" },
      ),
    );

    expect(result?.ai_providers[0]).toMatchObject({
      model: "llama3:8b",
      transport: { args: current, stream_args: current },
    });
  });

  it("keeps customised args while the untouched streaming list moves", () => {
    const customised = ["run", "{model}", "--think=high"];

    expect(
      migrated_transport(
        stored_cli("ollama", { args: customised, stream_args: retired }),
      ),
    ).toMatchObject({ args: customised, stream_args: current });
  });

  it("changes nothing on a second run", () => {
    expect(
      migrate_twice(
        stored_cli("ollama", { args: retired, stream_args: retired }),
      ),
    ).toBeNull();
  });
});

describe("migrate_ai_settings", () => {
  it("converts agent descriptors on cli providers to acp specs and drops the agent key", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "my-claude",
          name: "My Claude",
          transport: { kind: "cli", command: "claude", args: [] },
          agent: { kind: "claude_code" },
        },
        {
          id: "my-codex",
          name: "My Codex",
          transport: { kind: "cli", command: "codex", args: [] },
          agent: { kind: "codex_cli" },
        },
      ],
      ai_default_provider_id: "my-claude",
    });

    expect(result).not.toBeNull();
    expect(result!.ai_default_provider_id).toBe("my-claude");

    const claude = result!.ai_providers.find((p) => p.id === "my-claude");
    expect(claude?.transport).toEqual({
      kind: "cli",
      command: "claude",
      args: [],
      acp: { kind: "preset", id: "claude" },
    });
    expect("agent" in claude!).toBe(false);

    const codex = result!.ai_providers.find((p) => p.id === "my-codex");
    expect(codex?.transport).toEqual({
      kind: "cli",
      command: "codex",
      args: [],
      acp: { kind: "preset", id: "codex" },
    });
    expect("agent" in codex!).toBe(false);
  });

  it("strips text_cli descriptors without adding an acp spec", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "ollama",
          name: "Ollama",
          transport: { kind: "cli", command: "ollama", args: ["run"] },
          agent: { kind: "text_cli" },
        },
      ],
    });

    expect(result).not.toBeNull();
    const ollama = result!.ai_providers[0]!;
    expect(ollama.transport).toEqual({
      kind: "cli",
      command: "ollama",
      args: ["run"],
    });
    expect("agent" in ollama).toBe(false);
  });

  it("strips openai_compat descriptors on api providers, transport unchanged", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "lmstudio",
          name: "LM Studio",
          transport: { kind: "api", base_url: "http://localhost:1234/v1" },
          agent: { kind: "openai_compat" },
        },
      ],
    });

    expect(result).not.toBeNull();
    const lmstudio = result!.ai_providers[0]!;
    expect(lmstudio.transport).toEqual({
      kind: "api",
      base_url: "http://localhost:1234/v1",
    });
    expect("agent" in lmstudio).toBe(false);
  });

  it("strips incoherent descriptors without inventing an acp spec", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "compat-on-cli",
          name: "Compat on CLI",
          transport: { kind: "cli", command: "lms", args: [] },
          agent: { kind: "openai_compat" },
        },
        {
          id: "claude-on-api",
          name: "Claude on API",
          transport: { kind: "api", base_url: "http://localhost:9999/v1" },
          agent: { kind: "claude_code" },
        },
      ],
    });

    expect(result).not.toBeNull();
    const compat = result!.ai_providers.find((p) => p.id === "compat-on-cli");
    expect(compat?.transport).toEqual({
      kind: "cli",
      command: "lms",
      args: [],
    });

    const api = result!.ai_providers.find((p) => p.id === "claude-on-api");
    expect(api?.transport).toEqual({
      kind: "api",
      base_url: "http://localhost:9999/v1",
    });
    for (const provider of result!.ai_providers) {
      expect("agent" in provider).toBe(false);
    }
  });

  it("stamps the acp preset onto descriptor-less claude/codex preset ids", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "claude",
          name: "Claude Code",
          transport: { kind: "cli", command: "claude", args: ["-p"] },
        },
        {
          id: "codex",
          name: "Codex",
          transport: { kind: "cli", command: "codex", args: ["exec"] },
        },
      ],
    });

    expect(result).not.toBeNull();
    const claude = result!.ai_providers.find((p) => p.id === "claude");
    expect(claude?.transport).toEqual({
      kind: "cli",
      command: "claude",
      args: ["-p"],
      acp: { kind: "preset", id: "claude" },
    });

    const codex = result!.ai_providers.find((p) => p.id === "codex");
    expect(codex?.transport).toEqual({
      kind: "cli",
      command: "codex",
      args: ["exec"],
      acp: { kind: "preset", id: "codex" },
    });
  });

  it("converts a persisted harness field to the acp preset spec", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "claude",
          name: "Claude Code",
          transport: {
            kind: "cli",
            command: "claude",
            args: ["-p"],
            harness: "claude",
          },
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result!.ai_providers[0]?.transport).toEqual({
      kind: "cli",
      command: "claude",
      args: ["-p"],
      acp: { kind: "preset", id: "claude" },
    });
  });

  it("returns null for providers already in the acp shape", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "claude",
          name: "Claude Code",
          transport: {
            kind: "cli",
            command: "claude",
            args: ["-p"],
            acp: { kind: "preset", id: "claude" },
          },
        },
        {
          id: "my-cli",
          name: "My CLI",
          transport: { kind: "cli", command: "mycli", args: [] },
        },
        {
          id: "lmstudio",
          name: "LM Studio",
          transport: { kind: "api", base_url: "http://localhost:1234/v1" },
        },
      ],
    });

    expect(result).toBeNull();
  });

  it("returns null when no legacy fields exist", () => {
    const result = migrate_ai_settings({ some_other_key: "value" });

    expect(result).toBeNull();
  });

  it("migrates legacy fields to provider configs with transport", () => {
    const result = migrate_ai_settings({
      ai_default_backend: "ollama",
      ai_claude_command: "/custom/claude",
      ai_codex_command: "codex",
      ai_ollama_command: "/opt/ollama",
      ai_ollama_model: "llama3:8b",
    });

    expect(result).not.toBeNull();
    expect(result!.ai_default_provider_id).toBe("ollama");
    expect(result!.ai_providers).toHaveLength(7);

    const claude = result!.ai_providers.find((p) => p.id === "claude");
    expect(claude?.transport).toEqual({
      kind: "cli",
      command: "/custom/claude",
      args: ["-p", "--output-format", "text"],
      stream_args: CLAUDE_STREAM_ARGS,
      acp: { kind: "preset", id: "claude" },
    });

    const ollama = result!.ai_providers.find((p) => p.id === "ollama");
    expect(ollama?.transport).toEqual({
      kind: "cli",
      command: "/opt/ollama",
      args: ["run", "--hidethinking", "{model}"],
      stream_args: ["run", "--hidethinking", "{model}"],
    });
    expect(ollama?.model).toBe("llama3:8b");
  });

  it("uses preset defaults for empty or missing legacy commands", () => {
    const result = migrate_ai_settings({
      ai_default_backend: "auto",
    });

    expect(result).not.toBeNull();
    expect(result!.ai_default_provider_id).toBe("auto");

    const claude = result!.ai_providers.find((p) => p.id === "claude");
    expect(claude?.transport).toEqual({
      kind: "cli",
      command: "claude",
      args: ["-p", "--output-format", "text"],
      stream_args: CLAUDE_STREAM_ARGS,
      acp: { kind: "preset", id: "claude" },
    });

    const ollama = result!.ai_providers.find((p) => p.id === "ollama");
    expect(ollama?.transport).toEqual({
      kind: "cli",
      command: "ollama",
      args: ["run", "--hidethinking", "{model}"],
      stream_args: ["run", "--hidethinking", "{model}"],
    });
    expect(ollama?.model).toBe("qwen3:8b");
  });

  it("preserves preset is_preset flag", () => {
    const result = migrate_ai_settings({
      ai_default_backend: "auto",
    });

    expect(result).not.toBeNull();
    for (const provider of result!.ai_providers) {
      expect(provider.is_preset).toBe(true);
    }
  });

  it("migrates old args_template format to transport format", () => {
    const result = migrate_ai_settings({
      ai_providers: [
        {
          id: "claude",
          name: "Claude Code",
          command: "claude",
          args_template: { kind: "claude" },
          is_preset: true,
        },
        {
          id: "ollama",
          name: "Ollama",
          command: "/custom/ollama",
          args_template: { kind: "ollama" },
          model: "llama3:70b",
          is_preset: true,
        },
        {
          id: "lms",
          name: "LM Studio",
          command: "lms",
          args_template: { kind: "stdin" },
        },
      ],
      ai_default_provider_id: "ollama",
    });

    expect(result).not.toBeNull();
    expect(result!.ai_default_provider_id).toBe("ollama");
    expect(result!.ai_providers).toHaveLength(3);

    const claude = result!.ai_providers.find((p) => p.id === "claude");
    expect(claude?.transport).toEqual({
      kind: "cli",
      command: "claude",
      args: ["-p", "--output-format", "text"],
      stream_args: CLAUDE_STREAM_ARGS,
      acp: { kind: "preset", id: "claude" },
    });

    const ollama = result!.ai_providers.find((p) => p.id === "ollama");
    expect(ollama?.transport).toEqual({
      kind: "cli",
      command: "/custom/ollama",
      args: ["run", "--hidethinking", "{model}"],
      stream_args: ["run", "--hidethinking", "{model}"],
    });
    expect(ollama?.model).toBe("llama3:70b");

    const lms = result!.ai_providers.find((p) => p.id === "lms");
    expect(lms?.transport).toEqual({
      kind: "cli",
      command: "lms",
      args: [],
    });
  });
});
