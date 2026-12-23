/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import {
  attach_lsp_link_handler,
  render_lsp_markdown,
} from "$lib/features/editor/adapters/lsp_tooltip_renderer";

describe("a click on a link in an LSP hover", () => {
  it("sends the decoded path of a file with a space in its name", () => {
    const container = document.createElement("div");
    container.innerHTML = render_lsp_markdown("[x](</outside/a b.md>)");
    const on_internal = vi.fn();
    const on_external = vi.fn();
    attach_lsp_link_handler(container, on_internal, on_external);

    container
      .querySelector("a")
      ?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );

    expect(on_internal.mock.calls).toEqual([["/outside/a b.md"]]);
    expect(on_external).not.toHaveBeenCalled();
  });
});
