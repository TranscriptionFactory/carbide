import { beforeEach, expect, it, vi } from "vitest";
import { create_mcp_tauri_adapter } from "$lib/features/mcp";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";

vi.mock("$lib/shared/adapters/tauri_invoke", () => ({ tauri_invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(tauri_invoke).mockReset();
});

it.each([
  [
    { port: 3457, running: true, error: null },
    { status: "running", transport: "http:3457" },
  ],
  [
    { port: 3457, running: false, error: null },
    { status: "stopped", transport: null, error: null },
  ],
  [
    { port: 3457, running: false, error: "port 3457 is taken" },
    { status: "failed", transport: null, error: "port 3457 is taken" },
  ],
])("maps the server info %o", async (info, expected) => {
  vi.mocked(tauri_invoke).mockResolvedValue(info);
  expect(await create_mcp_tauri_adapter().get_status()).toEqual(expected);
});
