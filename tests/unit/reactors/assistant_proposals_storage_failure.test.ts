// @vitest-environment jsdom
import { readFileSync } from "node:fs";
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
const INVALID_ENTRY = { id: "broken", status: "pending" };
// Written by the code of the tag v2.51.4.
const V2_51_4_FILE = readFileSync(
  "tests/fixtures/proposals_v2_51_4.json",
  "utf8",
);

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

function first_hunk(
  proposals: InstanceType<typeof AssistantProposalStore>,
  id: string,
): string {
  return proposals.proposals.find((p) => p.id === id)?.hunks[0]?.id ?? "";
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

  it("loads and keeps each property proposal that v2.51.4 saved", async () => {
    vault.files.set(PROPOSALS, V2_51_4_FILE);
    const { proposals, stop } = start();
    await advance();
    expect(proposals.reviewable).toHaveLength(4);

    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);

    expect(stored_ids()).toHaveLength(5);
    expect(vault.copies_of(PROPOSALS)).toEqual([]);
    expect(toast.warning).not.toHaveBeenCalled();
    stop();
  });

  it("copies the file and tells the user before an invalid proposal leaves it", async () => {
    const damaged = JSON.stringify({
      version: 1,
      saved_at: 0,
      proposals: [make_proposal({ id: "good" }), INVALID_ENTRY],
    });
    vault.files.set(PROPOSALS, damaged);
    const { proposals, stop } = start();
    await advance();

    const [copy] = vault.copies_of(PROPOSALS);
    expect(vault.files.get(copy ?? "")).toBe(damaged);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Some of your proposed edits/),
      expect.objectContaining({
        description: expect.stringContaining(copy ?? "no copy") as string,
      }),
    );
    expect(proposals.proposals.map((p) => p.id)).toEqual(["good"]);

    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);
    expect(stored_ids()).toEqual(["good", "new"]);
    expect(vault.copies_of(PROPOSALS)).toEqual([copy]);
    stop();
  });

  it("does not change a file with an invalid proposal when the copy fails", async () => {
    const damaged = JSON.stringify({
      version: 1,
      saved_at: 0,
      proposals: [make_proposal({ id: "good" }), INVALID_ENTRY],
    });
    vault.files.set(PROPOSALS, damaged);
    vault.write_errors.set(
      `${PROPOSALS}.corrupt-`,
      "No space left on device (os error 28)",
    );
    const { proposals, stop } = start();
    await advance();
    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);
    expect(vault.files.get(PROPOSALS)).toBe(damaged);
    expect(toast.error).toHaveBeenCalledTimes(1);

    vault.write_errors.clear();
    await advance(RETRY_MS);
    expect(stored_ids()).toEqual(["good", "new"]);
    expect(vault.copies_of(PROPOSALS)).toHaveLength(1);
    stop();
  });

  it("sets a file aside that is not text and saves new proposals", async () => {
    const damaged = `{"version":1,${"\0".repeat(16)}`;
    vault.files.set(PROPOSALS, damaged);
    const { proposals, stop } = start();
    await advance();
    proposals.add(make_proposal({ id: "new" }));
    await advance(1000);

    const [copy] = vault.copies_of(PROPOSALS);
    expect(vault.files.get(copy ?? "")).toBe(damaged);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(stored_ids()).toEqual(["new"]);
    stop();
  });

  describe("when the vault root was absent at the load", () => {
    async function start_with_absent_root(content: string) {
      vault.files.set(PROPOSALS, content);
      vault.set_root_absent(true);
      const started = start();
      await advance();
      vault.set_root_absent(false);
      return started;
    }

    it("joins the saved queue with the first new proposal", async () => {
      const { proposals, stop } = await start_with_absent_root(
        stored_file("old"),
      );

      proposals.add(make_proposal({ id: "new" }));
      await advance(1000);

      expect(stored_ids()).toEqual(["new", "old"]);
      expect(proposals.proposals.map((p) => p.id).sort()).toEqual([
        "new",
        "old",
      ]);

      proposals.add(make_proposal({ id: "later" }));
      await advance(1000);
      expect(stored_ids()).toEqual(["later", "new", "old"]);
      stop();
    });

    it("keeps the saved queue when the user closes the vault during the first save", async () => {
      const { proposals, stop, vault_store } = await start_with_absent_root(
        stored_file("old"),
      );

      vault.hold_next_write();
      proposals.add(make_proposal({ id: "new" }));
      await advance();
      proposals.set_hunk_selected("new", first_hunk(proposals, "new"), false);
      flushSync();
      vault_store.clear();
      vault.release_writes();
      await advance(1000);

      expect(proposals.proposals).toEqual([]);
      expect(stored_ids()).toEqual(["new", "old"]);
      stop();
    });

    it("copies a saved queue that is damaged before the new proposal replaces it", async () => {
      const { proposals, stop } = await start_with_absent_root("{cut");

      proposals.add(make_proposal({ id: "new" }));
      await advance(RETRY_MS * 2);

      const [copy, ...others] = vault.copies_of(PROPOSALS);
      expect(vault.files.get(copy ?? "")).toBe("{cut");
      expect(others).toEqual([]);
      expect(toast.warning).toHaveBeenCalledTimes(1);
      expect(stored_ids()).toEqual(["new"]);
      stop();
    });

    it("copies the joined file before an invalid proposal of it is removed", async () => {
      const { proposals, stop } = await start_with_absent_root(
        JSON.stringify({
          version: 1,
          saved_at: 0,
          proposals: [make_proposal({ id: "old" }), INVALID_ENTRY],
        }),
      );

      proposals.add(make_proposal({ id: "new" }));
      await advance(1000);

      const [copy] = vault.copies_of(PROPOSALS);
      expect(vault.files.get(copy ?? "")).toContain('"broken"');
      expect(toast.warning).toHaveBeenCalledTimes(1);
      expect(stored_ids()).toEqual(["new", "old"]);
      stop();
    });

    it("saves the first proposal where a create-only write is not possible", async () => {
      vault.set_create_only_error("Operation not permitted (os error 1)");
      const { proposals, stop } = start();
      await advance();

      proposals.add(make_proposal({ id: "new" }));
      await advance();

      expect(stored_ids()).toEqual(["new"]);
      expect(toast.error).not.toHaveBeenCalled();
      stop();
    });

    it("saves the new proposal when the root comes back later with no file", async () => {
      vault.set_root_absent(true);
      const { proposals, stop } = start();
      await advance();
      proposals.add(make_proposal({ id: "new" }));
      await advance(1000);
      expect(vault.files.size).toBe(0);

      vault.set_root_absent(false);
      await advance(RETRY_MS);
      expect(stored_ids()).toEqual(["new"]);
      stop();
    });
  });
});
