import { describe, expect, it } from "vitest";
import type { Proposal } from "$lib/features/assistant";
import {
  group_proposal_turns,
  plan_turn_revert,
} from "$lib/features/assistant/domain/proposal_turns";
import { make_turn_proposal } from "../helpers/assistant_proposal_fixtures";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

// A launch has a kernel of its own. The proposals of the last one come from disk.
async function first_agent_run_of_a_launch(): Promise<string> {
  const h = create_assistant_run_harness();
  const { ended } = await h.start_turn("agent job", "agent");
  await h.channel(0).emit({ type: "done" });
  await ended;
  const [run] = h.runs.all;
  if (!run) throw new Error("no run");
  return run.id;
}

function expect_revertible(proposals: Proposal[], run_id: string) {
  expect(plan_turn_revert(proposals, run_id)).toMatchObject({
    status: "ready",
    target: { turn_id: run_id },
  });
}

describe("the run ids of two launches", () => {
  it("lets each of their turns be reverted", async () => {
    const before = await first_agent_run_of_a_launch();
    const after = await first_agent_run_of_a_launch();
    const proposals = [
      make_turn_proposal({ run_id: before, created_at: 1, note_path: "a.md" }),
      make_turn_proposal({ run_id: after, created_at: 2, note_path: "b.md" }),
    ];

    expect_revertible(proposals, after);
    expect_revertible(proposals, before);
  });

  it("keeps the turns of an old session with counted ids", async () => {
    const after = await first_agent_run_of_a_launch();
    const proposals = [
      make_turn_proposal({ run_id: "run-1", created_at: 1, note_path: "a.md" }),
      make_turn_proposal({ run_id: "run-2", created_at: 2, note_path: "a.md" }),
      make_turn_proposal({ run_id: after, created_at: 3, note_path: "b.md" }),
    ];

    expect(group_proposal_turns(proposals).map((t) => t.ordinal)).toEqual([
      1, 2, 3,
    ]);
    for (const id of ["run-1", "run-2", after]) {
      expect_revertible(proposals, id);
    }
  });
});
