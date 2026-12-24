/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { AppContext } from "$lib/app/di/create_app_context";
import {
  clear_mock_app_context,
  set_mock_app_context,
} from "../../helpers/mock_app_context";
import type { Grant } from "$lib/generated/bindings";
import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
import AiPermissionGrantsSlot from "$lib/features/settings/ui/slots/ai_permission_grants_slot.svelte";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";

const SETTING = {
  label: "Agent Permission Grants",
  description: "Tools you allowed",
} as SettingEntry;

const COMMAND = `cat <<'EOF' > a.md\n${"x".repeat(400)}\nEOF`;

const GRANTS: Grant[] = [
  {
    id: "g1",
    agent_id: "claude",
    vault_path: "/home/u/Notes",
    description: 'edit_note in "Daily" and its subfolders (vault "Notes")',
  },
  {
    id: "g2",
    agent_id: "claude",
    vault_path: "/home/u/Notes",
    description: `this exact command (vault "Notes"): ${COMMAND}`,
  },
];

let teardown: (() => void) | null = null;

async function render_loaded(grants: Grant[]) {
  const permissions = {
    respond: vi.fn(),
    set_auto_approve: vi.fn(),
    grants: vi.fn().mockResolvedValue(grants),
    revoke: vi.fn().mockResolvedValue(undefined),
  };
  const execute = vi.fn((..._args: unknown[]) => Promise.resolve());
  set_mock_app_context({
    action_registry: { execute },
  } as unknown as Partial<AppContext>);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(AiPermissionGrantsSlot, {
    target,
    props: { setting: SETTING, permissions },
  });
  teardown = () => {
    void unmount(app);
    target.remove();
    clear_mock_app_context();
  };
  flushSync();
  await vi.waitFor(() => {
    flushSync();
    expect(target.querySelectorAll("button").length).toBe(grants.length + 1);
  });
  return { target, permissions, execute };
}

afterEach(() => {
  teardown?.();
  teardown = null;
});

describe("ai_permission_grants_slot.svelte", () => {
  it("shows the grants with no click", async () => {
    const { permissions } = await render_loaded(GRANTS);

    expect(permissions.grants).toHaveBeenCalledOnce();
  });

  it("prints the scope sentence of each grant in full", async () => {
    const { target } = await render_loaded(GRANTS);

    for (const grant of GRANTS) {
      expect(target.textContent).toContain(
        `claude · Always allow ${grant.description}`,
      );
    }
  });

  it("names the vault path, so two vaults of one name stay apart", async () => {
    const { target } = await render_loaded(GRANTS);

    expect(target.querySelectorAll('[title="/home/u/Notes"]')).toHaveLength(2);
  });

  it("revokes the grant of the row with the action of the chat, then reads the list", async () => {
    const { target, permissions, execute } = await render_loaded(GRANTS);

    target.querySelectorAll("button")[2]?.click();

    expect(execute).toHaveBeenCalledExactlyOnceWith(
      ACTION_IDS.assistant_undo_always_allow,
      GRANTS[1],
    );
    await vi.waitFor(() => {
      expect(permissions.grants).toHaveBeenCalledTimes(2);
    });
  });
});
