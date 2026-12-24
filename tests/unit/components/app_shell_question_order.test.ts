/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_vault_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

type Stores = ReturnType<typeof create_app_stores>;
type Case = { name: string; open: (stores: Stores) => void };

// Covers the animation frame of the bits-ui focus scope and its 24 ms scroll
// lock timer.
const SETTLE_MS = 60;

let cleanup = () => {};

beforeEach(stub_match_media);
afterEach(async () => {
  cleanup();
  await settle();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  flushSync();
}

function open_dialogs(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-modal="true"][data-state="open"]',
    ),
  ];
}

function open_layers(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[data-slot="dialog-overlay"][data-state="open"], [aria-modal="true"][data-state="open"]',
    ),
  ].map((el) => el.dataset.slot ?? "");
}

async function open_shell() {
  const stores = create_app_stores();
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
      omnibar_ask: { reset: vi.fn() },
    } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  await settle();
  stores.vault.set_vault(create_test_vault());
  await settle();
  const cancel_ids = () => execute.mock.calls.map(([id]) => id as string);
  return { stores, execute, cancel_ids };
}

async function open_case(stores: Stores, { open }: Case): Promise<HTMLElement> {
  const before = new Set(open_dialogs());
  const opened = () => open_dialogs().filter((dialog) => !before.has(dialog));
  open(stores);
  await vi.waitFor(() => {
    expect(opened()).toHaveLength(1);
  });
  await settle();
  const [dialog] = opened();
  if (!dialog) throw new Error("the dialog did not stay open");
  return dialog;
}

async function press_escape() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
}

const LINKS = {
  vault_id: "vault-a",
  vault_path: "/vault/a",
  links_hash: "hash-1",
  links: [{ path: ".carbide", target: "/srv/carbide" }],
};

const link_question: Case = {
  name: "vault links",
  open: (s) => {
    s.vault.set_link_question(LINKS);
  },
};

const vault_dialog: Case = {
  name: "Select Vault",
  open: (s) => {
    s.ui.change_vault = { ...s.ui.change_vault, open: true };
  },
};

const iwe_question: Case = {
  name: "IWE config",
  open: (s) => {
    s.markdown_lsp.ask_iwe_approval(
      {
        config_path: "/vault/.iwe/config.toml",
        content: "",
        unknown_commands: ["sh"],
      } as never,
      "vault-1",
    );
  },
};

const folder_question: Case = {
  name: "folder choice",
  open: (s) => {
    s.ui.folder_open_choice = { path: as_vault_path("/home/user/Notes") };
  },
};

const missing_source_question: Case = {
  name: "missing linked source",
  open: (s) => {
    s.reference.set_missing_linked_sources([
      {
        source: { id: "s1", name: "Papers", path: "/papers" },
        item_count: 1,
      } as never,
    ]);
  },
};

const QUESTIONS: Case[] = [
  link_question,
  iwe_question,
  folder_question,
  {
    name: "unsaved changes",
    open: (s) => {
      s.ui.change_vault = { ...s.ui.change_vault, confirm_discard_open: true };
    },
  },
  {
    name: "other vault",
    open: (s) => {
      s.ui.cross_vault_open_confirm = {
        ...s.ui.cross_vault_open_confirm,
        open: true,
      };
    },
  },
  {
    name: "tab close",
    open: (s) => {
      s.ui.tab_close_confirm = { ...s.ui.tab_close_confirm, open: true };
    },
  },
  {
    name: "move conflict",
    open: (s) => {
      s.ui.filetree_move_conflict_dialog.open = true;
    },
  },
  {
    name: "discard changes",
    open: (s) => {
      s.ui.discard_changes_dialog.open = true;
    },
  },
  {
    name: "delete file",
    open: (s) => {
      s.ui.file_dialog = { ...s.ui.file_dialog, mode: "delete", path: "a.md" };
    },
  },
  missing_source_question,
  {
    name: "live HTML",
    open: (s) => {
      s.document.open_trust_request({ file_path: "a.html" } as never);
    },
  },
];

