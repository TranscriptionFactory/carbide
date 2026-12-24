import { vi } from "vitest";
import type {
  AgentProposalLinks,
  AgentTurnProposalReport,
  AgentTurnProposalRequest,
} from "$lib/features/assistant/application/agent_proposal_service";

export const UNCHANGED_LINKS: AgentProposalLinks = {
  rewrite_links_in_text: (_vault_id, markdown) => Promise.resolve(markdown),
};

export function empty_proposal_report(): AgentTurnProposalReport {
  return {
    status: "produced",
    proposed: [],
    reverted_deletions: [],
    renamed: [],
    approved_deletions: [],
    kept_creations: [],
    skipped_non_note: [],
    skipped_binary: [],
    unattributed: [],
    restored: [],
    failed: [],
  };
}

// `calls` opts the double into the ordering log the runner tests use to assert
// that proposals are produced before the vault refresh.
export function create_test_proposal_producer(calls?: string[]) {
  return {
    produce: vi.fn((request: AgentTurnProposalRequest) => {
      calls?.push("proposals");
      return Promise.resolve({
        ...empty_proposal_report(),
        proposed: [...request.touched_paths],
      });
    }),
  };
}
