import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = { label: string | null; handler: () => void };

const bus = vi.hoisted(() => ({
  listeners: [] as Listener[],
  current_label: "main",
}));

vi.mock("$lib/shared/utils/detect_platform", () => ({ is_tauri: true }));
vi.mock("$lib/shared/utils/logger", () => ({
  create_logger: () => ({ info: vi.fn() }),
}));

function listen(label: string | null, handler: () => void) {
  const listener = { label, handler };
  bus.listeners.push(listener);
  return Promise.resolve(() => {
    bus.listeners = bus.listeners.filter((l) => l !== listener);
  });
}

vi.mock("@tauri-apps/api/event", () => ({
  listen: (_event: string, handler: () => void) => listen(null, handler),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => {
    const label = bus.current_label;
    return {
      listen: (_event: string, handler: () => void) => listen(label, handler),
    };
  },
}));

import { create_window_close_reactor } from "$lib/reactors/window_close.reactor.svelte";

// Tauri gives an event with a target also to each listener that has no target.
function emit_to(label: string) {
  for (const l of [...bus.listeners])
    if (l.label === null || l.label === label) l.handler();
}

function emit() {
  for (const l of [...bus.listeners]) l.handler();
}

function open_window(label: string) {
  bus.current_label = label;
  const on_close_requested = vi.fn();
  const stop = create_window_close_reactor(on_close_requested);
  return { on_close_requested, stop };
}

function backend_source(path: string): string {
  return readFileSync(`src-tauri/src/app/${path}`, "utf8");
}

describe("window_close.reactor", () => {
  beforeEach(() => {
    bus.listeners = [];
  });

  it("answers the X of its own window only", () => {
    const main = open_window("main");
    const second = open_window("main-1766500000000");
    const viewer = open_window("viewer-1766500000000");

    emit_to("main");

    expect(main.on_close_requested).toHaveBeenCalledTimes(1);
    expect(second.on_close_requested).not.toHaveBeenCalled();
    expect(viewer.on_close_requested).not.toHaveBeenCalled();
  });

  it("answers a quit of the app in each window", () => {
    const main = open_window("main");
    const second = open_window("main-1766500000000");

    emit();

    expect(main.on_close_requested).toHaveBeenCalledTimes(1);
    expect(second.on_close_requested).toHaveBeenCalledTimes(1);
  });

  it("does not answer after its cleanup", async () => {
    const main = open_window("main");
    main.stop();
    emit();
    await Promise.resolve();

    expect(main.on_close_requested).not.toHaveBeenCalled();
    expect(bus.listeners).toEqual([]);
  });

  it("matches the backend: the X goes to main, a quit goes to all windows", () => {
    expect(backend_source("tray.rs")).toMatch(
      /emit_to\("main", "window-close-requested"/,
    );
    expect(backend_source("tray.rs")).not.toMatch(
      /\.emit\("window-close-requested"/,
    );
    expect(backend_source("mod.rs")).toMatch(
      /\.emit\("window-close-requested"/,
    );
  });
});
