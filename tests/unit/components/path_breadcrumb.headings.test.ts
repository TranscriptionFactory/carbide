/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import PathBreadcrumb from "$lib/features/folder/ui/path_breadcrumb.svelte";
import type { OutlineHeading } from "$lib/features/outline";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

function heading(level: number, text: string): OutlineHeading {
  return { id: `h-${String(level)}-${text}`, level, text, pos: 0 };
}

const RESULTS = heading(2, "Results");
const METHOD = heading(3, "Method");
const SAMPLES = heading(4, "Samples");
const DISCUSSION = heading(2, "Discussion");
const HEADINGS = [RESULTS, METHOD, SAMPLES, DISCUSSION];

function render_breadcrumb(
  heading_path: OutlineHeading[],
  headings = HEADINGS,
) {
  const on_select_heading = vi.fn();
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(PathBreadcrumb, {
    target,
    props: {
      note_path: "notes/paper.md",
      note_title: null,
      vault_name: "Vault",
      headings,
      heading_path,
      on_select_folder: vi.fn(),
      on_reveal_note: vi.fn(),
      on_select_heading,
    },
  });
  flushSync();
  return {
    target,
    on_select_heading,
    cleanup: () => {
      void unmount(app);
      target.remove();
      flushSync();
    },
  };
}

function query_all(selector: string): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>(selector)];
}

function open_menu(target: Element) {
  target
    .querySelector<HTMLButtonElement>('[data-testid="breadcrumb-heading-menu"]')
    ?.click();
  flushSync();
}

function options(): HTMLElement[] {
  return query_all('[data-testid="breadcrumb-heading-option"]');
}

function type_filter(text: string): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>(
    '[data-testid="breadcrumb-heading-filter"]',
  );
  if (!input) throw new Error("filter input not rendered");
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  return input;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("PathBreadcrumb heading segments", () => {
  it("shows no heading segment for a note without headings", () => {
    const { target, cleanup } = render_breadcrumb([], []);
    expect(
      target.querySelector('[data-testid="breadcrumb-heading"]'),
    ).toBeNull();
    expect(
      target.querySelector('[data-testid="breadcrumb-heading-menu"]'),
    ).toBeNull();
    cleanup();
  });

  it("continues the path into the active heading's ancestors", () => {
    const path = [RESULTS, METHOD];
    const { target, cleanup } = render_breadcrumb(path);

    const parents = [
      ...target.querySelectorAll('[data-testid="breadcrumb-heading"]'),
    ].map((el) => el.textContent?.trim());
    const current = target
      .querySelector('[data-testid="breadcrumb-heading-menu"]')
      ?.textContent?.trim();

    expect(parents).toEqual(["Results"]);
    expect(current).toBe("Method");
    cleanup();
  });

  it("jumps to an ancestor heading when its segment is clicked", () => {
    const path = [RESULTS, METHOD];
    const { target, on_select_heading, cleanup } = render_breadcrumb(path);

    target
      .querySelector<HTMLButtonElement>('[data-testid="breadcrumb-heading"]')
      ?.click();

    expect(on_select_heading).toHaveBeenCalledWith(RESULTS.id);
    cleanup();
  });
});

describe("PathBreadcrumb heading dropdown", () => {
  it("lists every heading, indented by level relative to the shallowest", () => {
    const { target, cleanup } = render_breadcrumb([RESULTS]);
    open_menu(target);

    expect(options().map((el) => el.textContent?.trim())).toEqual([
      "Results",
      "Method",
      "Samples",
      "Discussion",
    ]);
    expect(options().map((el) => el.style.paddingInlineStart)).toEqual([
      "8px",
      "20px",
      "32px",
      "8px",
    ]);
    cleanup();
  });

  it("marks the active heading as selected", () => {
    const { target, cleanup } = render_breadcrumb([RESULTS, METHOD]);
    open_menu(target);

    const selected = options().filter(
      (el) => el.getAttribute("aria-selected") === "true",
    );
    expect(selected.map((el) => el.textContent?.trim())).toEqual(["Method"]);
    cleanup();
  });

  it("narrows the list with the filter field, case-insensitively", () => {
    const { target, cleanup } = render_breadcrumb([RESULTS]);
    open_menu(target);

    type_filter("SAM");

    expect(options().map((el) => el.textContent?.trim())).toEqual(["Samples"]);
    cleanup();
  });

  it("shows an empty message when nothing matches", () => {
    const { target, cleanup } = render_breadcrumb([RESULTS]);
    open_menu(target);

    type_filter("zzz");

    expect(options()).toHaveLength(0);
    expect(document.body.textContent).toContain("No matching headings");
    cleanup();
  });

  it("jumps to the chosen heading and closes", () => {
    const { target, on_select_heading, cleanup } = render_breadcrumb([RESULTS]);
    open_menu(target);

    options()[3]?.click();
    flushSync();

    expect(on_select_heading).toHaveBeenCalledWith(DISCUSSION.id);
    expect(
      target
        .querySelector('[data-testid="breadcrumb-heading-menu"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    cleanup();
  });

  it("jumps to the first match when Enter is pressed in the filter", () => {
    const { target, on_select_heading, cleanup } = render_breadcrumb([RESULTS]);
    open_menu(target);

    const input = type_filter("dis");
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    flushSync();

    expect(on_select_heading).toHaveBeenCalledWith(DISCUSSION.id);
    cleanup();
  });
});
