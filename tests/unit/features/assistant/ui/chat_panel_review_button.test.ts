/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { AssistantProposalStore } from "$lib/features/assistant";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ProposalStatus } from "$lib/features/assistant/types/proposal";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";
import { make_proposal } from "../../../helpers/assistant_proposal_fixtures";

let cleanups: Array<() => void> = [];

function open_panel(...statuses: ProposalStatus[]) {
  const proposals = new AssistantProposalStore();
  proposals.add_many(
    statuses.map((status, index) =>
      make_proposal({ id: `p-${String(index)}`, status }),
    ),
  );
  const view = render_chat_panel(create_chat(), {}, proposals);
  cleanups.push(view.cleanup);
  return { ...view, proposals };
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the review button of the chat panel", () => {
  it("shows when only stale proposals are left", () => {
    const panel = open_panel("stale");
    const button = panel.get("chat-panel-review-proposals");

    expect(button.textContent.trim()).toBe("1");
    button.click();
    expect(panel.execute).toHaveBeenCalledWith(
      ACTION_IDS.assistant_open_proposals,
    );
  });

  it("counts the pending and the stale ones", () => {
    const panel = open_panel("pending", "stale", "applied", "rejected");

    expect(panel.get("chat-panel-review-proposals").textContent.trim()).toBe(
      "2",
    );
  });

  it("goes away with the last proposal to review", async () => {
    const panel = open_panel("stale");

    panel.proposals.set_status("p-0", "rejected");
    await settle_panel();

    expect(panel.find("chat-panel-review-proposals")).toBeNull();
  });
});
