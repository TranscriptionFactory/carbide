/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { MarkdownLspStore } from "$lib/features/markdown_lsp/state/markdown_lsp_store.svelte";
import IweConfigDialog from "$lib/features/markdown_lsp/ui/iwe_config_dialog.svelte";

const context = vi.hoisted(() => ({
  execute: vi.fn().mockResolvedValue(undefined),
  stores: {} as { markdown_lsp: unknown },
}));

vi.mock("$lib/app/context/app_context.svelte", () => ({
  use_app_context: () => ({
    action_registry: { execute: context.execute },
    stores: context.stores,
  }),
}));

let app: ReturnType<typeof mount> | null = null;

async function render() {
  const store = new MarkdownLspStore();
  context.stores.markdown_lsp = store;
  const target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(IweConfigDialog, { target });
  flushSync();
  store.ask_iwe_approval(
    {
      config_path: "/vault/.iwe/config.toml",
      content: 'version = 3\n[commands.x]\nrun = "sh"',
      content_hash: "h",
      unknown_commands: ['[commands.x]\nrun = "sh"'],
    },
    "vault-1",
  );
  flushSync();
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(button("Cancel"));
  });
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

afterEach(async () => {
  if (app) await unmount(app);
  app = null;
  context.execute.mockClear();
  document.body.innerHTML = "";
});

describe("IweConfigDialog", () => {
  it("shows the unknown commands above the full config and focuses Cancel", async () => {
    await render();

    const blocks = [...document.querySelectorAll("pre")].map(
      (block) => block.textContent,
    );
    expect(blocks).toEqual([
      '[commands.x]\nrun = "sh"',
      'version = 3\n[commands.x]\nrun = "sh"',
    ]);
    expect(document.body.textContent).toContain("/vault/.iwe/config.toml");
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it.each([
    ["Start IWE", ACTION_IDS.iwe_approve_config],
    ["Cancel", ACTION_IDS.iwe_decline_config],
  ])("runs one action for %s", async (label, action) => {
    await render();

    button(label).click();

    expect(context.execute).toHaveBeenCalledExactlyOnceWith(action);
  });
});
