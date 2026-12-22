import { SvelteMap } from "svelte/reactivity";
import {
  is_live_run,
  type AssistantUserError,
  type RunEvent,
  type RunId,
  type RunRecord,
  type RunSpec,
  type RunStatus,
} from "$lib/features/assistant/types/run";

// I2: run lifetime is independent of surface lifetime. Records live here until
// they terminate or are explicitly stopped; closing a menu, tab, or panel must
// never remove one.
export class AssistantRunStore {
  runs = new SvelteMap<RunId, RunRecord>();
  text_by_run = new SvelteMap<RunId, string>();

  get all(): RunRecord[] {
    return [...this.runs.values()].sort((a, b) => a.started_at - b.started_at);
  }

  get active(): RunRecord[] {
    return this.all.filter((run) => is_live_run(run.status));
  }

  get active_count(): number {
    return this.active.length;
  }

  get has_error(): boolean {
    return this.all.some((run) => run.status === "error");
  }

  get(id: RunId): RunRecord | null {
    return this.runs.get(id) ?? null;
  }

  text_of(id: RunId): string {
    return this.text_by_run.get(id) ?? "";
  }

  start(id: RunId, spec: RunSpec, started_at: number): void {
    this.runs.set(id, {
      id,
      kind: spec.kind,
      label: spec.label,
      status: "starting",
      started_at,
      provider_id: spec.provider?.id ?? null,
      provider_session_id: null,
      origin: spec.origin ?? {},
      error: null,
      stats: null,
      open_permissions: [],
    });
    this.text_by_run.set(id, "");
  }

  apply_event(id: RunId, event: RunEvent): void {
    const record = this.runs.get(id);
    if (!record) return;

    switch (event.type) {
      case "session":
        this.amend(record, {
          provider_session_id: event.provider_session_id,
        });
        return;
      case "text":
        this.text_by_run.set(id, this.text_of(id) + event.text);
        this.resume(record);
        return;
      case "reasoning":
        this.resume(record);
        return;
      case "tool_start":
      case "tool_update":
      case "tool_end":
        return;
      case "permission_request":
        this.amend(record, {
          status: "awaiting_permission",
          open_permissions: [...record.open_permissions, event.request_id],
        });
        return;
      case "permission_resolved":
        this.close_permission(record, event.request_id);
        return;
      case "error":
        this.set_error(id, { message: event.message, detail: event.message });
        return;
      case "done":
        this.amend(record, { status: "done", stats: event.stats ?? null });
        return;
    }
  }

  // The kernel humanizes once and lands the pair here: `message` is what a
  // surface shows, `detail` is the raw provider text behind a disclosure.
  set_error(id: RunId, error: AssistantUserError): void {
    const record = this.runs.get(id);
    if (!record) return;
    this.amend(record, { status: "error", error });
  }

  // The kernel opens a record before it resolves a provider, so the id lands
  // after the fact rather than at start().
  set_provider(id: RunId, provider_id: string): void {
    const record = this.runs.get(id);
    if (!record) return;
    this.amend(record, { provider_id });
  }

  set_status(id: RunId, status: RunStatus): void {
    const record = this.runs.get(id);
    if (!record) return;
    this.amend(record, { status });
  }

  clear_terminated(): void {
    for (const record of [...this.runs.values()]) {
      if (is_live_run(record.status)) continue;
      this.runs.delete(record.id);
      this.text_by_run.delete(record.id);
    }
  }

  // A parallel call can produce output while another waits for the user.
  private resume(record: RunRecord): void {
    if (record.open_permissions.length > 0) return;
    this.amend(record, { status: "streaming" });
  }

  private close_permission(record: RunRecord, request_id: string): void {
    const open_permissions = record.open_permissions.filter(
      (open) => open !== request_id,
    );
    const resumes =
      record.status === "awaiting_permission" && open_permissions.length === 0;
    this.amend(record, {
      open_permissions,
      ...(resumes ? { status: "streaming" } : {}),
    });
  }

  // Records are plain objects inside a SvelteMap, so only a set() is reactive.
  private amend(record: RunRecord, changes: Partial<RunRecord>): void {
    this.runs.set(record.id, { ...record, ...changes });
  }
}
