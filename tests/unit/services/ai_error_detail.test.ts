import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiService } from "$lib/features/ai";
import type { AiStreamChunk } from "$lib/features/ai/domain/ai_stream_types";
import {
  AssistantKernelService,
  AssistantRunStore,
  DocumentEditService,
} from "$lib/features/assistant";
import { VaultStore } from "$lib/features/vault";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import {
  create_mock_probe_port,
  create_mock_transport,
} from "../helpers/assistant_fixtures";
import { create_test_vault } from "../helpers/test_fixtures";

const provider: AiProviderConfig = {
  id: "lmstudio",
  name: "LM Studio",
  transport: { kind: "api", base_url: "http://localhost:1234/v1" },
};

const RAW =
  'AI server returned 404 Not Found: {"error":{"message":"model qwen9 not found"}}';
const MESSAGE =
  "LM Studio did not find the model or the address (404) — check the model and the base URL in Settings. The server said: model qwen9 not found";

function create_failing_kernel() {
  return new AssistantKernelService({
    transport: create_mock_transport([
      { type: "text", text: "Partial" },
      { type: "error", message: RAW },
    ]),
    probe: create_mock_probe_port(),
    run_store: new AssistantRunStore(),
    vault_path: () => "/vault",
    providers: () => [provider],
    default_provider_id: () => provider.id,
    execution_timeout_seconds: () => 300,
  });
}

function create_ai_service(ai_port: unknown = {}) {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  return new AiService(ai_port as never, vault_store, create_failing_kernel());
}

const execute_input = {
  provider_config: provider,
  prompt: "Summarize",
  context: {
    kind: "note" as const,
    note_path: as_note_path("a.md"),
    note_title: "a",
    note_markdown: as_markdown_text("# A"),
    selection: null,
    target: "full_note" as const,
  },
  mode: "ask" as const,
};

describe("the cause of a provider error", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function expect_detail_in_log() {
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`detail=${RAW}`),
      );
    });
  }

  it("reaches the inline surface and the log", async () => {
    const chunks: AiStreamChunk[] = [];
    for await (const chunk of create_ai_service().stream_inline({
      provider_config: provider,
      system_prompt: "",
      user_prompt: "hi",
    })) {
      chunks.push(chunk);
      if (chunk.type === "error") break;
    }

    expect(chunks).toEqual([
      { type: "text", text: "Partial" },
      { type: "error", error: MESSAGE },
    ]);
    await expect_detail_in_log();
  });

  it("reaches the result of a streamed run and the log", async () => {
    const result = await create_ai_service().execute_streaming(execute_input);

    expect(result).toEqual({
      success: false,
      output: "Partial",
      error: MESSAGE,
    });
    await expect_detail_in_log();
  });

  it("reaches the result of a one-shot run", async () => {
    const service = create_ai_service({
      execute: vi
        .fn()
        .mockResolvedValue({ success: false, output: "", error: RAW }),
    });

    expect((await service.execute(execute_input)).error).toBe(MESSAGE);
  });

  it("reaches the result of an edit with its detail, and the log", async () => {
    const result = await new DocumentEditService(create_failing_kernel()).edit({
      provider_config: provider,
      target: { kind: "note", path: "a.md", title: "a", content: "# A" },
      instructions: "shorten",
    });

    expect(result).toEqual({ status: "error", message: MESSAGE, detail: RAW });
    await expect_detail_in_log();
  });
});
