/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { AssistantProposalStore } from "$lib/features/assistant";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

beforeEach(stub_match_media);

afterEach(() => {
  document.body.innerHTML = "";
});

it("saves a scope change in the vault of the chat while the next vault opens", async () => {
  const chat = create_chat();
  chat.add_user_message("q");
  const panel = render_chat_panel(chat, {}, new AssistantProposalStore(), {
    vault_id: "vault-b",
    folder_paths: ["papers"],
  });
  panel.type("@papers/ what is new");

  panel
    .composer()
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  await settle_panel();

  expect(chat.scope).toEqual({ folders: ["papers"] });
  expect(panel.save_session).toHaveBeenCalledOnce();
  expect(panel.save_session.mock.calls[0]?.[0]).toBe("vault-a");
  panel.cleanup();
});
