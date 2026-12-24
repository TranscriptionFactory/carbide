/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatInput from "$lib/features/assistant/ui/chat_input.svelte";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import { stub_match_media } from "../../../helpers/chat_panel_fixture";

const NOTES = [
  { path: "work/Meeting notes.md", title: "Meeting notes" },
  { path: "work/Meeting budget.md", title: "Meeting budget" },
  { path: "plan.md", title: "Plan" },
];

// The index matches the start of each word in a title or a path.
function search_words(partial: string) {
  const words = partial.toLowerCase().split(/\s+/).filter(Boolean);
  return Promise.resolve(
    NOTES.filter((note) => {
      const tokens = `${note.title} ${note.path}`
        .toLowerCase()
        .split(/[^a-z0-9]+/);
      return words.every((word) =>
        tokens.some((token) => token.startsWith(word)),
      );
    }),
  );
}

let cleanups: Array<() => void> = [];

function render(overrides: Record<string, unknown> = {}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const initial = {
    providers: [
      {
        id: "api",
        name: "Local",
        transport: { kind: "api", base_url: "http://localhost/v1" },
        model: "large",
      },
      {
        id: "api-2",
        name: "Local small",
        transport: { kind: "api", base_url: "http://localhost/v1" },
        model: "small",
      },
    ],
    provider_id: "api",
    scope: {},
    folder_paths: ["work/meetings"],
    tags: [{ tag: "meeting", count: 3 }],
    saved_views: [{ name: "Meetings base", path: "views/m.base" }],
    active_note_path: null,
    is_loading: false,
    is_streaming: false,
    readiness_state: "ready",
    mode: "ask",
    suggest_notes: vi.fn(search_words),
    on_submit: vi.fn(),
    on_stop: vi.fn(),
    on_provider_change: vi.fn(),
    on_scope_change: vi.fn(),
    on_model_change: vi.fn(),
    on_omit_open_note_change: vi.fn(),
    chat_model: null,
    omit_open_note: false,
    agent_note_path: null,
    ...overrides,
  };
  const reactive = create_replaceable_props(initial as Record<string, unknown>);
  const app = mount(ChatInput, { target, props: reactive.props as never });
  flushSync();
  cleanups.push(() => {
    void unmount(app);
    target.remove();
    flushSync();
  });
  return {
    props: initial,
    replace: (patch: Record<string, unknown>) => {
      reactive.replace(patch);
    },
  };
}

function textarea(): HTMLTextAreaElement {
  const element = document.body.querySelector("textarea");
  if (!element) throw new Error("no composer");
  return element;
}

