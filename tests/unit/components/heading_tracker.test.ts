/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import { ACTION_IDS } from "$lib/app";
import HeadingTracker from "$lib/features/outline/ui/heading_tracker.svelte";
import type { OutlineHeading } from "$lib/features/outline";
import { as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { flushSync } from "../helpers/svelte_client_runtime";
import { render_with_app_context } from "../helpers/render_with_app_context";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function heading(level: number, text: string): OutlineHeading {
  return { id: `h-${String(level)}-${text}`, level, text, pos: 0 };
}

const RESULTS = heading(1, "results");
const METHOD = heading(2, "method");
const SETUP = heading(3, "setup");
const ANALYSIS = heading(2, "analysis");
const HEADINGS = [RESULTS, METHOD, SETUP, ANALYSIS];
const TOPS = [0, 400, 800, 1600];

function create_scroller(): HTMLElement {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollHeight", { value: 4000 });
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  document.body.appendChild(scroller);
  return scroller;
}

function setup(
  options: { sticky?: boolean; headings_owner?: "note" | "document" } = {},
) {
  const stores = create_app_stores();
  stores.editor.open_note = {
    meta: { path: as_note_path("note.md") },
  } as unknown as OpenNoteState;
  stores.ui.editor_settings.sticky_headings = options.sticky ?? true;
  const scroller = create_scroller();
  const measure_heading_tops = vi.fn(() => TOPS);
  const execute = vi.fn();
  const app_context = {
    stores,
    services: {
      editor: {
        heading_scroll_container: () => scroller,
        measure_heading_tops,
      },
    },
    action_registry: { execute },
  } as unknown as Partial<AppContext>;

  stores.outline.set_headings(
    HEADINGS,
    options.headings_owner === "document" ? "doc.html" : "note.md",
  );
  const rendered = render_with_app_context(HeadingTracker, { app_context });
  vi.runAllTimers();
  flushSync();

  function scroll_to(top: number) {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
    vi.runAllTimers();
    flushSync();
  }

  return {
    target: rendered.target,
    cleanup: () => {
      rendered.cleanup();
    },
    stores,
    scroll_to,
    execute,
    measure_heading_tops,
  };
}

function sticky_texts(target: Element): string[] {
  return [
    ...target.querySelectorAll<HTMLElement>('[data-testid="sticky-heading"]'),
  ].map((el) => el.textContent?.trim() ?? "");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.spyOn(performance, "now").mockReturnValue(10_000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("HeadingTracker scroll spy", () => {
  it("updates the active heading on scroll with no Outline panel mounted", () => {
    const { stores, scroll_to, cleanup } = setup();
    expect(stores.outline.active_heading_id).toBe(RESULTS.id);

    scroll_to(900);
    expect(stores.outline.active_heading_id).toBe(SETUP.id);

    scroll_to(1600);
    expect(stores.outline.active_heading_id).toBe(ANALYSIS.id);
    cleanup();
  });

  it("measures heading positions once, not on every scroll frame", () => {
    const { scroll_to, measure_heading_tops, cleanup } = setup();
    const calls = measure_heading_tops.mock.calls.length;

    scroll_to(300);
    scroll_to(900);
    scroll_to(1200);

    expect(measure_heading_tops.mock.calls.length).toBe(calls);
    cleanup();
  });

  it("leaves the active heading alone while the outline holds a document's headings", () => {
    const { stores, cleanup } = setup({ headings_owner: "document" });
    stores.outline.set_active_heading("from-document-viewer");
    vi.runAllTimers();
    flushSync();

    expect(stores.outline.active_heading_id).toBe("from-document-viewer");
    cleanup();
  });
});

describe("HeadingTracker sticky headings", () => {
  it("pins nothing while the first heading is still in view", () => {
    const { target, cleanup } = setup();
    expect(target.querySelector('[data-testid="sticky-headings"]')).toBeNull();
    cleanup();
  });

  it("pins only the headings that are above the viewport", () => {
    const { target, scroll_to, cleanup } = setup();

    scroll_to(500);
    expect(sticky_texts(target)).toEqual(["results", "method"]);

    scroll_to(900);
    expect(sticky_texts(target)).toEqual(["results", "method", "setup"]);

    scroll_to(1700);
    expect(sticky_texts(target)).toEqual(["results", "analysis"]);
    cleanup();
  });

  it("scrolls to a pinned heading when it is clicked", () => {
    const { target, scroll_to, execute, cleanup } = setup();
    scroll_to(900);

    const lines = target.querySelectorAll<HTMLButtonElement>(
      '[data-testid="sticky-heading"]',
    );
    lines[1]?.click();

    expect(execute).toHaveBeenCalledWith(
      ACTION_IDS.outline_scroll_to_heading,
      METHOD.id,
    );
    cleanup();
  });

  it("shows no sticky headings when the setting is off", () => {
    const { target, stores, scroll_to, cleanup } = setup({ sticky: false });
    scroll_to(900);

    expect(target.querySelector('[data-testid="sticky-headings"]')).toBeNull();
    expect(stores.outline.active_heading_id).toBe(SETUP.id);
    cleanup();
  });
});
