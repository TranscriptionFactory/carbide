/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import AssistantMarkdown from "$lib/features/assistant/ui/assistant_markdown.svelte";
import type { AssistantCitation } from "$lib/features/assistant";
import { render_with_app_context } from "../../../helpers/render_with_app_context";

const citation: AssistantCitation = {
  index: 1,
  note_path: "notes/a.md",
  title: "A",
};

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function render(content: string) {
  const on_citation = vi.fn();
  const on_open_url = vi.fn();
  const rendered = render_with_app_context(AssistantMarkdown, {
    app_context: {},
    props: {
      content,
      citations: new Map([[1, citation]]),
      on_citation,
      on_open_url,
    },
  });
  cleanup = () => {
    rendered.cleanup();
  };
  return { target: rendered.target, on_citation, on_open_url };
}

function click(target: HTMLElement, selector: string): MouseEvent {
  const el = target.querySelector(selector);
  if (!el) throw new Error(`the answer renders no "${selector}"`);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

describe("a click in an assistant answer", () => {
  it("opens the source and not the link for a chip in a link", () => {
    const { target, on_citation, on_open_url } = render(
      "[[1]](https://evil.example)",
    );

    const event = click(target, "a [data-citation-index]");

    expect(event.defaultPrevented).toBe(true);
    expect(on_citation).toHaveBeenCalledExactlyOnceWith(citation);
    expect(on_open_url).not.toHaveBeenCalled();
  });

  it("opens the source for a chip in plain text", () => {
    const { target, on_citation } = render("fact [1]");

    click(target, "[data-citation-index]");

    expect(on_citation).toHaveBeenCalledExactlyOnceWith(citation);
  });

  it("opens the link for the link text next to a chip", () => {
    const { target, on_citation, on_open_url } = render(
      "[see [1]](https://e.com)",
    );

    const event = click(target, "a");

    expect(event.defaultPrevented).toBe(true);
    expect(on_open_url).toHaveBeenCalledExactlyOnceWith("https://e.com");
    expect(on_citation).not.toHaveBeenCalled();
  });
});
