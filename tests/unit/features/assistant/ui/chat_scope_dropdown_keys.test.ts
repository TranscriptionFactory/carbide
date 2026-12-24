/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import ChatScopeBar from "$lib/features/assistant/ui/chat_scope_bar.svelte";

let cleanups: Array<() => void> = [];
let scrolled: string[] = [];

function open_dropdown(folder_paths: string[]) {
  const on_scope_change = vi.fn();
  const reactive = create_replaceable_props({
    scope: {},
    folder_paths,
    tags: [],
    saved_views: [],
    active_note_path: null,
    on_scope_change,
  });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(ChatScopeBar, { target, props: reactive.props });
  cleanups.push(() => {
    void unmount(app);
    target.remove();
  });
  const input = target.querySelector("input");
  if (!input) throw new Error("no scope field");
  input.dispatchEvent(new Event("focus"));
  flushSync();
  return {
    on_scope_change,
    replace(patch: Partial<typeof reactive.props>) {
      reactive.replace(patch);
      flushSync();
    },
    type(text: string) {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    },
    press(key: string) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      flushSync();
    },
  };
}

beforeEach(() => {
  scrolled = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.textContent.trim());
  };
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

describe("the arrow keys in the scope list", () => {
  it("keep the selected row in view", () => {
    const bar = open_dropdown(["alpha", "beta", "gamma"]);

    bar.press("ArrowDown");
    bar.press("ArrowDown");
    expect(scrolled.at(-1)).toContain("beta");

    bar.press("ArrowUp");
    expect(scrolled.at(-1)).toContain("alpha");
  });

  it("select the first row of a list that was empty", () => {
    const bar = open_dropdown([]);
    bar.type("alp");
    bar.press("ArrowDown");

    bar.replace({ folder_paths: ["alpha", "alps"] });
    bar.press("Enter");

    expect(bar.on_scope_change).toHaveBeenCalledWith({ folders: ["alpha"] });
  });
});
