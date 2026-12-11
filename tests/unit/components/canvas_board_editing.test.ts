/** @vitest-environment jsdom */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { flushSync } from "svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  CanvasService,
  CanvasStore,
  CanvasViewer,
  register_canvas_actions,
  create_canvas_tauri_adapter,
} from "$lib/features/canvas";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { VaultStore } from "$lib/features/vault";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

async function editor(source: string) {
  const path = join(tmpdir(), randomUUID() + ".canvas");
  writeFileSync(path, source, { flag: "wx" });
  onTestFinished(() => {
    unlinkSync(path);
  });
  const read = () => readFileSync(path, "utf8");
  const vault = new VaultStore();
  vault.vault = create_test_vault();
  const canvas = new CanvasStore();
  const service = new CanvasService(
    {
      ...create_canvas_tauri_adapter(),
      read_file: () => Promise.resolve(read()),
      write_file: (
        _vault: string,
        _path: string,
        content: string,
        _create?: boolean,
        expected?: string,
      ) => {
        if (expected !== read())
          return Promise.reject(new Error("Board changed on disk"));
        writeFileSync(path, content);
        return Promise.resolve();
      },
      watched_board_status: () => Promise.resolve(null),
      read_camera: () => Promise.resolve({ x: 30, y: -40, zoom: 2 }),
    },
    vault,
    canvas,
    new OpStore(),
  );
  const registry = new ActionRegistry();
  register_canvas_actions({
    registry,
    stores: { canvas, vault, git: new GitStore() } as never,
    canvas_service: service,
    services: {} as never,
    document_store: {} as never,
    mcp_service: {} as never,
    mcp_store: {} as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  const open = () => service.open_canvas("tab", "Board.canvas");
  await open();
  const rendered = render_with_app_context(CanvasViewer, {
    app_context: {
      stores: { canvas, vault, git: new GitStore() } as never,
      action_registry: registry,
    },
    props: { tab_id: "tab", file_path: "Board.canvas", file_type: "canvas" },
  });
  const { target } = rendered;
  onTestFinished(() => {
    rendered.cleanup();
  });
  function click(label: string) {
    const button = [...target.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === label,
    );
    if (!button || button.disabled)
      throw new Error("Missing enabled button: " + label);
    button.click();
    flushSync();
  }
  function card() {
    const el = target.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Card text"]',
    );
    if (!el) throw new Error("No editable card");
    return el;
  }
  function preview() {
    const el = target.querySelector<HTMLElement>(".CanvasNode__markdown");
    if (!el) throw new Error("No card preview");
    return el;
  }
  return {
    target,
    click,
    card,
    preview,
    service,
    open,
    canvas,
    path,
    read,
    registry,
    vault,
  };
}

it("adds, edits, drags once, undoes, redoes, saves and reopens a card", async () => {
  const e = await editor('{"nodes":[],"edges":[],"custom":{"keep":true}}');
  e.click("Add card");
  const text = e.card();
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(text);
  });
  text.value = "Plan";
  text.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  const surface = e.target.querySelector<HTMLElement>('[role="application"]');
  const handle = e.target.querySelector('button[aria-label="Move card"]');
  if (!surface || !handle) throw new Error("Missing drag controls");
  surface.setPointerCapture = vi.fn();
  const before = e.canvas.get_state("tab")?.canvas_data?.nodes[0];
  if (!before) throw new Error("Missing card");
  const pointer = (type: string, x: number, target: Element) => {
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: 40,
        bubbles: true,
      }),
    );
    flushSync();
  };
  pointer("pointerdown", 50, handle);
  pointer("pointermove", 75, surface);
  pointer("pointermove", 99, surface);
  expect(e.canvas.get_state("tab")?.canvas_data?.nodes[0]?.x).toBe(before.x);
  pointer("pointerup", 110, surface);
  expect(e.canvas.get_state("tab")?.canvas_data?.nodes[0]?.x).toBe(
    before.x + 30,
  );
  e.click("Undo");
  expect(e.canvas.get_state("tab")?.canvas_data?.nodes[0]?.x).toBe(before.x);
  expect(e.card().value).toBe("Plan");
  e.click("Redo");
  e.click("Save");
  await vi.waitFor(() => {
    expect(e.target.querySelector('[role="status"]')?.textContent).toBe(
      "Saved",
    );
  });
  expect(JSON.parse(e.read())).toMatchObject({
    nodes: [{ text: "Plan", x: before.x + 30 }],
    custom: { keep: true },
  });
  e.service.close_canvas("tab");
  await e.open();
  flushSync();
  expect(e.preview().textContent.trim()).toBe("Plan");
  e.click("Add card");
  expect(
    e.target.querySelectorAll('textarea[aria-label="Card text"]'),
  ).toHaveLength(1);
});

