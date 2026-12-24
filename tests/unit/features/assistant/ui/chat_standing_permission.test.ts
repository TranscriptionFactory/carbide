/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/popover",
  async () => import("../../../helpers/ui_stubs/popover"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { find_setting } from "$lib/features/settings/domain/settings_catalog";
import {
  create_chat,
  permission_event,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

let cleanup = () => {};

async function open_with_prompt() {
  const chat = create_chat();
  chat.set_mode("agent");
  chat.add_user_message("job");
  const id = chat.active_id ?? "";
  chat.begin_turn(id);
  const reply_id = chat.start_streaming(id) ?? "";
  const show = (event: ReturnType<typeof permission_event>) => {
    chat.store.update_message(id, reply_id, { tool_events: [event] });
  };
  show(permission_event("perm-1"));
  const panel = render_chat_panel(chat);
  cleanup = panel.cleanup;
  await settle_panel();
  return { ...panel, show };
}

beforeEach(stub_match_media);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

it("Manage opens the list of grants and leaves the prompt open", async () => {
  const panel = await open_with_prompt();
  panel.get("permission-manage").click();
  await settle_panel();

  expect(find_setting("ai_permission_grants")).toBeTruthy();
  expect(panel.execute).toHaveBeenCalledWith(
    ACTION_IDS.settings_open,
    "ai_permission_grants",
  );
  expect(panel.execute).not.toHaveBeenCalledWith(
    ACTION_IDS.assistant_permission_respond,
    expect.anything(),
    expect.anything(),
    expect.anything(),
  );
  expect(panel.get("permission-primary").hasAttribute("disabled")).toBe(false);
});

it("the card says Always allowed, with an Undo, while the grant stands", async () => {
  const panel = await open_with_prompt();
  const answered = permission_event("perm-1");
  panel.show({
    ...answered,
    permission: {
      ...answered.permission,
      resolved: { outcome: "selected:allow_always", auto: false },
    },
  } as never);
  await settle_panel();
  expect(panel.find("tool-call-always-allowed")).toBeNull();

  panel.chat.standing_grants.set("perm-1", {
    id: "g",
    agent_id: "claude",
    vault_path: "/v",
    description: "d",
  });
  await settle_panel();
  panel.get("tool-call-always-allowed").querySelector("button")?.click();
  expect(panel.execute).toHaveBeenCalledWith(
    ACTION_IDS.assistant_undo_always_allow,
    "perm-1",
  );

  panel.chat.standing_grants.delete("perm-1");
  await settle_panel();
  expect(panel.find("tool-call-always-allowed")).toBeNull();
});

it("Follow edits is off in a new app session, and says that the note goes back", async () => {
  const panel = await open_with_prompt();
  expect(panel.chat.follow_edits).toBe(false);
  expect(panel.find("follow-edits-hint")).toBeNull();

  panel.get("follow-edits-switch").click();
  await settle_panel();

  expect(panel.chat.follow_edits).toBe(true);
  expect(panel.get("follow-edits-hint").textContent).toContain(
    "back to its old text",
  );
  panel.chat.set_mode("ask");
  await settle_panel();
  expect(panel.find("follow-edits-switch")).toBeNull();
});
