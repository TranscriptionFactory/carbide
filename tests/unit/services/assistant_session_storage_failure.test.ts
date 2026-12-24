import { describe, expect, it, vi } from "vitest";
import {
  AssistantSessionService,
  DamagedFileError,
} from "$lib/features/assistant";
import type {
  AssistantSession,
  AssistantSessionPersistencePort,
} from "$lib/features/assistant";
import { create_test_assistant_session_persistence_adapter } from "../../adapters/test_assistant_session_persistence_adapter";

const SESSION = { id: "s1", kind: "chat" } as AssistantSession;

function make(overrides: Partial<AssistantSessionPersistencePort>) {
  const notice = { failed: vi.fn(), recovered: vi.fn() };
  const service = new AssistantSessionService(
    { ...create_test_assistant_session_persistence_adapter(), ...overrides },
    { start: () => Promise.reject(new Error("no run expected")) },
    notice,
  );
  return { service, notice };
}

describe("AssistantSessionService when the storage fails", () => {
  it("reports a failed save and still does not throw", async () => {
    const error = new Error("disk full");
    const { service, notice } = make({
      save_session: () => Promise.reject(error),
    });

    await expect(service.save_session("v1", SESSION)).resolves.toBeUndefined();
    expect(notice.failed).toHaveBeenCalledExactlyOnceWith("save", "v1", error);
    expect(notice.recovered).not.toHaveBeenCalled();
  });

  it("reports that saves work again", async () => {
    const { service, notice } = make({});

    await service.save_session("v1", SESSION);

    expect(notice.recovered).toHaveBeenCalledExactlyOnceWith("save", "v1");
  });

  it("reports an index that it cannot read", async () => {
    const error = new Error("os error 5");
    const { service, notice } = make({
      list_sessions: () => Promise.reject(error),
    });

    expect(await service.list_sessions("v1")).toEqual([]);
    expect(notice.failed).toHaveBeenCalledExactlyOnceWith("read", "v1", error);
  });

  it("saves the chat again after a damaged index was set aside", async () => {
    const damaged = new DamagedFileError("index.json", "index.json.corrupt-1");
    const save_session = vi
      .fn<AssistantSessionPersistencePort["save_session"]>()
      .mockRejectedValueOnce(damaged)
      .mockResolvedValue(undefined);
    const { service, notice } = make({ save_session });

    await service.save_session("v1", SESSION);

    expect(save_session).toHaveBeenCalledTimes(2);
    expect(notice.failed).toHaveBeenCalledExactlyOnceWith(
      "read",
      "v1",
      damaged,
    );
    expect(notice.recovered).toHaveBeenCalledWith("save", "v1");
  });

  it("deletes the chat again after a damaged index was set aside", async () => {
    const damaged = new DamagedFileError("index.json", "index.json.corrupt-1");
    const delete_session = vi
      .fn<AssistantSessionPersistencePort["delete_session"]>()
      .mockRejectedValueOnce(damaged)
      .mockResolvedValue(undefined);
    const { service, notice } = make({ delete_session });

    await service.delete_session("v1", "s1");

    expect(delete_session).toHaveBeenCalledTimes(2);
    expect(notice.failed).toHaveBeenCalledExactlyOnceWith(
      "read",
      "v1",
      damaged,
    );
  });
});
