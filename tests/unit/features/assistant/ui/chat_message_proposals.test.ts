/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { AssistantProposalStore, type Proposal } from "$lib/features/assistant";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";
import {
  make_proposal,
  make_proposal_hunk,
} from "../../../helpers/assistant_proposal_fixtures";

let cleanups: Array<() => void> = [];

async function open_panel(proposals: Proposal[]) {
  const chat = create_chat();
  chat.add_user_message("tidy up");
  const store = new AssistantProposalStore();
  store.add_many(proposals);
  const panel = render_chat_panel(chat, {}, store);
  cleanups.push(panel.cleanup);
  const reply = chat.add_assistant_message("edited", []);
  chat.store.update_message(chat.active_id ?? "", reply.id, {
    run_id: "run-1",
  });
  chat.add_user_message("thanks");
  await settle_panel();
  const all = (testid: string) => [
    ...panel.target.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`),
  ];
  return { ...panel, store, all };
}

function proposal(id: string, changes: Partial<Proposal> = {}): Proposal {
  return make_proposal({
    id,
    target: { kind: "note", note_path: `notes/${id}.md` },
    origin: { session_id: "any", run_id: "run-1" },
    ...changes,
  });
}

const hunks = (count: number) =>
  Array.from({ length: count }, () => make_proposal_hunk());

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the proposals of a turn", () => {
  it("are cards under the reply that made them", async () => {
    const panel = await open_panel([
      proposal("a"),
      proposal("b", { origin: { session_id: "any", run_id: "run-2" } }),
    ]);

    const cards = panel.all("assistant-proposal-card");
    expect(cards.map((card) => card.dataset.proposalId)).toEqual(["a"]);
    const text = panel.get("chat-transcript").textContent;
    expect(text.indexOf("notes/a.md")).toBeGreaterThan(text.indexOf("edited"));
    expect(text.indexOf("notes/a.md")).toBeLessThan(text.indexOf("thanks"));
  });

  it("show the diff at once for 3 hunks, and fold it for 4", async () => {
    const panel = await open_panel([
      proposal("small", { hunks: hunks(3) }),
      proposal("large", { hunks: hunks(4) }),
    ]);

    const [small, large] = panel.all("assistant-proposal-card");
    const diff = '[data-testid="assistant-proposal-diff"]';
    expect(small?.querySelector(diff)).not.toBeNull();
    expect(large?.querySelector(diff)).toBeNull();
  });

  it("use the actions of the review center", async () => {
    const [hunk] = hunks(1);
    const panel = await open_panel([
      proposal("a", { hunks: hunk ? [hunk] : [] }),
    ]);

    panel.get("assistant-proposal-open").click();
    panel.get("assistant-proposal-hunk-toggle").click();
    panel.get("assistant-proposal-accept-all").click();
    panel.get("assistant-proposal-reject").click();

    expect(panel.execute.mock.calls).toEqual(
      expect.arrayContaining([
        [ACTION_IDS.rag_open_citation, "notes/a.md"],
        [ACTION_IDS.assistant_set_proposal_hunk_selected, "a", hunk?.id, false],
        [ACTION_IDS.assistant_accept_proposal, "a"],
        [ACTION_IDS.assistant_reject_proposal, "a"],
      ]),
    );
  });

  it("say what became of them", async () => {
    const panel = await open_panel([proposal("a"), proposal("b")]);
    panel.store.set_status("a", "applied");
    panel.store.set_status("b", "rejected");
    await settle_panel();

    expect(panel.all("assistant-proposal-card")).toEqual([]);
    expect(
      panel
        .all("chat-message-proposal-decided")
        .map((line) => line.textContent.trim()),
    ).toEqual(["Accepted · notes/a.md", "Rejected · notes/b.md"]);
  });

  it("are 5 cards at most, with a way to the rest", async () => {
    const panel = await open_panel(
      ["1", "2", "3", "4", "5", "6", "7"].map((id) => proposal(id)),
    );

    expect(panel.all("assistant-proposal-card")).toHaveLength(5);
    expect(panel.get("chat-message-review-proposals").textContent).toContain(
      "Review all 7 proposals",
    );
  });

  it("name the line of a conflict, and not its offsets", async () => {
    const panel = await open_panel([
      proposal("a", {
        status: "stale",
        base_content: "one\ntwo\nthree\n",
        conflict: { hunk_id: "h", start: 8, end: 13, reason: "It moved." },
      }),
    ]);

    const text = panel.get("assistant-proposal-card").textContent;
    expect(text).toContain("The note changed near line 3. It moved.");
    expect(text).not.toContain("8–13");
  });
});