const omnibar: Case = {
  name: "omnibar",
  open: (s) => {
    s.ui.omnibar = { ...s.ui.omnibar, open: true };
  },
};

const DIALOGS: Case[] = [
  vault_dialog,
  omnibar,
  {
    name: "vault dashboard",
    open: (s) => (s.ui.vault_dashboard.open = true),
  },
  { name: "PDF export", open: (s) => (s.ui.pdf_export_dialog.open = true) },
  { name: "help", open: (s) => (s.ui.help_dialog.open = true) },
  { name: "hotkey", open: (s) => (s.ui.hotkey_recorder.open = true) },
];

function expect_on_top(dialog: HTMLElement, open_count: number) {
  expect(open_dialogs()).toHaveLength(open_count);
  expect(open_dialogs().at(-1)).toBe(dialog);
  expect(open_layers()).toEqual(
    Array.from({ length: open_count }, () => [
      "dialog-overlay",
      "dialog-content",
    ]).flat(),
  );
  expect(dialog.contains(document.activeElement)).toBe(true);
}

describe("a question over an open dialog", () => {
  const pairs = DIALOGS.flatMap((dialog) =>
    QUESTIONS.map((question) => ({ dialog, question })),
  );

  it.each(pairs)(
    "$question.name is on top of $dialog.name with the focus",
    async ({ dialog, question }) => {
      const { stores } = await open_shell();
      await open_case(stores, dialog);
      expect_on_top(await open_case(stores, question), 2);
    },
  );

  it("is on top each time it opens", async () => {
    const { stores } = await open_shell();
    await open_case(stores, link_question);
    stores.vault.set_link_question(null);
    await settle();
    await open_case(stores, vault_dialog);
    expect_on_top(await open_case(stores, link_question), 2);
    stores.vault.set_link_question(null);
    await settle();
    expect_on_top(await open_case(stores, link_question), 2);
  });

  it.each([
    { first: iwe_question, second: folder_question },
    { first: folder_question, second: iwe_question },
    { first: iwe_question, second: missing_source_question },
    { first: missing_source_question, second: iwe_question },
    { first: link_question, second: vault_dialog },
  ])("$second.name opens on top of $first.name", async ({ first, second }) => {
    const { stores } = await open_shell();
    await open_case(stores, first);
    expect_on_top(await open_case(stores, second), 2);
  });

  it("keeps its element when its text changes while it is open", async () => {
    const { stores } = await open_shell();
    const question = await open_case(stores, link_question);
    stores.vault.set_link_question({ ...LINKS, vault_path: "/vault/b" });
    await settle();
    expect(open_dialogs()).toEqual([question]);
    expect(question.textContent).toContain("/vault/b");
  });

  it("Escape cancels the question one time and not the dialog below", async () => {
    const { stores, cancel_ids } = await open_shell();
    await open_case(stores, vault_dialog);
    await open_case(stores, link_question);
    await press_escape();
    expect(cancel_ids()).toEqual([ACTION_IDS.vault_refuse_links]);
  });
});

describe("the focus after an answer", () => {
  it("goes back to Select Vault while its rows are disabled", async () => {
    const { stores, cancel_ids, execute } = await open_shell();
    const below = await open_case(stores, vault_dialog);
    stores.ui.change_vault = { ...stores.ui.change_vault, is_loading: true };
    (document.activeElement as HTMLElement).blur();
    await settle();
    await open_case(stores, link_question);

    stores.vault.set_link_question(null);
    await settle();
    expect(open_dialogs()).toEqual([below]);
    expect(below.contains(document.activeElement)).toBe(true);

    execute.mockClear();
    await press_escape();
    expect(cancel_ids()).toEqual([ACTION_IDS.vault_close_change]);
  });

  it("goes back to the field that had it", async () => {
    const { stores } = await open_shell();
    const below = await open_case(stores, omnibar);
    const field = below.querySelector("input");
    field?.focus();
    await open_case(stores, link_question);
    stores.vault.set_link_question(null);
    await settle();
    expect(field).not.toBeNull();
    expect(document.activeElement).toBe(field);
  });
});
