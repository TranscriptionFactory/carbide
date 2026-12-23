import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  create_fake_vault_files,
  READ_LIMIT_BYTES,
} from "../helpers/fake_vault_files";
import type { AssistantSession } from "$lib/features/assistant";

let vault = create_fake_vault_files();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) =>
    vault.invoke(cmd, args),
}));

const { create_assistant_session_persistence_tauri_adapter } =
  await import("$lib/features/assistant/adapters/assistant_session_persistence_tauri_adapter");
const { create_assistant_proposal_persistence_tauri_adapter } =
  await import("$lib/features/assistant/adapters/assistant_proposal_persistence_tauri_adapter");

const INDEX = ".carbide/assistant/index.json";
const LEGACY_INDEX = ".carbide/rag/index.json";
const PROPOSALS = ".carbide/assistant/proposals.json";
const CONFLICT_MARKERS = '<<<<<<< HEAD\n[{"id":"old"}]\n=======\n[]\n';
const IO_ERROR = "Input/output error (os error 5)";

function session(id: string): AssistantSession {
  return {
    id,
    kind: "chat",
    title: id,
    title_source: "derived",
    origin: {},
    created_at: 1,
    updated_at: 2,
    messages: [],
    provider_id: "ollama",
    scope: {},
    mode: "ask",
    auto_approve: false,
    changed_files: [],
  };
}

function index_of(...ids: string[]): string {
  return JSON.stringify(
    ids.map((id) => ({
      id,
      kind: "chat",
      title: id,
      created_at: 1,
      updated_at: 1,
    })),
  );
}

beforeEach(() => {
  vault = create_fake_vault_files();
});

describe("an assistant session index that cannot be read", () => {
  it("is not overwritten when the read fails", async () => {
    vault.files.set(INDEX, index_of("a", "b", "c"));
    vault.read_errors.set(INDEX, IO_ERROR);
    const adapter = create_assistant_session_persistence_tauri_adapter();

    await expect(adapter.save_session("v1", session("new"))).rejects.toThrow(
      /index\.json.*os error 5/,
    );
    expect(vault.files.get(INDEX)).toBe(index_of("a", "b", "c"));

    vault.read_errors.clear();
    await adapter.save_session("v1", session("new"));
    const ids = (await adapter.list_sessions("v1")).map((s) => s.id);
    expect(ids.sort()).toEqual(["a", "b", "c", "new"]);
  });

  it("does not list the legacy index in its place", async () => {
    vault.files.set(INDEX, index_of("a"));
    vault.files.set(LEGACY_INDEX, index_of("legacy"));
    vault.read_errors.set(INDEX, IO_ERROR);
    const adapter = create_assistant_session_persistence_tauri_adapter();

    await expect(adapter.list_sessions("v1")).rejects.toThrow(/os error 5/);
  });

  it.each([
    ["conflict markers", CONFLICT_MARKERS],
    ["a cut file", '[{"id":"ol'],
    ["valid JSON of the wrong shape", '{"id":"old"}'],
  ])("is copied aside before the next write: %s", async (_name, damaged) => {
    vault.files.set(INDEX, damaged);
    vault.files.set(LEGACY_INDEX, index_of("legacy"));
    const adapter = create_assistant_session_persistence_tauri_adapter();

    await expect(adapter.list_sessions("v1")).rejects.toThrow(/corrupt-/);
    const [copy] = vault.copies_of(INDEX);
    expect(vault.files.get(copy ?? "")).toBe(damaged);

    await adapter.save_session("v1", session("new"));
    expect((await adapter.list_sessions("v1")).map((s) => s.id)).toEqual([
      "new",
    ]);
    expect(vault.copies_of(INDEX)).toEqual([copy]);
  });

  it("keeps the first copy when the file is damaged again", async () => {
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    try {
      const adapter = create_assistant_session_persistence_tauri_adapter();
      vault.files.set(INDEX, "{first");
      await expect(adapter.list_sessions("v1")).rejects.toThrow(/corrupt-/);
      vault.files.set(INDEX, "{second");

      await expect(adapter.list_sessions("v1")).rejects.toThrow(/File exists/);
      expect(vault.files.get(INDEX)).toBe("{second");

      vi.setSystemTime(2_000);
      await expect(adapter.list_sessions("v1")).rejects.toThrow(/corrupt-/);
      expect(
        vault.copies_of(INDEX).map((path) => vault.files.get(path)),
      ).toEqual(["{first", "{second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the damaged file when it cannot be copied", async () => {
    vault.files.set(INDEX, CONFLICT_MARKERS);
    vault.write_errors.set(
      `${INDEX}.corrupt-`,
      "No space left on device (os error 28)",
    );
    const adapter = create_assistant_session_persistence_tauri_adapter();

    await expect(adapter.list_sessions("v1")).rejects.toThrow(/os error 28/);
    await expect(adapter.save_session("v1", session("new"))).rejects.toThrow();
    expect(vault.files.get(INDEX)).toBe(CONFLICT_MARKERS);
  });

  it("lists an index that is larger than the read limit", async () => {
    vault.files.set(INDEX, index_of("a") + " ".repeat(READ_LIMIT_BYTES));
    const adapter = create_assistant_session_persistence_tauri_adapter();

    expect((await adapter.list_sessions("v1")).map((s) => s.id)).toEqual(["a"]);
  });
});

describe("a session body that cannot be read", () => {
  it("does not load the older legacy copy and is not overwritten", async () => {
    const path = ".carbide/assistant/sessions/s1.json";
    vault.files.set(path, "{cut");
    vault.files.set(
      ".carbide/rag/sessions/s1.json",
      JSON.stringify(session("s1")),
    );
    const adapter = create_assistant_session_persistence_tauri_adapter();

    await expect(adapter.load_session("v1", "s1")).rejects.toThrow(/s1\.json/);
    expect(vault.files.get(path)).toBe("{cut");
  });
});

describe("a proposals file that cannot be read", () => {
  it("rejects a load when the read fails and keeps the file", async () => {
    vault.files.set(PROPOSALS, '{"version":1,"saved_at":0,"proposals":[]}');
    vault.read_errors.set(PROPOSALS, IO_ERROR);
    const adapter = create_assistant_proposal_persistence_tauri_adapter();

    await expect(adapter.load_proposals("v1")).rejects.toThrow(/os error 5/);
    expect(vault.copies_of(PROPOSALS)).toEqual([]);
  });

  it.each([
    ["conflict markers", CONFLICT_MARKERS],
    ["valid JSON of the wrong shape", "[]"],
    ["no proposal list", '{"version":1}'],
  ])("copies a damaged file aside: %s", async (_name, damaged) => {
    vault.files.set(PROPOSALS, damaged);
    const adapter = create_assistant_proposal_persistence_tauri_adapter();

    await expect(adapter.load_proposals("v1")).rejects.toThrow(/corrupt-/);
    const [copy] = vault.copies_of(PROPOSALS);
    expect(vault.files.get(copy ?? "")).toBe(damaged);
    await expect(adapter.load_proposals("v1")).resolves.toMatchObject({
      proposals: [],
    });
  });

  it("loads a queue that is larger than the read limit", async () => {
    const stored = {
      version: 1,
      saved_at: 5,
      proposals: [{ base_content: "x".repeat(READ_LIMIT_BYTES) }],
    };
    const adapter = create_assistant_proposal_persistence_tauri_adapter();
    await adapter.save_proposals("v1", stored);

    expect(await adapter.load_proposals("v1")).toEqual(stored);
  });
});
