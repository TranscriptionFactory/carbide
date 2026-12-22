import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { register_ui_actions } from "$lib/app/orchestration/ui_actions";
import { ShellService } from "$lib/features/shell";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function create_harness() {
  const registry = new ActionRegistry();
  const port = {
    open_url: vi.fn().mockResolvedValue(undefined),
    open_path: vi.fn().mockResolvedValue(undefined),
    reveal_in_file_manager: vi.fn().mockResolvedValue(undefined),
  };
  register_ui_actions({
    registry,
    stores: create_app_stores(),
    services: { shell: new ShellService(port) } as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  return { registry, port };
}

const CASES = [
  [
    ACTION_IDS.shell_open_url,
    "open_url",
    "https://a.test",
    "Couldn't open the link",
  ],
  [
    ACTION_IDS.shell_open_path,
    "open_path",
    "/v/a.zip",
    "Couldn't open the file",
  ],
  [
    ACTION_IDS.shell_reveal_in_file_manager,
    "reveal_in_file_manager",
    "/v/a.zip",
    "Couldn't show the item in the file manager",
  ],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("shell actions", () => {
  it.each(CASES)(
    "%s shows an error toast on failure",
    async (id, method, target, title) => {
      const { registry, port } = create_harness();
      port[method].mockRejectedValue(new Error("not allowed"));
      await registry.execute(id, target);

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(title, expect.anything());
    },
  );

  it.each(CASES)("%s is quiet on success", async (id, method, target) => {
    const { registry, port } = create_harness();
    await registry.execute(id, target);

    expect(port[method]).toHaveBeenCalledWith(target);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
