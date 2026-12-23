// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { toast } from "svelte-sonner";
import { create_fake_vault_files } from "../helpers/fake_vault_files";
import { create_test_vault, vault_store_for } from "../helpers/test_fixtures";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";
import type { VaultId } from "$lib/shared/types/ids";

vi.mock("svelte-sonner", () => ({
  toast: {
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

let vault = create_fake_vault_files();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) =>
    vault.invoke(cmd, args),
}));

const { AssistantProposalStore, ProposalPersistenceService } =
  await import("$lib/features/assistant");
const { create_assistant_proposal_persistence_tauri_adapter } =
  await import("$lib/features/assistant/adapters/assistant_proposal_persistence_tauri_adapter");
const { create_assistant_proposals_sync_reactor } =
  await import("$lib/reactors/assistant_proposals_sync.reactor.svelte");

const PROPOSALS = ".carbide/assistant/proposals.json";
const RETRY_MS = 30_000;

function stored_file(...ids: string[]): string {
  return JSON.stringify({
    version: 1,
    saved_at: 0,
    proposals: ids.map((id) => make_proposal({ id })),
  });
}

function stored_ids(): string[] {
  const file = JSON.parse(vault.files.get(PROPOSALS) ?? "{}") as {
    proposals?: { id: string }[];
  };
  return (file.proposals ?? []).map((p) => p.id).sort();
}

async function advance(ms = 0) {
  flushSync();
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
  await vi.advanceTimersByTimeAsync(0);
}

function start(vault_store = vault_store_for("v1")) {
  const proposals = new AssistantProposalStore();
  const stop = create_assistant_proposals_sync_reactor(
    proposals,
    new ProposalPersistenceService(
      create_assistant_proposal_persistence_tauri_adapter(),
    ),
    vault_store,
  );
  return { proposals, stop, vault_store };
}

describe("assistant_proposals_sync reactor when the storage fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vault = create_fake_vault_files();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not overwrite a queue that it could not read, and joins it with the new proposals later", async () => {
    vault.files.set(PROPOSALS, stored_file("old"));
    vault.read_errors.set(PROPOSALS, "Input/output error (os error 5)");
    const { proposals, stop } = start();
    await advance();

    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);
    expect(stored_ids()).toEqual(["old"]);
    expect(toast.error).toHaveBeenCalledTimes(1);

    vault.read_errors.clear();
    await advance(RETRY_MS);
    expect(proposals.proposals.map((p) => p.id).sort()).toEqual(["new", "old"]);
    expect(stored_ids()).toEqual(["new", "old"]);
    stop();
  });

  it("names the copy of a damaged queue and saves new proposals", async () => {
    vault.files.set(PROPOSALS, "<<<<<<< HEAD\n");
    const { proposals, stop } = start();
    await advance();

    const [copy] = vault.copies_of(PROPOSALS);
    expect(vault.files.get(copy ?? "")).toBe("<<<<<<< HEAD\n");
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        description: expect.stringContaining(copy ?? "no copy") as string,
      }),
    );

    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);
    expect(stored_ids()).toEqual(["new"]);
    stop();
  });

  it("tells one time that a save failed and saves when the disk is back", async () => {
    const { proposals, stop } = start();
    await advance(1000);
    vault.write_errors.set(PROPOSALS, "No space left on device (os error 28)");

    proposals.add(make_proposal({ id: "a" }));
    await advance();
    proposals.add(make_proposal({ id: "b" }));
    await advance(RETRY_MS * 2);
    expect(toast.error).toHaveBeenCalledTimes(1);

    vault.write_errors.clear();
    await advance(RETRY_MS);
    expect(stored_ids()).toEqual(["a", "b"]);

    vault.write_errors.set(PROPOSALS, "No space left on device (os error 28)");
    proposals.add(make_proposal({ id: "c" }));
    await advance();
    expect(toast.error).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps and saves a proposal that arrives during a load", async () => {
    vault.files.set(PROPOSALS, stored_file("old"));
    const { proposals, stop } = start();
    flushSync();
    proposals.add(make_proposal({ id: "early" }));
    flushSync();

    await advance();

    expect(proposals.proposals.map((p) => p.id)).toEqual(["old", "early"]);
    expect(stored_ids()).toEqual(["early", "old"]);
    stop();
  });

  it("stops the retries of a vault that was closed", async () => {
    vault.read_errors.set(PROPOSALS, "Input/output error (os error 5)");
    const { proposals, stop, vault_store } = start();
    await advance();

    vault.read_errors.clear();
    vault_store.set_vault(create_test_vault({ id: "v2" as VaultId }));
    await advance();
    proposals.add(make_proposal({ id: "v2-only" }));
    await advance(RETRY_MS * 2);

    expect(proposals.proposals.map((p) => p.id)).toEqual(["v2-only"]);
    stop();
  });
});
