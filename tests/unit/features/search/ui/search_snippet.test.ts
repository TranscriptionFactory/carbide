/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import SearchSnippet from "$lib/features/search/ui/search_snippet.svelte";

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];

function render(snippet: string): HTMLElement {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(SearchSnippet, { target, props: { snippet } });
  flushSync();
  mounted.push({ app, target });
  return target;
}

afterEach(() => {
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
});

describe("SearchSnippet", () => {
  it("marks the matched words and leaves the rest as text", () => {
    const target = render("sparse <b>probe</b> study of <b>layers</b>");

    expect(
      [...target.querySelectorAll("mark")].map((mark) => mark.textContent),
    ).toEqual(["probe", "layers"]);
    expect(target.textContent).toBe("sparse probe study of layers");
  });

  it("shows markup from the note as text, never as elements", () => {
    const target = render(
      'a &lt;b&gt; <b>hit</b> <script>alert(1)</script> <img src="x">',
    );

    expect(target.querySelector("script, img")).toBeNull();
    expect(target.textContent).toBe(
      'a &lt;b&gt; hit <script>alert(1)</script> <img src="x">',
    );
  });
});
