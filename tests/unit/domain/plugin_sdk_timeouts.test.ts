import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { get_rpc_timeout } from "$lib/features/plugin/domain/rpc_timeout";

const SDK_SOURCE = readFileSync(
  resolve("src-tauri/src/features/plugin/sdk/carbide_plugin_api.js"),
  "utf8",
);

type Sdk = Record<string, Record<string, (...args: unknown[]) => unknown>>;

function load_sdk() {
  const post_message = vi.fn<(message: { method: string }) => void>();
  const set_timeout = vi.fn<(callback: () => void, ms: number) => number>(
    () => 1,
  );
  const window = {
    parent: { postMessage: post_message },
    addEventListener: vi.fn(),
  } as Record<string, unknown>;
  runInNewContext(SDK_SOURCE, {
    window,
    crypto: { randomUUID: () => "id" },
    setTimeout: set_timeout,
    clearTimeout: vi.fn(),
  });
  return { sdk: window.carbide as Sdk, post_message, set_timeout };
}

function sdk_limits(): Map<string, number | null> {
  const { sdk, post_message, set_timeout } = load_sdk();
  const limits = new Map<string, number | null>();
  for (const namespace of Object.values(sdk)) {
    if (typeof namespace !== "object") continue;
    for (const call of Object.values(namespace)) {
      if (typeof call !== "function") continue;
      post_message.mockClear();
      set_timeout.mockClear();
      void call("argument", () => {});
      const method = post_message.mock.calls[0]?.[0].method;
      if (method) limits.set(method, set_timeout.mock.calls[0]?.[1] ?? null);
    }
  }
  return limits;
}

describe("the time limits of the plugin SDK", () => {
  it("are the limits of the host for each method that the SDK calls", () => {
    const limits = sdk_limits();
    const named_in_sdk = new Set(
      [...SDK_SOURCE.matchAll(/_rpc\(\s*"([\w.]+)"/g)].map((match) => match[1]),
    );

    expect([...limits.keys()].sort()).toEqual([...named_in_sdk].sort());
    expect(Object.fromEntries(limits)).toEqual(
      Object.fromEntries(
        [...limits.keys()].map((method) => [method, get_rpc_timeout(method)]),
      ),
    );
  });
});