function put_text(text: string) {
  const element = textarea();
  element.value = text;
  element.setSelectionRange(text.length, text.length);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

async function type(text: string) {
  put_text(text);
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

function press_enter() {
  textarea().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

function items(): string[] {
  return [...document.querySelectorAll(".DslSuggest__label")].map(
    (label) => label.textContent ?? "",
  );
}

async function accept(label: string) {
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>("button.DslSuggest__item"),
  ].find((button) => button.textContent?.includes(label));
  if (!row) throw new Error(`no suggestion: ${label}`);
  row.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

function by_testid(testid: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testid}"]`);
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("mentions of notes with spaces", () => {
  it("keeps the list open for a title of two words", async () => {
    render();
    await type("see @meeting no");
    expect(items()).toEqual(["Meeting notes"]);

    await accept("Meeting notes");
    expect(textarea().value).toBe("see @[work/Meeting notes.md] ");
  });

  it("opens on [[ and inserts the same mention", async () => {
    render();
    await type("see [[meeting no");
    await accept("Meeting notes");

    expect(textarea().value).toBe("see @[work/Meeting notes.md] ");
  });

  it("offers only notes after [[", async () => {
    render();
    await type("[[meeting");

    expect(items()).toEqual(["Meeting notes", "Meeting budget"]);
  });

  it.each(["@plan.md p", "@[work/Meeting notes.md] meeting", "[[Plan]] plan"])(
    "lets Enter send the text after a complete mention: %s",
    async (text) => {
      const { props } = render();
      await type(text);

      expect(items()).toEqual([]);
      press_enter();
      expect(props.on_submit).toHaveBeenCalledWith(text);
    },
  );

  it("sends, and accepts no old row, when Enter comes before the search ends", async () => {
    const { props } = render();
    await type("@plan");
    expect(items()).toContain("Plan");

    put_text("@plan what is next");
    press_enter();

    expect(props.on_submit).toHaveBeenCalledWith("@plan what is next");
  });

  it("closes at a new line", async () => {
    render();
    await type("@meeting\nno");
    expect(items()).toEqual([]);
  });
});

describe("tags and Bases in the mention list", () => {
  it.each([
    ["#meeting", { tags: ["meeting"] }],
    ["Meetings base", { bases: ["views/m.base"] }],
  ])("adds %s to the scope", async (label, scope) => {
    const { props } = render();
    await type("about @meet");
    await accept(label);

    expect(props.on_scope_change).toHaveBeenCalledWith(scope);
    expect(textarea().value).toBe("about ");
  });

  it("finds a tag that is typed with its #", async () => {
    render();
    await type("@#meet");
    expect(items()).toEqual(["#meeting"]);
  });

  it("offers no scope in Agent mode", async () => {
    render({ mode: "agent" });
    await type("@meet");
    expect(items()).toEqual(["Meeting notes", "Meeting budget"]);
  });
});

describe("the open note in Agent mode", () => {
  it("shows a chip that the user can remove and add again", () => {
    const { props, replace } = render({
      mode: "agent",
      agent_note_path: "work/Plan B.md",
    });
    const chip = by_testid("agent-open-note");
    expect(chip?.textContent).toContain("Open note: Plan B");

    chip?.querySelector("button")?.click();
    expect(props.on_omit_open_note_change).toHaveBeenLastCalledWith(true);

    replace({ omit_open_note: true });
    flushSync();
    expect(by_testid("agent-open-note")).toBeNull();
    by_testid("agent-add-open-note")?.click();
    expect(props.on_omit_open_note_change).toHaveBeenLastCalledWith(false);
  });

  it("shows no chip without an open note, and none in Ask", () => {
    const { replace } = render({ mode: "agent", agent_note_path: null });
    expect(by_testid("agent-open-note")).toBeNull();
    expect(by_testid("agent-add-open-note")).toBeNull();

    replace({ mode: "ask", agent_note_path: "a.md" });
    flushSync();
    expect(by_testid("agent-open-note")).toBeNull();
  });
});

describe("the model picker", () => {
  async function open_picker() {
    by_testid("chat-model-trigger")?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }

  function option(label: string): HTMLElement {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="chat-model-option"]',
      ),
    ].find((element) => element.textContent?.trim() === label);
    if (!found) throw new Error(`no model: ${label}`);
    return found;
  }

  it("shows the model in use and offers the names that the user set", async () => {
    const { props, replace } = render();
    expect(by_testid("chat-model-trigger")?.textContent?.trim()).toBe("large");

    await open_picker();
    option("small").click();
    expect(props.on_model_change).toHaveBeenLastCalledWith("small");

    replace({ chat_model: "small" });
    flushSync();
    expect(by_testid("chat-model-trigger")?.textContent?.trim()).toBe("small");
    await open_picker();
    option("large (default)").click();
    expect(props.on_model_change).toHaveBeenLastCalledWith(null);
  });

  it("takes a name that the user types", async () => {
    const { props } = render();
    await open_picker();
    const input = by_testid("chat-model-input") as HTMLInputElement;
    input.value = "  my-model ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    flushSync();

    expect(props.on_model_change).toHaveBeenCalledWith("my-model");
  });

  it("offers no model when the agent picks its own", () => {
    render({ mode: "agent", agent_picks_model: true });

    expect(by_testid("chat-model-trigger")).toBeNull();
    expect(document.body.textContent).toContain("Model set by the agent");
  });

  it("offers no model for a CLI that takes none", () => {
    render({
      providers: [
        {
          id: "mine",
          name: "Mine",
          transport: { kind: "cli", command: "my-tool", args: [] },
        },
      ],
      provider_id: "mine",
    });

    expect(by_testid("chat-model-trigger")).toBeNull();
  });
});
