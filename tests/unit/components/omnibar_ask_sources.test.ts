/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { make_session_message } from "../helpers/assistant_session_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};

beforeEach(() => {
  stub_match_media();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  cleanup();
  // bits-ui releases its scroll lock on a timer that needs the document.
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`no "${selector}"`);
  return found;
}

async function ask(answer: string) {
  const stores = create_app_stores();
  const vault = create_test_vault();
  stores.vault.set_vault(vault);
  stores.assistant_sessions.hydrate_summaries([], String(vault.id));
  const execute = vi.fn((id: string) => {
    if (id === ACTION_IDS.omnibar_close)
      stores.ui.omnibar = { ...stores.ui.omnibar, open: false };
    return Promise.resolve();
  });
  const omnibar_ask = {
    submit: (question: string, on_started: (id: string) => void) => {
      const session = stores.assistant_sessions.create({
        kind: "inline",
        title: question,
        provider_id: "claude",
      });
      stores.assistant_sessions.append_message(
        session.id,
        make_session_message({
          role: "assistant",
          content: answer,
          citations: [{ index: 1, note_path: "notes/a b.md", title: "A" }],
        }),
      );
      on_started(session.id);
      return Promise.resolve({ status: "done" });
    },
    reset: vi.fn(),
  };
  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
      omnibar_ask,
    } as never,
    props: { hide_choose_vault_button: false } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  flushSync(() => {
    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
  });
  const ask_button = [
    ...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
  ].find((button) => button.textContent.trim() === "Ask");
  if (!ask_button) throw new Error("no Ask button");
  ask_button.click();
  flushSync();
  element('[data-testid="omnibar-ask-input"]').dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  await Promise.resolve();
  flushSync();
  execute.mockClear();
  return { stores, execute, omnibar_ask, vault };
}

it.each([
  ["a marker", "[data-citation-index]"],
  ["a row of the source list", '[data-testid="omnibar-ask-citations"] button'],
])("opens the source with the chat action from %s", async (_name, selector) => {
  const h = await ask("Fact [1].");

  element(selector).click();
  flushSync();

  expect(h.execute.mock.calls).toEqual([
    [ACTION_IDS.omnibar_close],
    [ACTION_IDS.rag_open_citation, "notes/a b.md"],
  ]);
  expect(h.omnibar_ask.reset).toHaveBeenCalledOnce();
  expect(h.stores.ui.omnibar.open).toBe(false);
});

it("opens a link to an absolute path of the vault as a note", async () => {
  const h = await ask("placeholder");
  const [session] = h.stores.assistant_sessions.sessions;
  const reply = session?.messages[0];
  if (!session || !reply) throw new Error("no reply");
  flushSync(() => {
    h.stores.assistant_sessions.update_message(session.id, reply.id, {
      content: `[note](<${String(h.vault.path)}/notes/b.md>)`,
    });
  });

  element('[data-testid="omnibar-ask-answer"] a').click();

  expect(h.execute).toHaveBeenCalledWith(
    ACTION_IDS.rag_open_citation,
    "notes/b.md",
  );
});

it("opens a web link and keeps the answer on the screen", async () => {
  const h = await ask("[site](https://e.com)");

  element('[data-testid="omnibar-ask-answer"] a').click();
  flushSync();

  expect(h.execute.mock.calls).toEqual([
    [ACTION_IDS.shell_open_url, "https://e.com"],
  ]);
  expect(h.stores.ui.omnibar.open).toBe(true);
});