function text_board(text: string) {
  return JSON.stringify({
    nodes: [
      { id: "a", type: "text", text, x: 0, y: 0, width: 200, height: 120 },
    ],
    edges: [],
  });
}

it("renders card markdown and edits the raw text on double-click or Enter", async () => {
  const e = await editor(text_board("**Plan**\nnext"));
  expect(e.target.querySelector("textarea")).toBeNull();
  expect(e.preview().innerHTML).toContain("<strong>Plan</strong><br>");

  e.preview().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(e.card());
  });
  expect(e.card().value).toBe("**Plan**\nnext");
  e.card().value = "*Done*";
  e.card().dispatchEvent(new Event("input", { bubbles: true }));
  e.card().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(e.preview());
  });
  expect(e.target.querySelector("textarea")).toBeNull();
  expect(e.preview().innerHTML).toContain("<em>Done</em>");

  e.preview().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(e.card());
  });
  const has_focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  onTestFinished(() => {
    has_focus.mockRestore();
  });
  e.card().blur();
  flushSync();
  expect(e.card().value).toBe("*Done*");
  e.card().focus();
  has_focus.mockReturnValue(true);
  control<HTMLButtonElement>(e.target, "Move card").focus();
  flushSync();
  expect(e.target.querySelector("textarea")).toBeNull();
  expect(e.canvas.get_state("tab")?.canvas_data?.nodes[0]).toMatchObject({
    text: "*Done*",
  });
});

it("renders sanitized card markdown on a watch-only board", async () => {
  const e = await editor(text_board("# Goal\n<script>alert(1)</script>"));
  if (!e.vault.vault) throw new Error("Missing test vault");
  e.canvas.watched_board = { vaultId: e.vault.vault.id, path: "Board.canvas" };
  flushSync();
  expect(e.target.querySelector("textarea")).toBeNull();
  expect(e.preview().innerHTML).toContain("<h1>Goal</h1>");
  expect(e.preview().innerHTML).not.toContain("<script");
});

it("shows a copyable draft after a stale save without changing the external file", async () => {
  const e = await editor('{"nodes":[],"edges":[]}');
  e.click("Add card");
  const external = '{"nodes":[],"edges":[],"external":1}';
  writeFileSync(e.path, external);
  e.click("Save");
  await vi.waitFor(() => {
    expect(e.target.querySelector('[role="alert"]')?.textContent).toContain(
      "Board changed on disk",
    );
  });
  expect(e.target.textContent).toContain("Retry save");
  const draft =
    e.target.querySelector<HTMLTextAreaElement>("textarea[readonly]");
  expect(JSON.parse(draft?.value ?? "{}")).toMatchObject({
    nodes: [{ type: "text" }],
  });
  expect(e.read()).toBe(external);
});

it("disables editing for a board with unsupported records", async () => {
  const source = '{"nodes":[{"id":"malformed"}],"edges":[]}';
  const e = await editor(source);
  expect(e.target.textContent).not.toContain("Add card");
  expect(e.target.textContent).toContain(
    e.canvas.get_state("tab")?.board?.readonly_reason,
  );
  expect(e.read()).toBe(source);
});

