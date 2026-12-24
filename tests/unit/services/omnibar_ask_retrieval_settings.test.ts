/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import {
  create_app_context,
  type AppContext,
} from "$lib/app/di/create_app_context";
import { create_test_ports } from "../../adapters/test_ports";
import { create_test_vault } from "../helpers/test_fixtures";
import { make_provider } from "../helpers/assistant_fixtures";

vi.mock("$lib/shared/utils/detect_platform", () => ({
  is_tauri: true,
  detect_platform: () => ({ is_tauri: true }),
}));

let app: AppContext | null = null;

afterEach(() => {
  app?.destroy();
  app = null;
  vi.unstubAllGlobals();
});

function open_app() {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  mockWindows("main");
  const requests: string[] = [];
  mockIPC(
    (_command, payload) => {
      requests.push(JSON.stringify(payload));
      return null;
    },
    { shouldMockEvents: true },
  );
  const ports = create_test_ports();
  const hybrid_search = vi.fn().mockResolvedValue({
    hits: ["a.md", "b.md"].map((path) => ({
      note: { id: path, path, name: path, title: path },
      score: 0.03,
      source: "fts",
    })),
    keyword_only: null,
  });
  ports.search.hybrid_search = hybrid_search;
  ports.search.search_blocks = vi.fn().mockResolvedValue([]);
  ports.notes.read_note = vi.fn((_vault: unknown, id: unknown) =>
    Promise.resolve({ markdown: `${String(id)} ${"x".repeat(40_000)}` }),
  ) as never;

  app = create_app_context({
    ports,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  app.stores.vault.set_vault(create_test_vault());
  const provider = make_provider();
  app.stores.ui.set_editor_settings({
    ...app.stores.ui.editor_settings,
    ai_enabled: true,
    ai_providers: [provider],
    ai_default_provider_id: provider.id,
    ai_rag_retrieve_limit: 7,
    ai_rag_context_token_budget: 4000,
  });
  return { app, hybrid_search, requests };
}

it("asks from the omnibar with the retrieval settings of the chat", async () => {
  const { app: context, hybrid_search, requests } = open_app();

  void context.omnibar_ask.submit("What are the costs?");

  await vi.waitFor(() => {
    expect(hybrid_search).toHaveBeenCalled();
  });
  expect(hybrid_search.mock.calls[0]?.[2]).toBe(7);

  const prompt = await vi.waitFor(() => {
    const sent = requests.find((request) => request.includes("<source"));
    if (!sent) throw new Error("no prompt was sent");
    return sent;
  });
  expect(prompt).toContain('title=\\"a.md\\"');
  expect(prompt).toContain('title=\\"b.md\\"');
});
