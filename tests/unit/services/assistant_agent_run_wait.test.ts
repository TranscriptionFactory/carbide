import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  AgentRunner,
  AssistantChatStore,
  AssistantProposalStore,
  AssistantSessionStore,
  type RunEvent,
  type RunHandle,
  type RunSink,
  type RunSpec,
} from "$lib/features/assistant";
import { PROPOSAL_MUTATION_OP } from "$lib/features/assistant/types/proposal";
import type { AgentCheckpointOutcome } from "$lib/features/assistant/application/agent_runner";
import { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { as_vault_id } from "$lib/shared/types/ids";
import { create_test_proposal_producer } from "../helpers/test_agent_proposals";
import { create_test_vault } from "../helpers/test_fixtures";
import { require_fixture } from "../helpers/require_fixture";

const provider: AiProviderConfig = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: ["-p"] },
};

const WRITE: RunEvent[] = [
  {
    type: "tool_start",
    id: "w",
    name: "mcp__carbide__update_note",
    kind: "edit",
    input_summary: "",
    paths: ["a.md"],
    mutating: true,
    locations: [],
  },
  {
    type: "tool_end",
    id: "w",
    name: "mcp__carbide__update_note",
    ok: true,
    paths: ["a.md"],
    mutating: true,
  },
];

function drain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type LiveRun = {
  prompt: string;
  end: (outcome?: "done" | "error" | "aborted") => void;
};

function create_harness() {
  const chat = new AssistantChatStore(new AssistantSessionStore());
  const vault = new VaultStore();
  vault.set_vault(create_test_vault());
  const log: string[] = [];
  const runs: LiveRun[] = [];

  const start = vi.fn((spec: RunSpec, sink?: RunSink): Promise<RunHandle> => {
    const id = `run-${String(runs.length + 1)}`;
    log.push(`start ${spec.label}`);
    for (const event of WRITE) sink?.on_event(id, event);
    return Promise.resolve({
      id,
      stop: () => {},
      outcome: new Promise((resolve) => {
        runs.push({
          prompt: spec.label,
          end: (status = "done") => {
            const outcome =
              status === "error"
                ? {
                    status,
                    error: { message: "failed", detail: "failed" },
                    text: "",
                  }
                : status === "done"
                  ? { status, text: "", stats: null }
                  : { status, text: "" };
            sink?.on_end?.(id, outcome);
            resolve(outcome);
          },
        });
      }),
    });
  });
  const create_checkpoint = vi.fn((): Promise<AgentCheckpointOutcome> => {
    log.push("checkpoint");
    return Promise.resolve({ status: "created", sha: "anchor" });
  });
  const producer = create_test_proposal_producer();
  producer.produce.mockImplementation(async (request) => {
    await drain();
    log.push("proposals");
    return {
      ...(await create_test_proposal_producer().produce(request)),
      proposed: [],
    };
  });
  const ops = new OpStore();
  const runner = new AgentRunner(
    { start },
    chat,
    vault,
    { create_checkpoint },
    vi.fn(),
    vi.fn(),
    producer,
    () => Promise.resolve({ mtime_ms: 1, markdown: "" }),
    { proposals: new AssistantProposalStore(), ops },
    () => Promise.resolve(),
    () => [],
  );

  function ask(prompt: string, is_live?: () => boolean) {
    chat.start_new_session();
    chat.set_mode("agent");
    chat.add_user_message(prompt);
    const session_id = require_fixture(chat.active_id);
    chat.begin_turn(session_id);
    chat.start_loading(session_id);
    const result = runner.run_turn(provider, prompt, "acp", is_live);
    return { session_id, result };
  }

  return { ask, chat, create_checkpoint, log, ops, runner, runs, start, vault };
}

