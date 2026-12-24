import { beforeEach, expect, it, vi } from "vitest";

const { invoke, info } = vi.hoisted(() => ({ invoke: vi.fn(), info: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock(import("$lib/shared/utils/detect_platform"), async (original) => ({
  ...(await original()),
  is_tauri: true,
}));
vi.mock("@tauri-apps/plugin-log", () => ({
  attachConsole: vi.fn(),
  attachLogger: vi.fn(),
  info,
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
}));

import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { describe_error, error_message } from "$lib/shared/utils/error_message";

const REASON = "cannot abort: the index is locked";

async function failure(cause: unknown): Promise<unknown> {
  invoke.mockRejectedValue(cause);
  try {
    await tauri_invoke("git_pull_abort");
  } catch (error) {
    return error;
  }
  throw new Error("the command did not fail");
}

beforeEach(() => {
  invoke.mockReset();
  info.mockClear();
});

it.each([
  ["a text", REASON],
  ["an Error", new Error(REASON)],
])("shows the user only the reason of %s", async (_name, cause) => {
  const error = await failure(cause);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(REASON);
  expect(error_message(error)).toBe(REASON);
  expect(describe_error(error).message).toBe(REASON);
});

it("keeps the command name in the log and in the copied details", async () => {
  const error = await failure(REASON);

  expect(describe_error(error).details).toBe(
    `tauri invoke failed: git_pull_abort: ${REASON}`,
  );
  await vi.waitFor(() => {
    expect(info).toHaveBeenCalledWith(
      `[tauri_invoke] command_invoke phase=failed command=git_pull_abort ${REASON}`,
    );
  });
});

it("passes a structured error through", async () => {
  const cause = { kind: "conflict" };
  expect(await failure(cause)).toBe(cause);
});
