/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  is_plain_enter,
  is_submit_key,
  submit_keydown,
} from "$lib/shared/utils/keyboard";

function make_event(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: "Enter",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    ...overrides,
  } as KeyboardEvent;
}

describe("is_plain_enter", () => {
  it("accepts unmodified Enter", () => {
    expect(is_plain_enter(make_event())).toBe(true);
  });

  it("rejects Shift+Enter", () => {
    expect(is_plain_enter(make_event({ shiftKey: true }))).toBe(false);
  });

  it("rejects Alt+Enter", () => {
    expect(is_plain_enter(make_event({ altKey: true }))).toBe(false);
  });

  it("rejects Ctrl+Enter", () => {
    expect(is_plain_enter(make_event({ ctrlKey: true }))).toBe(false);
  });

  it("rejects Cmd+Enter", () => {
    expect(is_plain_enter(make_event({ metaKey: true }))).toBe(false);
  });

  it("rejects Enter during IME composition", () => {
    expect(is_plain_enter(make_event({ isComposing: true }))).toBe(false);
  });

  it("rejects other keys", () => {
    expect(is_plain_enter(make_event({ key: "a" }))).toBe(false);
  });
});

describe("is_submit_key", () => {
  function event_on(
    target: EventTarget,
    overrides: Partial<KeyboardEvent> = {},
  ): KeyboardEvent {
    return make_event({
      target,
      defaultPrevented: false,
      ...overrides,
    } as Partial<KeyboardEvent>);
  }

  it("accepts Enter in a single-line input", () => {
    expect(is_submit_key(event_on(document.createElement("input")))).toBe(true);
  });

  it("rejects Enter in a textarea, a button and a checkbox", () => {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    for (const target of [
      document.createElement("textarea"),
      document.createElement("button"),
      checkbox,
    ]) {
      expect(is_submit_key(event_on(target))).toBe(false);
    }
  });

  it("accepts Mod+Enter from any element", () => {
    for (const target of [
      document.createElement("textarea"),
      document.createElement("button"),
    ]) {
      expect(is_submit_key(event_on(target, { metaKey: true }))).toBe(true);
      expect(is_submit_key(event_on(target, { ctrlKey: true }))).toBe(true);
    }
  });

  it("rejects a key a child already handled", () => {
    const input = document.createElement("input");
    expect(is_submit_key(event_on(input, { defaultPrevented: true }))).toBe(
      false,
    );
  });

  it("rejects Enter during IME composition, with or without a modifier", () => {
    const input = document.createElement("input");
    expect(is_submit_key(event_on(input, { isComposing: true }))).toBe(false);
    expect(
      is_submit_key(event_on(input, { isComposing: true, metaKey: true })),
    ).toBe(false);
  });
});

describe("submit_keydown", () => {
  it("swallows the key but does not submit when submitting is not allowed", () => {
    const submit = vi.fn();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    const input = document.createElement("input");
    input.addEventListener(
      "keydown",
      submit_keydown(submit, () => false),
    );
    input.dispatchEvent(event);
    expect(submit).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });
});
