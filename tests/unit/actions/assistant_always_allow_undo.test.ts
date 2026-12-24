import { expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { Grant } from "$lib/generated/bindings";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const SCOPE = 'edit_note in "Daily" and its subfolders (vault "Notes")';

function grant(id: string, changes: Partial<Grant> = {}): Grant {
  return {
    id,
    agent_id: "claude",
    vault_path: "/v",
    description: SCOPE,
    ...changes,
  };
}

// The engine stores the grant before it answers `respond`, newest last.
async function answered(kind: "allow_always" | "allow_once") {
  const grants = [
    grant("older", { agent_id: "codex" }),
    grant("different", { description: "web searches" }),
  ];
  const permissions = {
    respond: vi.fn(() => {
      if (kind === "allow_always") grants.push(grant("made"));
      return Promise.resolve();
    }),
    grants: vi.fn(() => Promise.resolve([...grants])),
    revoke: vi.fn((id: string) => {
      grants.splice(
        grants.findIndex((stored) => stored.id === id),
        1,
      );
      return Promise.resolve();
    }),
  };
  const h = create_assistant_run_harness({ permissions });
  const { ended } = await h.start_turn("job", "agent");
  await h.channel(0).emit({
    type: "permission_request",
    request_id: "perm-1",
    tool_call_id: "call-1",
    name: "edit_note",
    kind: "edit",
    input_summary: "",
    paths: ["Daily/a.md"],
    mutating: true,
    options: [
      { option_id: "once", label: "Allow", kind: "allow_once" },
      {
        option_id: "always",
        label: `Always allow ${SCOPE}`,
        kind: "allow_always",
      },
    ],
  });
  await h.registry.execute(ACTION_IDS.assistant_permission_respond, "perm-1", {
    option_id: "always",
    kind,
  });
  return {
    h,
    grants,
    permissions,
    undo: () =>
      h.registry.execute(ACTION_IDS.assistant_undo_always_allow, "perm-1"),
    async end() {
      h.kernel.stop_all();
      await ended;
    },
  };
}

it("knows the grant that the answer made, and Undo removes only that", async () => {
  const t = await answered("allow_always");
  expect(t.h.chat.standing_grants.get("perm-1")?.id).toBe("made");

  await t.undo();

  expect(t.permissions.revoke).toHaveBeenCalledExactlyOnceWith("made");
  expect(t.h.chat.standing_grants.has("perm-1")).toBe(false);
  await t.end();
});

it("removes the grant that replaced it under a new id", async () => {
  const t = await answered("allow_always");
  t.grants.splice(2, 1, grant("again"));
  await t.undo();
  expect(t.permissions.revoke).toHaveBeenCalledExactlyOnceWith("again");
  await t.end();
});

it("forgets each card of the grant, and no card of a different one", async () => {
  const t = await answered("allow_always");
  const { standing_grants } = t.h.chat;
  standing_grants.set("perm-2", grant("made-before"));
  standing_grants.set("perm-3", grant("x", { vault_path: "/other" }));
  standing_grants.set("perm-4", grant("y", { agent_id: "codex" }));
  standing_grants.set("perm-5", grant("z", { description: "web searches" }));

  await t.undo();

  expect([...standing_grants.keys()]).toEqual(["perm-3", "perm-4", "perm-5"]);
  await t.end();
});

it("removes a grant that Settings names, with the cards of it", async () => {
  const t = await answered("allow_always");

  await t.h.registry.execute(
    ACTION_IDS.assistant_undo_always_allow,
    grant("made"),
  );

  expect(t.permissions.revoke).toHaveBeenCalledExactlyOnceWith("made");
  expect(t.h.chat.standing_grants.size).toBe(0);
  await t.end();
});

it("offers no Undo after a single Allow", async () => {
  const t = await answered("allow_once");
  expect(t.h.chat.standing_grants.size).toBe(0);
  await t.end();
});

it("keeps the Undo when the permission was not removed", async () => {
  const t = await answered("allow_always");
  t.permissions.revoke.mockRejectedValueOnce(new Error("disk"));
  await t.undo();
  expect(t.h.chat.standing_grants.has("perm-1")).toBe(true);
  await t.end();
});