const connected = JSON.stringify({
  nodes: ["a", "b"].map((id, i) => ({
    id,
    type: "text",
    text: id,
    x: i * 340,
    y: -20,
    width: 180,
    height: 32,
  })),
  edges: [
    { id: "from-b", fromNode: "b", toNode: "a", color: "2", label: "back" },
  ],
});

function control<T extends HTMLElement>(target: Element, label: string): T {
  const element = target.querySelector<T>('[aria-label="' + label + '"]');
  if (!element) throw new Error("Missing control: " + label);
  return element;
}

it("resizes at 2× zoom and restores geometry and both incident edges in one undo", async () => {
  const e = await editor(connected);
  const graph = () => e.canvas.get_state("tab")?.canvas_data;
  const handle = control<HTMLButtonElement>(e.target, "Resize card");
  const surface = control<HTMLDivElement>(e.target, "Canvas");
  surface.setPointerCapture = vi.fn();
  const pointer = (el: Element, type: string, x: number, y: number) => {
    el.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 2,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    );
    flushSync();
  };
  pointer(handle, "pointerdown", 300, 200);
  pointer(surface, "pointermove", 340, 250);
  expect(graph()?.nodes[0]?.width).toBe(180);
  pointer(surface, "pointerup", 360, 200);
  expect(graph()?.nodes[0]).toMatchObject({
    width: 210,
    height: 32,
    x: 0,
    y: -20,
  });
  handle.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  );
  flushSync();
  expect(graph()?.nodes[0]?.height).toBe(42);
  const select = (label: string, id: string) => {
    const el = control<HTMLSelectElement>(e.target, label);
    el.value = id;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    return el;
  };
  const selection = select("Board selection", "a");
  select("Connect to", "b");
  const label = control<HTMLInputElement>(e.target, "Connection label");
  label.value = "next";
  label.dispatchEvent(new Event("input", { bubbles: true }));
  e.click("Connect");
  expect(graph()?.edges[1]).toMatchObject({
    fromNode: "a",
    toNode: "b",
    label: "next",
  });
  const before_delete = graph();
  if (!before_delete) throw new Error("Missing board");
  select("Board selection", "from-b");
  e.click("Disconnect");
  expect(graph()?.edges).toHaveLength(1);
  e.click("Undo");
  select("Board selection", "a");
  selection.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
  );
  flushSync();
  expect(graph()?.nodes.map((n) => n.id)).toEqual(["b"]);
  expect(graph()?.edges).toEqual([]);
  e.click("Undo");
  expect(graph()).toEqual(before_delete);
  e.click("Redo");
  e.click("Save");
  await vi.waitFor(() => {
    expect(JSON.parse(e.read())).toEqual({
      nodes: [before_delete.nodes[1]],
      edges: [],
    });
  });
  e.service.close_canvas("tab");
  await e.open();
  expect(graph()).toEqual(JSON.parse(e.read()));
});

it("hides graph controls and rejects all graph actions on a watched board", async () => {
  const e = await editor(connected);
  if (!e.vault.vault) throw new Error("Missing test vault");
  e.canvas.watched_board = { vaultId: e.vault.vault.id, path: "Board.canvas" };
  flushSync();
  for (const label of ["Resize card", "Board selection", "Connect to"]) {
    expect(e.target.querySelector('[aria-label="' + label + '"]')).toBeNull();
  }
  await e.registry.execute(ACTION_IDS.canvas_resize_card, "tab", "a", 300, 200);
  await e.registry.execute(
    ACTION_IDS.canvas_connect,
    "tab",
    "a",
    "b",
    "blocked",
  );
  await e.registry.execute(ACTION_IDS.canvas_delete_item, "tab", "from-b");
  await e.registry.execute(ACTION_IDS.canvas_delete_item, "tab", "a");
  await e.registry.execute(ACTION_IDS.canvas_save, "tab");
  expect(e.canvas.get_state("tab")?.canvas_data).toEqual(JSON.parse(connected));
  expect(e.canvas.get_state("tab")?.is_dirty).toBe(false);
  expect(e.read()).toBe(connected);
});
