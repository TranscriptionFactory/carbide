import { describe, expect, it } from "vitest";
import { AssistantRunStore } from "$lib/features/assistant";
import { make_provider, make_run_spec } from "../helpers/assistant_fixtures";

function start_run(store: AssistantRunStore, id: string, started_at = 0) {
  store.start(id, make_run_spec({ provider: make_provider() }), started_at);
}

describe("AssistantRunStore", () => {
  it("inserts a starting record carrying the spec's kind, label and origin", () => {
    const store = new AssistantRunStore();

    store.start(
      "run-1",
      make_run_spec({
        kind: "chat",
        label: "Ask about the vault",
        provider: make_provider(),
        origin: { note_path: "docs/demo.md", session_id: "chat-7" },
      }),
      1_700_000_000,
    );

    expect(store.get("run-1")).toEqual({
      id: "run-1",
      kind: "chat",
      label: "Ask about the vault",
      status: "starting",
      started_at: 1_700_000_000,
      provider_id: "claude",
      provider_session_id: null,
      origin: { note_path: "docs/demo.md", session_id: "chat-7" },
      error: null,
      stats: null,
      open_permissions: [],
    });
    expect(store.text_of("run-1")).toBe("");
  });

  it("returns null and ignores events for an unknown run", () => {
    const store = new AssistantRunStore();

    store.apply_event("ghost", { type: "text", text: "nope" });

    expect(store.get("ghost")).toBeNull();
    expect(store.text_of("ghost")).toBe("");
    expect(store.all).toEqual([]);
  });

  it("flips to streaming and accumulates text on text events", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");

    store.apply_event("run-1", { type: "text", text: "Hello" });
    expect(store.get("run-1")?.status).toBe("streaming");

    store.apply_event("run-1", { type: "text", text: ", world" });

    expect(store.text_of("run-1")).toBe("Hello, world");
    expect(store.get("run-1")?.status).toBe("streaming");
  });

  it("records the provider session id without disturbing status", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");

    store.apply_event("run-1", {
      type: "session",
      provider_session_id: "sess-42",
    });

    expect(store.get("run-1")?.provider_session_id).toBe("sess-42");
    expect(store.get("run-1")?.status).toBe("starting");
  });

  it("parks on permission_request and resumes on resolution", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");
    store.apply_event("run-1", { type: "text", text: "hi" });

    store.apply_event("run-1", {
      type: "permission_request",
      request_id: "perm-1",
      tool_call_id: null,
      name: "bash",
      kind: "execute",
      input_summary: "ls",
      paths: [],
      mutating: true,
      options: [],
    });
    expect(store.get("run-1")?.status).toBe("awaiting_permission");

    store.apply_event("run-1", {
      type: "permission_resolved",
      request_id: "perm-1",
      outcome: "selected:allow_once",
      auto: false,
    });
    expect(store.get("run-1")?.status).toBe("streaming");
  });

  it("waits until each open prompt is answered", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");
    const ask = (request_id: string) => {
      store.apply_event("run-1", {
        type: "permission_request",
        request_id,
        name: "bash",
        kind: "execute",
        input_summary: "ls",
        paths: [],
        mutating: true,
        options: [],
      });
    };
    const answer = (request_id: string) => {
      store.apply_event("run-1", {
        type: "permission_resolved",
        request_id,
        outcome: "selected:allow_once",
        auto: false,
      });
    };
    ask("perm-1");
    ask("perm-2");

    answer("perm-1");
    expect(store.get("run-1")?.status).toBe("awaiting_permission");

    answer("perm-2");
    expect(store.get("run-1")?.status).toBe("streaming");
  });

  it("keeps waiting while a parallel call streams text", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");
    store.apply_event("run-1", {
      type: "permission_request",
      request_id: "perm-1",
      name: "bash",
      kind: "execute",
      input_summary: "ls",
      paths: [],
      mutating: true,
      options: [],
    });

    store.apply_event("run-1", { type: "text", text: "meanwhile" });
    store.apply_event("run-1", { type: "reasoning", text: "hm" });

    expect(store.get("run-1")?.status).toBe("awaiting_permission");
    expect(store.text_of("run-1")).toBe("meanwhile");
  });

  it("counts a run that waits for approval as active", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");

    store.set_status("run-1", "awaiting_permission");

    expect(store.active_count).toBe(1);
  });

  it("leaves status and text untouched for tool events", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");
    store.apply_event("run-1", { type: "text", text: "thinking" });

    store.apply_event("run-1", {
      type: "tool_start",
      id: "call-1",
      name: "read_file",
      kind: "read",
      input_summary: "docs/demo.md",
      paths: ["docs/demo.md"],
      mutating: false,
      locations: [],
    });
    store.apply_event("run-1", {
      type: "tool_end",
      id: "call-1",
      name: "read_file",
      ok: true,
      result_summary: "12 lines",
      paths: [],
      mutating: false,
    });

    expect(store.get("run-1")?.status).toBe("streaming");
    expect(store.text_of("run-1")).toBe("thinking");
  });

  it("terminates on done with stats and on error with the error retained", () => {
    const store = new AssistantRunStore();
    start_run(store, "done-run");
    start_run(store, "error-run");

    store.apply_event("done-run", {
      type: "done",
      stats: { duration_ms: 1200, num_turns: 2 },
    });
    store.apply_event("error-run", {
      type: "error",
      message: "Claude Code CLI not found",
    });

    expect(store.get("done-run")?.status).toBe("done");
    expect(store.get("done-run")?.stats).toEqual({
      duration_ms: 1200,
      num_turns: 2,
    });
    expect(store.get("error-run")?.status).toBe("error");
    expect(store.get("error-run")?.error).toEqual({
      message: "Claude Code CLI not found",
      detail: "Claude Code CLI not found",
    });
  });

  it("keeps the humanized message and the raw detail apart on set_error", () => {
    const store = new AssistantRunStore();
    const raw = "spawn claude ENOENT: failed to spawn";
    start_run(store, "run-1");

    store.set_error("run-1", {
      message: "Claude Code CLI not found — install it or pick another.",
      detail: raw,
    });

    const error = store.get("run-1")?.error;
    expect(store.get("run-1")?.status).toBe("error");
    expect(error?.detail).toBe(raw);
    expect(error?.message).not.toBe(raw);
  });

  it("ignores set_error for an unknown run", () => {
    const store = new AssistantRunStore();

    store.set_error("ghost", { message: "boom", detail: "boom" });

    expect(store.get("ghost")).toBeNull();
    expect(store.has_error).toBe(false);
  });

  it("orders all by start time and excludes terminated runs from active", () => {
    const store = new AssistantRunStore();
    start_run(store, "late", 300);
    start_run(store, "early", 100);
    start_run(store, "middle", 200);

    store.apply_event("early", { type: "done" });
    store.apply_event("middle", { type: "text", text: "streaming" });

    expect(store.all.map((run) => run.id)).toEqual(["early", "middle", "late"]);
    expect(store.active.map((run) => run.id)).toEqual(["middle", "late"]);
    expect(store.active_count).toBe(2);
  });

  it("reports has_error only while some record is in error", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1");
    start_run(store, "run-2", 1);

    expect(store.has_error).toBe(false);

    store.apply_event("run-2", { type: "error", message: "boom" });
    expect(store.has_error).toBe(true);

    store.clear_terminated();
    expect(store.has_error).toBe(false);
  });

  it("clears terminated runs and their text but keeps live ones", () => {
    const store = new AssistantRunStore();
    start_run(store, "done-run", 1);
    start_run(store, "error-run", 2);
    start_run(store, "aborted-run", 3);
    start_run(store, "live-run", 4);

    store.apply_event("done-run", { type: "done" });
    store.apply_event("error-run", { type: "error", message: "boom" });
    store.set_status("aborted-run", "aborted");
    store.apply_event("live-run", { type: "text", text: "still going" });

    store.clear_terminated();

    expect(store.all.map((run) => run.id)).toEqual(["live-run"]);
    expect(store.text_of("done-run")).toBe("");
    expect(store.text_of("live-run")).toBe("still going");
  });

  it("accumulates text per run without bleeding between runs", () => {
    const store = new AssistantRunStore();
    start_run(store, "run-1", 1);
    start_run(store, "run-2", 2);

    store.apply_event("run-1", { type: "text", text: "one " });
    store.apply_event("run-2", { type: "text", text: "two " });
    store.apply_event("run-1", { type: "text", text: "one" });

    expect(store.text_of("run-1")).toBe("one one");
    expect(store.text_of("run-2")).toBe("two ");
  });
});
