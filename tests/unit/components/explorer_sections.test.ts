/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import OpenEditorsSection from "$lib/features/tab/ui/open_editors_section.svelte";
import TimelineSection from "$lib/features/git/ui/timeline_section.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";
import {
  create_open_note_state,
  create_test_note,
} from "../helpers/test_fixtures";
import { make_session } from "../helpers/assistant_session_fixtures";

function render(
  component: typeof OpenEditorsSection,
  stores = create_app_stores(),
) {
  const execute = vi.fn();
  const rendered = render_with_app_context(component, {
    app_context: {
      stores,
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
  });
  return { stores, execute, ...rendered };
}

function all(target: Element, testid: string) {
  return Array.from(
    target.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`),
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("OpenEditorsSection", () => {
  function stores_with_tabs() {
    const stores = create_app_stores();
    const a = stores.tab.open_tab(as_note_path("a.md"), "A");
    stores.tab.open_tab(as_note_path("b.md"), "B");
    stores.tab.set_dirty(a.id, true);
    stores.ui.explorer_open_editors_expanded = true;
    return { stores, a };
  }

  it("starts collapsed", () => {
    const { stores } = render(OpenEditorsSection);
    expect(stores.ui.explorer_open_editors_expanded).toBe(false);
  });

  it("lists one row per tab in tab order with dirty marks", () => {
    const { stores } = stores_with_tabs();
    const { target, cleanup } = render(OpenEditorsSection, stores);
    const rows = all(target, "open-editor-row");
    expect(rows.map((r) => r.textContent?.trim())).toEqual(["A", "B"]);
    expect(
      rows[0]?.querySelector('[aria-label="Unsaved changes"]'),
    ).not.toBeNull();
    expect(rows[1]?.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    cleanup();
  });

  it("marks pinned tabs and highlights the active row", () => {
    const { stores, a } = stores_with_tabs();
    const first = stores.tab.tabs[0];
    if (first) first.is_pinned = true;
    stores.tab.activate_tab(a.id);
    const { target, cleanup } = render(OpenEditorsSection, stores);
    const rows = all(target, "open-editor-row");
    expect(rows[0]?.querySelector('[aria-label="Pinned"]')).not.toBeNull();
    expect(rows[0]?.getAttribute("aria-current")).toBe("true");
    expect(rows[1]?.hasAttribute("aria-current")).toBe(false);
    cleanup();
  });

  it("activates the clicked tab", () => {
    const { stores } = stores_with_tabs();
    const { target, execute, cleanup } = render(OpenEditorsSection, stores);
    all(target, "open-editor-row")[1]?.click();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.tab_activate,
      stores.tab.tabs[1]?.id,
    );
    cleanup();
  });

  it("closes a tab without activating it", () => {
    const { stores } = stores_with_tabs();
    const { target, execute, cleanup } = render(OpenEditorsSection, stores);
    all(target, "open-editor-close")[0]?.click();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.tab_close,
      stores.tab.tabs[0]?.id,
    );
    cleanup();
  });

  it("labels an assistant tab with its session's current title", () => {
    const stores = create_app_stores();
    stores.tab.open_assistant_session_tab("assistant:s1", "Assistant", "s1");
    stores.assistant_sessions.sessions = [
      make_session({ id: "s1", title: "Renamed chat" }),
    ];
    stores.ui.explorer_open_editors_expanded = true;
    const { target, cleanup } = render(OpenEditorsSection, stores);
    expect(all(target, "open-editor-row")[0]?.textContent).toContain(
      "Renamed chat",
    );
    cleanup();
  });
});

describe("TimelineSection", () => {
  const commits = [
    {
      hash: "c2".padEnd(40, "0"),
      short_hash: "c200000",
      author: "a",
      timestamp_ms: Date.now() - 5 * 60_000,
      message: "Checkpoint: draft",
    },
    {
      hash: "c1".padEnd(40, "0"),
      short_hash: "c100000",
      author: "a",
      timestamp_ms: Date.now() - 3 * 3600_000,
      message: "Update: a",
    },
  ];

  function stores_for_timeline(options: { note?: boolean; loaded?: boolean }) {
    const stores = create_app_stores();
    stores.git.set_enabled(true);
    stores.ui.explorer_timeline_expanded = true;
    if (options.note) {
      const note = {
        ...create_test_note("a", "A"),
        path: as_note_path("a.md"),
      };
      stores.editor.set_open_note(create_open_note_state(note));
    }
    if (options.loaded) {
      stores.git.set_timeline(commits, "a.md");
    }
    return stores;
  }

  it("is absent when git is disabled", () => {
    const stores = stores_for_timeline({ note: true });
    stores.git.set_enabled(false);
    const { target, cleanup } = render(TimelineSection, stores);
    expect(target.textContent?.trim()).toBe("");
    cleanup();
  });

  it("starts collapsed", () => {
    const { stores } = render(TimelineSection);
    expect(stores.ui.explorer_timeline_expanded).toBe(false);
  });

  it("shows an empty state when no note is active", () => {
    const { target, cleanup } = render(
      TimelineSection,
      stores_for_timeline({}),
    );
    expect(target.textContent).toContain("No note selected");
    cleanup();
  });

  it("shows an empty state when the note has no history", () => {
    const stores = stores_for_timeline({ note: true });
    stores.git.set_timeline([], "a.md");
    const { target, cleanup } = render(TimelineSection, stores);
    expect(target.textContent).toContain("No history for this note");
    cleanup();
  });

  it("ignores a timeline loaded for a different note", () => {
    const stores = stores_for_timeline({ note: true });
    stores.git.set_timeline(commits, "other.md");
    const { target, cleanup } = render(TimelineSection, stores);
    expect(all(target, "timeline-entry")).toHaveLength(0);
    cleanup();
  });

  it("lists entries newest first with a distinct checkpoint icon and relative time", () => {
    const stores = stores_for_timeline({ note: true, loaded: true });
    const { target, cleanup } = render(TimelineSection, stores);
    const entries = all(target, "timeline-entry");
    expect(entries.map((e) => e.getAttribute("data-checkpoint"))).toEqual([
      "true",
      "false",
    ]);
    expect(entries[0]?.textContent).toContain("Checkpoint: draft");
    expect(entries[0]?.textContent).toContain("5m ago");
    expect(entries[1]?.textContent).toContain("3h ago");
    expect(
      entries[0]?.querySelector('[aria-label="Checkpoint"]'),
    ).not.toBeNull();
    expect(entries[1]?.querySelector('[aria-label="Checkpoint"]')).toBeNull();
    cleanup();
  });

  it("opens version history at the clicked commit", () => {
    const stores = stores_for_timeline({ note: true, loaded: true });
    const { target, execute, cleanup } = render(TimelineSection, stores);
    all(target, "timeline-entry")[1]?.click();
    flushSync();
    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.git_open_history_at_commit,
      {
        hash: commits[1]?.hash,
        short_hash: "c100000",
      },
    );
    cleanup();
  });
});
