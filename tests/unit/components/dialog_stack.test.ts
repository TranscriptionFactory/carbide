/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DialogStackHarness from "../helpers/dialog_stack_harness.svelte";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

type Name = "first" | "second" | "question";

// Covers the animation frame of the bits-ui focus scope and its 24 ms scroll
// lock timer.
const SETTLE_MS = 60;

let cleanup = () => {};

beforeEach(stub_match_media);
afterEach(async () => {
  cleanup();
  await settle();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "getAnimations");
  document.body.replaceChildren();
});

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  flushSync();
}

async function render_stack() {
  const app = mount(DialogStackHarness, { target: document.body });
  const { open } = app as { open: Record<Name | "popover", boolean> };
  cleanup = () => void unmount(app);
  await settle();
  const set = async (name: Name, is_open: boolean) => {
    open[name] = is_open;
    await settle();
  };
  return { open, set };
}

function dialog_elements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')];
}

function title_of(element: Element | null | undefined): string {
  return (
    element?.querySelector('[data-slot="dialog-title"]')?.textContent?.trim() ??
    ""
  );
}

const titles = () => dialog_elements().map(title_of);

const focused_dialog = () =>
  title_of(document.activeElement?.closest('[aria-modal="true"]'));

async function press_escape() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
}

function field(name: "first" | "second"): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(
    `[data-testid="${name}-field"]`,
  );
  if (!found) throw new Error(`the ${name} field is not on the page`);
  return found;
}

function hold_exit_animations(): () => void {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  Element.prototype.getAnimations = function (this: Element) {
    return this.getAttribute("data-state") === "closed"
      ? [{ finished } as unknown as Animation]
      : [];
  };
  return finish;
}

const NAMES: Name[] = ["first", "second", "question"];
const SEQUENCES = NAMES.flatMap((below) =>
  NAMES.filter((top) => top !== below).map((top) => [below, top] as const),
);

describe("the dialog stack", () => {
  it.each(SEQUENCES)(
    "%s then %s: the last one is on top and closes first",
    async (below, top) => {
      const { set } = await render_stack();
      await set(below, true);
      await set(top, true);
      expect(titles()).toEqual([below, top]);
      expect(focused_dialog()).toBe(top);

      await press_escape();
      expect(titles()).toEqual([below]);
      expect(focused_dialog()).toBe(below);

      await press_escape();
      expect(titles()).toEqual([]);
    },
  );

  it.each(SEQUENCES)(
    "%s then %s: the top one keeps the focus when the other closes",
    async (below, top) => {
      const { set } = await render_stack();
      await set(below, true);
      await set(top, true);
      await set(below, false);
      expect(titles()).toEqual([top]);
      expect(focused_dialog()).toBe(top);
    },
  );

  it("goes to the dialog below when the element that had the focus is disabled", async () => {
    const { set } = await render_stack();
    await set("first", true);
    const input = field("first");
    input.focus();
    await set("second", true);
    input.disabled = true;
    await set("second", false);
    expect(focused_dialog()).toBe("first");
  });

  it("keeps the text of a dialog below while a question opens and closes", async () => {
    const { set } = await render_stack();
    await set("first", true);
    const input = field("first");
    input.value = "draft";
    input.focus();
    await set("question", true);
    await set("question", false);
    expect(field("first")).toBe(input);
    expect(input.value).toBe("draft");
    expect(document.activeElement).toBe(input);
  });

  it("keeps the same element on the page until the exit animation ends", async () => {
    const { set } = await render_stack();
    await set("first", true);
    const [dialog] = dialog_elements();
    const finish = hold_exit_animations();

    await set("first", false);
    expect(dialog_elements()).toEqual([dialog]);
    expect(dialog?.dataset.state).toBe("closed");

    finish();
    await settle();
    expect(dialog_elements()).toEqual([]);
  });

  it("shows one dialog when it opens again in its exit animation", async () => {
    const { set } = await render_stack();
    await set("first", true);
    const finish = hold_exit_animations();
    await set("first", false);
    await set("first", true);
    finish();
    await settle();
    expect(titles()).toEqual(["first"]);
    expect(dialog_elements()[0]?.dataset.state).toBe("open");
    expect(focused_dialog()).toBe("first");
  });

  it("keeps a popover above its dialog, also when the dialog opens again", async () => {
    const { open, set } = await render_stack();
    for (let opening = 0; opening < 2; opening++) {
      await set("second", true);
      await set("first", true);
      open.popover = true;
      await settle();
      const popover = document.querySelector('[data-testid="popover"]');
      const dialog = dialog_elements().at(-1);
      expect(title_of(dialog)).toBe("first");
      if (!dialog || !popover) throw new Error("the popover did not open");
      expect(
        dialog.compareDocumentPosition(popover) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      await press_escape();
      expect(open.popover).toBe(false);
      expect(open.first).toBe(true);
      await set("first", false);
      await set("second", false);
    }
  });
});
