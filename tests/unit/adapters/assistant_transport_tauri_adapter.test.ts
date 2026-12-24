import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: vi.fn(),
}));

import { listen } from "@tauri-apps/api/event";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { humanize_ai_error } from "$lib/features/ai";
import { create_assistant_transport_tauri_adapter } from "$lib/features/assistant/adapters/assistant_transport_tauri_adapter";
import type { RunEvent, RunRequest } from "$lib/features/assistant";
import { make_provider } from "../helpers/assistant_fixtures";

// Both strings match a humanize_ai_error pattern, so an adapter that humanized
// would visibly rewrite them; `humanized` is what the output must NOT be.
const SPAWN_FAILURE = "failed to spawn claude: No such file or directory";
const AUTH_FAILURE = "Claude Code is not logged in — please run /login";

const humanized = (raw: string) =>
  humanize_ai_error(raw, make_provider()).message;

const mock_listen = vi.mocked(listen);
const mock_invoke = vi.mocked(tauri_invoke);

type EventHandler = (event: {
  event: string;
  id: number;
  payload: unknown;
}) => void;

type OpenChannel = {
  name: string;
  emit: (payload: unknown) => void;
  unlisten: ReturnType<typeof vi.fn>;
};

let channels: OpenChannel[] = [];

function channel(index: number): OpenChannel {
  const open = channels[index];
  if (!open) throw new Error(`no channel opened at index ${String(index)}`);
  return open;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function collect(iterable: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

function start_args_of(command: string): Record<string, unknown> {
  const call = mock_invoke.mock.calls.find(([name]) => name === command);
  if (!call) throw new Error(`no invoke of ${command}`);
  return call[1] ?? {};
}

const text_request: RunRequest = {
  mode: "text",
  system_prompt: "be terse",
  messages: [{ role: "user", content: "hello" }],
  model: "sonnet",
};

const agent_request: RunRequest = {
  mode: "agent",
  prompt: "summarize the vault",
  toolset: { kind: "full" },
  auto_approve: false,
  history: [{ role: "user", content: "earlier" }],
  resume_session_id: "sess-7",
  backend: "acp",
};

function open_stream(
  request: RunRequest,
  signal?: AbortSignal,
  unattended = false,
) {
  return create_assistant_transport_tauri_adapter().stream({
    provider_config: make_provider(),
    request,
    vault_path: "/vault",
    unattended,
    ...(signal ? { signal } : {}),
  });
}

const stream_text = (signal?: AbortSignal) => open_stream(text_request, signal);
const stream_agent = (signal?: AbortSignal) =>
  open_stream(agent_request, signal);

describe("assistant_transport_tauri_adapter", () => {
  beforeEach(() => {
    channels = [];
    mock_listen.mockReset();
    mock_invoke.mockReset();
    mock_invoke.mockResolvedValue(undefined);
    mock_listen.mockImplementation((name, handler) => {
      const unlisten = vi.fn();
      channels.push({
        name,
        unlisten,
        emit: (payload) => {
          (handler as EventHandler)({ event: name, id: 1, payload });
        },
      });
      return Promise.resolve(unlisten);
    });
  });

  describe("text mode", () => {
    it("invokes ai_stream_start with flat args and listens on the chunk channel", async () => {
      stream_text();
      await flush();

      const args = start_args_of("ai_stream_start");
      expect(args).toEqual({
        requestId: expect.any(String) as string,
        providerConfig: make_provider(),
        systemPrompt: "be terse",
        messages: [{ role: "user", content: "hello" }],
        model: "sonnet",
        vaultPath: "/vault",
        timeoutSeconds: null,
      });
      expect(channel(0).name).toBe(`ai:chunk:${String(args.requestId)}`);
    });

    // The streaming path used to have no bound at all: the Rust command took no
    // timeout, so a request that set one shipped a no-op. This asserts the
    // value crosses the command boundary, not that it was set on the request.
    it("passes the request timeout through to ai_stream_start", async () => {
      open_stream({ ...text_request, timeout_seconds: 90 });
      await flush();

      expect(start_args_of("ai_stream_start").timeoutSeconds).toBe(90);
    });

    // Declaring stream_args is what sends a run down the streaming channel, so
    // this is also the seam that decides which arg list a provider runs:
    // ai_execute_cli only ever receives one that has none, and it reads `args`.
    it("routes a provider that declares no streaming args to the blocking command", async () => {
      const no_stream_args = make_provider({
        transport: { kind: "cli", command: "claude", args: ["-p"] },
      });
      mock_invoke.mockResolvedValue({ success: true, output: "done" });

      create_assistant_transport_tauri_adapter().stream({
        provider_config: no_stream_args,
        request: text_request,
        vault_path: "/vault",
        unattended: false,
      });
      await flush();

      expect(mock_invoke.mock.calls.map(([name]) => name)).not.toContain(
        "ai_stream_start",
      );

      // What crosses to the blocking command is the one-shot list.
      expect(start_args_of("ai_execute_cli").providerConfig).toEqual({
        id: "claude",
        name: "Claude Code",
        transport: { kind: "cli", command: "claude", args: ["-p"] },
      });
    });

    // The counterpart, and the one that would have caught the inline-generation
    // surprise: a provider that declares stream_args never reaches the blocking
    // command at all, whichever text-mode surface opened the run.
    it("sends a provider that declares streaming args to the streaming command", async () => {
      stream_text();
      await flush();

      const names = mock_invoke.mock.calls.map(([name]) => name);
      expect(names).toContain("ai_stream_start");
      expect(names).not.toContain("ai_execute_cli");
    });

    it("normalizes text, reasoning and done chunks", async () => {
      const collected = collect(stream_text());
      await flush();

      channel(0).emit({ type: "text", text: "hi" });
      channel(0).emit({ type: "reasoning", text: "thinking" });
      channel(0).emit({ type: "done" });

      expect(await collected).toEqual([
        { type: "text", text: "hi" },
        { type: "reasoning", text: "thinking" },
        { type: "done" },
      ]);
    });
  });

  describe("agent mode", () => {
    it("invokes agent_run_start with the nested spec and listens on the run-event channel", async () => {
      stream_agent();
      await flush();

      const args = start_args_of("agent_run_start");
      expect(args.spec).toEqual({
        provider_config: make_provider(),
        prompt: "summarize the vault",
        vault_path: "/vault",
        toolset: { kind: "full" },
        auto_approve: false,
        history: [{ role: "user", content: "earlier" }],
        resume_session_id: "sess-7",
        backend: "acp",
        max_iterations: null,
        timeout_seconds: null,
        unattended: false,
        acp_agent: { kind: "preset", id: "claude" },
      });
      expect(channel(0).name).toBe(`agent-run-event:${String(args.requestId)}`);
    });

    // The boundary these two cross is the one an optional TS field can fall
    // through silently: absent on the request must reach Rust as an explicit
    // null/false, never as a missing key.
    it("sends an unattended run's budget and flag through to the spec", async () => {
      open_stream({ ...agent_request, max_iterations: 48 }, undefined, true);
      await flush();

      const args = start_args_of("agent_run_start");
      expect(args.spec).toMatchObject({
        max_iterations: 48,
        unattended: true,
      });
    });

    it("sends the stall limit of an agent run through to the spec", async () => {
      open_stream({ ...agent_request, timeout_seconds: 45 });
      await flush();

      expect(start_args_of("agent_run_start").spec).toMatchObject({
        timeout_seconds: 45,
      });
    });

    it("defaults the budget and flag explicitly when the request omits them", async () => {
      stream_agent();
      await flush();

      const spec = start_args_of("agent_run_start").spec as Record<
        string,
        unknown
      >;
      expect(Object.hasOwn(spec, "max_iterations")).toBe(true);
      expect(Object.hasOwn(spec, "unattended")).toBe(true);
      expect(spec.max_iterations).toBeNull();
      expect(spec.unattended).toBe(false);
    });

    it("normalizes init to session and text.delta to text", async () => {
      const collected = collect(stream_agent());
      await flush();

      channel(0).emit({ type: "init", session_id: "prov-42" });
      channel(0).emit({ type: "text", delta: "hi" });
      channel(0).emit({ type: "reasoning", delta: "thinking" });
      channel(0).emit({ type: "done", stats: { num_turns: 2 } });

      expect(await collected).toEqual([
        { type: "session", provider_session_id: "prov-42" },
        { type: "text", text: "hi" },
        { type: "reasoning", text: "thinking" },
        { type: "done", stats: { num_turns: 2 } },
      ]);
    });

    it("passes tool_start and tool_end fields through", async () => {
      const collected = collect(stream_agent());
      await flush();

      channel(0).emit({
        type: "tool_start",
        name: "write_file",
        input_summary: "notes/a.md",
        paths: ["notes/a.md"],
        mutating: true,
      });
      channel(0).emit({
        type: "tool_end",
        name: "write_file",
        ok: true,
        result_summary: "wrote 12 bytes",
      });
      channel(0).emit({ type: "done", stats: {} });

      expect(await collected).toEqual([
        {
          type: "tool_start",
          name: "write_file",
          input_summary: "notes/a.md",
          paths: ["notes/a.md"],
          mutating: true,
        },
        {
          type: "tool_end",
          name: "write_file",
          ok: true,
          result_summary: "wrote 12 bytes",
        },
        { type: "done", stats: {} },
      ]);
    });
  });

  it("mints a fresh request id per stream and keeps concurrent channels apart", async () => {
    const first = collect(stream_text());
    const second = collect(stream_text());
    await flush();

    expect(channels).toHaveLength(2);
    expect(channel(0).name).not.toBe(channel(1).name);

    channel(0).emit({ type: "text", text: "first" });
    channel(0).emit({ type: "done" });
    channel(1).emit({ type: "text", text: "second" });
    channel(1).emit({ type: "done" });

    expect(await first).toEqual([
      { type: "text", text: "first" },
      { type: "done" },
    ]);
    expect(await second).toEqual([
      { type: "text", text: "second" },
      { type: "done" },
    ]);
  });

  it("ends iteration and unlistens on a done event", async () => {
    const collected = collect(stream_text());
    await flush();

    channel(0).emit({ type: "done" });

    expect(await collected).toEqual([{ type: "done" }]);
    expect(channel(0).unlisten).toHaveBeenCalledTimes(1);
  });

  it("ends iteration and unlistens on an error event", async () => {
    const collected = collect(stream_text());
    await flush();

    channel(0).emit({ type: "error", error: "boom" });

    expect(await collected).toEqual([{ type: "error", message: "boom" }]);
    expect(channel(0).unlisten).toHaveBeenCalledTimes(1);
  });

  it("aborts a text stream through ai_stream_abort", async () => {
    const controller = new AbortController();
    const collected = collect(stream_text(controller.signal));
    await flush();

    const request_id = start_args_of("ai_stream_start").requestId;
    controller.abort();
    channel(0).emit({ type: "error", error: "aborted" });

    expect(await collected).toEqual([]);
    expect(mock_invoke).toHaveBeenCalledWith("ai_stream_abort", {
      requestId: request_id,
    });
  });

  it("aborts an agent turn through agent_run_abort", async () => {
    const controller = new AbortController();
    const collected = collect(stream_agent(controller.signal));
    await flush();

    const request_id = start_args_of("agent_run_start").requestId;
    controller.abort();
    channel(0).emit({ type: "error", message: "aborted" });

    expect(await collected).toEqual([]);
    expect(mock_invoke).toHaveBeenCalledWith("agent_run_abort", {
      requestId: request_id,
    });
  });

  it("stays subscribed after an abort until the backend ends the run", async () => {
    const controller = new AbortController();
    let ended = false;
    const collected = collect(stream_agent(controller.signal)).then(
      (events) => {
        ended = true;
        return events;
      },
    );
    await flush();

    controller.abort();
    channel(0).emit({ type: "text", delta: "late" });
    await flush();
    expect(ended).toBe(false);
    expect(channel(0).unlisten).not.toHaveBeenCalled();

    channel(0).emit({ type: "error", message: "aborted" });
    expect(await collected).toEqual([]);
    expect(channel(0).unlisten).toHaveBeenCalledTimes(1);
  });

  it("repeats an abort that was sent before the backend registered the run", async () => {
    const controller = new AbortController();
    let registered!: () => void;
    mock_invoke.mockImplementation((name) =>
      name === "ai_stream_start"
        ? new Promise((resolve) => {
            registered = () => {
              resolve(undefined);
            };
          })
        : Promise.resolve(undefined),
    );
    const collected = collect(stream_text(controller.signal));
    await flush();
    const aborts = () =>
      mock_invoke.mock.calls.filter(([name]) => name === "ai_stream_abort");

    controller.abort();
    expect(aborts()).toHaveLength(1);
    registered();
    await flush();
    expect(aborts()).toHaveLength(2);

    channel(0).emit({ type: "error", error: "aborted" });
    expect(await collected).toEqual([]);
  });

  it("never starts when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const collected = collect(stream_text(controller.signal));
    await flush();

    expect(await collected).toEqual([]);
    expect(mock_invoke).toHaveBeenCalledTimes(1);
    expect(mock_invoke).toHaveBeenCalledWith("ai_stream_abort", {
      requestId: expect.any(String) as string,
    });
  });

  it("surfaces a rejected start invoke as one raw error event, then ends", async () => {
    mock_invoke.mockRejectedValueOnce(new Error(SPAWN_FAILURE));

    const collected = collect(stream_text());
    await flush();

    const events = await collected;
    expect(events).toEqual([{ type: "error", message: SPAWN_FAILURE }]);
    expect(events[0]).not.toEqual({
      type: "error",
      message: humanized(SPAWN_FAILURE),
    });
    expect(channel(0).unlisten).toHaveBeenCalledTimes(1);
  });

  it("preserves raw provider error text from both wire shapes", async () => {
    const from_text = collect(stream_text());
    await flush();
    channel(0).emit({ type: "error", error: AUTH_FAILURE });

    const from_agent = collect(stream_agent());
    await flush();
    channel(1).emit({ type: "error", message: AUTH_FAILURE });

    expect(await from_text).toEqual([{ type: "error", message: AUTH_FAILURE }]);
    expect(await from_agent).toEqual([
      { type: "error", message: AUTH_FAILURE },
    ]);
    expect(humanized(AUTH_FAILURE)).not.toBe(AUTH_FAILURE);
  });

  it("delivers events pushed after the consumer began iterating", async () => {
    const stream = stream_text();
    const collected = collect(stream);
    await flush();

    channel(0).emit({ type: "text", text: "late" });
    channel(0).emit({ type: "done" });

    expect(await collected).toEqual([
      { type: "text", text: "late" },
      { type: "done" },
    ]);
  });

  it("buffers events pushed before the consumer began iterating", async () => {
    const stream = stream_text();
    await flush();

    channel(0).emit({ type: "text", text: "early" });
    channel(0).emit({ type: "done" });
    await flush();

    expect(await collect(stream)).toEqual([
      { type: "text", text: "early" },
      { type: "done" },
    ]);
  });

  // AU-002R made the blocking channel cancellable. These prove the driver
  // actually wires it: without the request id, ai_execute_abort has nothing to
  // kill and Stop on a non-streaming provider is a no-op.
  describe("blocking text mode", () => {
    const blocking_provider = make_provider({
      transport: {
        kind: "cli",
        command: "codex",
        args: ["exec", "--output-last-message", "{output_file}"],
      },
    });

    const blocking_request: RunRequest = {
      mode: "text",
      system_prompt: "be terse",
      messages: [{ role: "user", content: "hello" }],
      note_path: "notes/a.md",
    };

    function stream_blocking(signal?: AbortSignal) {
      return create_assistant_transport_tauri_adapter().stream({
        provider_config: blocking_provider,
        request: blocking_request,
        vault_path: "/vault",
        unattended: false,
        ...(signal ? { signal } : {}),
      });
    }

    it("names the speaker of each turn in a conversation", async () => {
      mock_invoke.mockResolvedValue({ success: true, output: "done" });
      create_assistant_transport_tauri_adapter().stream({
        provider_config: blocking_provider,
        request: {
          ...blocking_request,
          messages: [
            { role: "user", content: "first question" },
            { role: "assistant", content: "first answer" },
            { role: "user", content: "second question" },
          ],
        },
        vault_path: "/vault",
        unattended: false,
      });
      await flush();

      expect(start_args_of("ai_execute_cli").prompt).toBe(
        "be terse\n\nUser: first question\n\nAssistant: first answer\n\nUser: second question",
      );
    });

    it("sends one message with no speaker name", async () => {
      mock_invoke.mockResolvedValue({ success: true, output: "done" });
      stream_blocking();
      await flush();

      expect(start_args_of("ai_execute_cli").prompt).toBe("be terse\n\nhello");
    });

    it("passes a request id to ai_execute_cli so the run can be cancelled", async () => {
      mock_invoke.mockResolvedValue({
        success: true,
        output: "done",
        error: null,
      });

      expect(await collect(stream_blocking())).toEqual([
        { type: "text", text: "done" },
        { type: "done" },
      ]);

      const args = start_args_of("ai_execute_cli");
      expect(args.requestId).toEqual(expect.any(String));
      expect(args.notePath).toBe("notes/a.md");
      expect(args.vaultPath).toBe("/vault");
    });

    it("aborts a blocking run through ai_execute_abort with the same id", async () => {
      const controller = new AbortController();
      let resolve_cli!: (value: unknown) => void;
      mock_invoke.mockImplementation((name) =>
        name === "ai_execute_cli"
          ? new Promise((resolve) => {
              resolve_cli = resolve;
            })
          : Promise.resolve(undefined),
      );

      const collected = collect(stream_blocking(controller.signal));
      await flush();
      const request_id = start_args_of("ai_execute_cli").requestId;

      controller.abort();
      await flush();

      expect(mock_invoke).toHaveBeenCalledWith("ai_execute_abort", {
        requestId: request_id,
      });

      resolve_cli({ success: false, output: "", error: "aborted" });
      expect(await collected).toEqual([]);
    });

    // One sentinel covers both channels; a cancellation ack must never reach
    // the kernel as an error to humanize.
    it("treats an aborted result as cancellation, not an error event", async () => {
      mock_invoke.mockResolvedValue({
        success: false,
        output: "",
        error: "aborted",
      });

      expect(await collect(stream_blocking())).toEqual([]);
    });

    it("still surfaces a real blocking failure as a raw error event", async () => {
      mock_invoke.mockResolvedValue({
        success: false,
        output: "",
        error: SPAWN_FAILURE,
      });

      const events = await collect(stream_blocking());

      expect(events).toEqual([{ type: "error", message: SPAWN_FAILURE }]);
      expect(events[0]).not.toEqual({
        type: "error",
        message: humanized(SPAWN_FAILURE),
      });
    });
  });

  it("removes the abort listener on normal completion", async () => {
    const controller = new AbortController();
    const remove_spy = vi.spyOn(controller.signal, "removeEventListener");

    const collected = collect(stream_text(controller.signal));
    await flush();

    channel(0).emit({ type: "done" });
    await collected;

    expect(remove_spy).toHaveBeenCalledWith(
      "abort",
      expect.any(Function) as () => void,
    );
  });
});