describe("two agent runs in one vault", () => {
  it("starts the second run after the proposals of the first", async () => {
    const h = create_harness();
    const first = h.ask("one");
    await drain();
    const second = h.ask("two");
    await drain();

    expect(h.log).toEqual(["checkpoint", "start one"]);
    expect(h.chat.loading_stage).toBe("waiting");
    expect(h.chat.is_loading).toBe(true);

    h.runs[0]?.end();
    await first.result;
    await drain();
    expect(h.log).toEqual([
      "checkpoint",
      "start one",
      "proposals",
      "checkpoint",
      "start two",
    ]);
    expect(h.chat.loading_stage).toBe("generating");

    h.runs[1]?.end();
    expect(await second.result).toEqual({ status: "done" });
  });

  it("runs the waiting chats in the order they asked", async () => {
    const h = create_harness();
    h.ask("one");
    h.ask("two");
    h.ask("three");
    for (let index = 0; index < 3; index += 1) {
      await vi.waitFor(() => {
        expect(h.runs).toHaveLength(index + 1);
      });
      h.runs[index]?.end();
    }

    expect(h.runs.map((run) => run.prompt)).toEqual(["one", "two", "three"]);
  });

  it.each(["error", "aborted"] as const)(
    "releases the next run when a run ends as %s",
    async (status) => {
      const h = create_harness();
      h.ask("one");
      await drain();
      h.ask("two");
      h.runs[0]?.end(status);

      await vi.waitFor(() => {
        expect(h.runs).toHaveLength(2);
      });
    },
  );

  it("releases the next run when a run fails to start", async () => {
    const h = create_harness();
    h.start.mockRejectedValueOnce(new Error("no such command"));
    const first = h.ask("one");
    h.ask("two");

    expect(await first.result).toMatchObject({ status: "error" });
    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["two"]);
    });
  });

  it("releases the next run when a run is refused", async () => {
    const h = create_harness();
    h.create_checkpoint.mockResolvedValueOnce({ status: "pull_unfinished" });
    const first = h.ask("one");
    h.ask("two");

    expect(await first.result).toMatchObject({ status: "refused" });
    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["two"]);
    });
  });

  it("ends a waiting run that is stopped, and keeps the line", async () => {
    const h = create_harness();
    h.ask("one");
    const second = h.ask("two");
    h.ask("three");
    await drain();

    h.runner.stop_waiting(second.session_id);
    expect(await second.result).toEqual({ status: "stopped" });

    h.runs[0]?.end();
    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["one", "three"]);
    });
  });

  it("does not start a waiting run whose turn ended, and releases the next", async () => {
    const h = create_harness();
    let is_live = true;
    h.ask("one");
    const second = h.ask("two", () => is_live);
    h.ask("three");
    await drain();
    is_live = false;
    h.runs[0]?.end();
    await second.result;

    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["one", "three"]);
    });
  });

  it("does not wait for a run in another vault", async () => {
    const h = create_harness();
    h.ask("one");
    await drain();
    h.vault.set_vault({
      ...create_test_vault(),
      id: as_vault_id("another-vault"),
    });
    h.ask("two");

    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["one", "two"]);
    });
  });
});

describe("a run that starts while the user accepts a proposal", () => {
  async function wait_for_accept() {
    const h = create_harness();
    h.ask("one");
    await drain();
    const second = h.ask("two");
    h.ops.start(PROPOSAL_MUTATION_OP, 1);
    h.runs[0]?.end();
    await vi.waitFor(() => {
      expect(h.log).toContain("proposals");
    });
    await drain();
    expect(h.log).toEqual(["checkpoint", "start one", "proposals"]);
    expect(h.chat.error).toBeNull();
    return { h, second };
  }

  it("takes its checkpoint after the accept", async () => {
    const { h, second } = await wait_for_accept();

    h.log.push("accepted");
    h.ops.reset(PROPOSAL_MUTATION_OP);
    await vi.waitFor(() => {
      expect(h.runs).toHaveLength(2);
    });
    h.runs[1]?.end();

    expect(await second.result).toEqual({ status: "done" });
    expect(h.log.slice(3, 6)).toEqual(["accepted", "checkpoint", "start two"]);
  });

  it("ends the wait at Stop, and releases the next run", async () => {
    const { h, second } = await wait_for_accept();
    h.ask("three");

    h.chat.request_stop(second.session_id);
    h.runner.stop_waiting(second.session_id);

    expect(await second.result).toEqual({ status: "stopped" });
    expect(h.ops.is_pending(PROPOSAL_MUTATION_OP)).toBe(true);
    h.ops.reset(PROPOSAL_MUTATION_OP);
    await vi.waitFor(() => {
      expect(h.runs.map((run) => run.prompt)).toEqual(["one", "three"]);
    });
  });

  it.each<[string, (h: ReturnType<typeof create_harness>, id: string) => void]>(
    [
      [
        "its vault is left",
        (h) => {
          h.vault.set_vault({
            ...create_test_vault(),
            id: as_vault_id("another-vault"),
          });
        },
      ],
      [
        "its chat is deleted",
        (h, id) => {
          h.chat.delete_session(id);
        },
      ],
    ],
  )("ends the wait with no checkpoint when %s", async (_case, leave) => {
    const { h, second } = await wait_for_accept();

    leave(h, second.session_id);

    expect(await second.result).toEqual({ status: "stopped" });
    expect(h.create_checkpoint).toHaveBeenCalledTimes(1);
    expect(h.runs).toHaveLength(1);
  });
});
