/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import type {
  EditorEventHandlers,
  EditorPort,
} from "$lib/features/editor/ports";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { SearchService } from "$lib/features/search";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { CommandContext } from "$lib/features/search/types/command_context";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";
import { start_typed_session } from "../helpers/typed_editor_session";

const NO_GIT = { has_open_note: true, has_git_repo: false } as CommandContext;

let close: (() => void) | null = null;

afterEach(() => {
  close?.();
  close = null;
});

async function mounted_editor_events(
  context: () => CommandContext,
): Promise<EditorEventHandlers> {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const search_service = new SearchService(
    {} as never,
    vault_store,
    new OpStore(),
    () => 1,
    ({ id }) => id !== "ai_assistant",
    undefined,
    undefined,
    context,
  );
  let events: EditorEventHandlers | null = null;
  const port: EditorPort = {
    start_session: (config) => {
      events = config.events;
      return create_prosemirror_editor_port().start_session(config);
    },
  };
  const service = new EditorService(
    port,
    vault_store,
    new EditorStore(),
    new OpStore(),
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
    },
    search_service,
  );
  await service.mount({
    root: document.createElement("div"),
    note: create_open_note_state(create_test_note("n", "n")),
  });
  service.unmount();
  if (!events) throw new Error("the editor service started no session");
  return events;
}

async function command_labels(
  context: () => CommandContext,
  query: string,
): Promise<string[]> {
  const { get_available_command_ids } = await mounted_editor_events(context);
  const session = await start_typed_session("end\n", {
    ...(get_available_command_ids && { get_available_command_ids }),
  });
  close = session.destroy;
  session.cursor_after("end");
  session.type(` @>${query}`);
  return [...document.querySelectorAll(".AtPalette__label")].map(
    (label) => label.textContent ?? "",
  );
}

describe("the commands of the @ palette", () => {
  it("leaves out a command that is not available", async () => {
    const labels = await command_labels(() => NO_GIT, "git");
    expect(labels).toContain("Initialize Git Repository");
    expect(labels).not.toContain("Git Fetch");
  });

  it("shows the command when its condition is true", async () => {
    const context = { ...NO_GIT, has_git_repo: true, has_git_remote: true };
    const labels = await command_labels(() => context, "git");
    expect(labels).toContain("Git Fetch");
    expect(labels).not.toContain("Initialize Git Repository");
  });

  it("leaves out a command that a setting turns off", async () => {
    expect(await command_labels(() => NO_GIT, "assistant")).not.toContain(
      "Assistant",
    );
  });
});
