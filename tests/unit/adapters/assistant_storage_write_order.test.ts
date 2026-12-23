import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  create_fake_vault_files,
  settle_io,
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

const BODY = ".carbide/assistant/sessions/s1.json";
const LEGACY_BODY = ".carbide/rag/sessions/s1.json";
const PROPOSALS = ".carbide/assistant/proposals.json";

function session(title: string): AssistantSession {
  return {
    id: "s1",
    kind: "chat",
    title,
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

function stored_title(path = BODY): unknown {
  return (JSON.parse(vault.files.get(path) ?? "{}") as { title?: unknown })
    .title;
}

async function finish(work: Promise<unknown>[]) {
  await settle_io();
  vault.release_writes();
  await Promise.all(work);
}

beforeEach(() => {
  vault = create_fake_vault_files();
});

describe("assistant storage write order", () => {
  it("keeps the last save when an earlier one is slow", async () => {
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.hold_next_write();

    await finish([
      adapter.save_session("v1", session("first")),
      adapter.save_session("v1", session("second")),
    ]);

    expect(stored_title()).toBe("second");
    expect((await adapter.list_sessions("v1"))[0]?.title).toBe("second");
  });

  it("does not bring back a chat that was deleted during its save", async () => {
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.hold_next_write();

    await finish([
      adapter.save_session("v1", session("first")),
      adapter.delete_session("v1", "s1"),
    ]);

    expect(vault.files.has(BODY)).toBe(false);
    expect(await adapter.list_sessions("v1")).toEqual([]);
  });

  it("does not put the legacy copy over a newer save", async () => {
    vault.files.set(LEGACY_BODY, JSON.stringify(session("legacy")));
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.hold_next_write();

    const load = adapter.load_session("v1", "s1");
    await settle_io();
    await finish([load, adapter.save_session("v1", session("newer"))]);

    expect(stored_title()).toBe("newer");
  });

  it("writes the session as it was when the save was asked for", async () => {
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.hold_next_write();
    const blocker = adapter.save_session("v1", session("first"));
    const live = session("second");
    const save = adapter.save_session("v1", live);
    live.title = "changed later";

    await finish([blocker, save]);

    expect(stored_title()).toBe("second");
  });

  it("continues after a failed save", async () => {
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.write_errors.set(BODY, "No space left on device (os error 28)");
    const failed = adapter.save_session("v1", session("first"));
    await expect(failed).rejects.toBeDefined();
    vault.write_errors.clear();

    await adapter.save_session("v1", session("second"));

    expect(stored_title()).toBe("second");
  });

  it("does not hold one vault for a slow write of another", async () => {
    const adapter = create_assistant_session_persistence_tauri_adapter();
    vault.hold_next_write();
    const slow = adapter.save_session("v1", session("slow"));
    await settle_io();

    await expect(adapter.list_sessions("v2")).resolves.toEqual([]);

    vault.release_writes();
    await slow;
  });

  it("keeps the last proposal queue when an earlier save is slow", async () => {
    const adapter = create_assistant_proposal_persistence_tauri_adapter();
    const queue = (id: string) => ({
      version: 1,
      saved_at: 0,
      proposals: [{ id }],
    });
    vault.hold_next_write();

    await finish([
      adapter.save_proposals("v1", queue("first")),
      adapter.save_proposals("v1", queue("second")),
    ]);

    expect(JSON.parse(vault.files.get(PROPOSALS) ?? "")).toEqual(
      queue("second"),
    );
  });
});
