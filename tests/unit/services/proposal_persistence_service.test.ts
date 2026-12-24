import { describe, expect, it, vi } from "vitest";
import { ProposalPersistenceService } from "$lib/features/assistant";
import type { ProposalPersistencePort } from "$lib/features/assistant";
import { create_test_assistant_proposal_persistence_adapter } from "../../adapters/test_assistant_proposal_persistence_adapter";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const NOW = 1_700_000_200_000;

function make_service(port: ProposalPersistencePort) {
  return new ProposalPersistenceService(port, () => NOW);
}

describe("ProposalPersistenceService", () => {
  it("round-trips pending proposals through the port", async () => {
    const port = create_test_assistant_proposal_persistence_adapter();
    const service = make_service(port);
    const proposal = make_proposal();

    await service.save_pending("v1", [proposal]);

    expect(await service.load_pending("v1")).toEqual([proposal]);
  });

  it("saves only the proposals still in review", async () => {
    const port = create_test_assistant_proposal_persistence_adapter();
    const service = make_service(port);
    const pending = make_proposal({ status: "pending" });
    const stale = make_proposal({ status: "stale" });

    await service.save_pending("v1", [
      pending,
      make_proposal({ status: "applied" }),
      stale,
    ]);

    expect(await service.load_pending("v1")).toEqual([pending, stale]);
  });

  it("returns an empty queue for a vault that has never saved", async () => {
    const service = make_service(
      create_test_assistant_proposal_persistence_adapter(),
    );

    expect(await service.load_pending("fresh")).toEqual([]);
  });

  it("rejects when the save fails, so the caller keeps the queue unsaved", async () => {
    const port: ProposalPersistencePort = {
      load_proposals: () => Promise.resolve(null),
      save_proposals: vi.fn(() =>
        Promise.reject(new Error("browse mode: read-only vault")),
      ),
      set_aside_proposals: () => Promise.reject(new Error("unused")),
    };
    const service = make_service(port);

    await expect(service.save_pending("v1", [make_proposal()])).rejects.toThrow(
      /browse mode/,
    );
  });

  it("rejects when the read fails, so the caller does not save over the file", async () => {
    const port: ProposalPersistencePort = {
      load_proposals: () => Promise.reject(new Error("io error")),
      save_proposals: () => Promise.resolve("saved" as const),
      set_aside_proposals: () => Promise.reject(new Error("unused")),
    };
    const service = make_service(port);

    await expect(service.load_pending("v1")).rejects.toThrow("io error");
  });
});
