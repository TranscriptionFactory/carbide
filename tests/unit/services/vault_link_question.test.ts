import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { EditorStore } from "$lib/features/editor";
import { NotesStore } from "$lib/features/note";
import { SearchStore } from "$lib/features/search";
import { VaultService, VaultStore } from "$lib/features/vault";
import { OpStore } from "$lib/app";
import { InvokeError } from "$lib/shared/utils/error_message";
import {
  as_vault_id,
  as_vault_path,
  type VaultPath,
} from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

// The Rust test `the_error_of_a_refused_open_has_the_form_that_the_app_reads`
// makes the same text.
const REFUSAL = readFileSync("tests/fixtures/vault_link_question.txt", "utf8");

const LINKED = create_test_vault({
  id: as_vault_id("vault-a"),
  path: as_vault_path("/vault/a"),
});
const PRESENT = create_test_vault({
  id: as_vault_id("vault-b"),
  path: as_vault_path("/vault/b"),
});

function create_harness() {
  let is_approved = false;
  const open_linked = () =>
    is_approved
      ? Promise.resolve(LINKED)
      : Promise.reject(new InvokeError("open_vault", REFUSAL));
  const vault_port = {
    open_vault: vi.fn((path: VaultPath) =>
      path === PRESENT.path ? Promise.resolve(PRESENT) : open_linked(),
    ),
    open_vault_by_id: vi.fn(open_linked),
    open_folder: vi.fn(open_linked),
    promote_to_vault: vi.fn(open_linked),
    approve_vault_links: vi.fn(() => {
      is_approved = true;
      return Promise.resolve();
    }),
    list_vaults: vi.fn().mockResolvedValue([LINKED, PRESENT]),
    remember_last_vault: vi.fn().mockResolvedValue(undefined),
    refresh_note_count: vi.fn().mockResolvedValue(null),
  };
  const notes_port = {
    list_folders: vi.fn().mockResolvedValue([]),
    list_folder_contents: vi.fn().mockResolvedValue({
      notes: [],
      subfolders: [],
      total_count: 0,
      has_more: false,
    }),
  };
  const index_port = {
    cancel_index: vi.fn().mockResolvedValue(undefined),
    sync_index: vi.fn().mockResolvedValue(undefined),
    embed_sync: vi.fn().mockResolvedValue(undefined),
    subscribe_index_progress: vi.fn().mockReturnValue(() => {}),
    subscribe_vault_scan_stats: vi.fn().mockReturnValue(() => {}),
    subscribe_embedding_progress: vi.fn().mockReturnValue(() => {}),
  };
  const settings_port = {
    get_setting: vi.fn().mockResolvedValue(null),
    set_setting: vi.fn().mockResolvedValue(undefined),
  };
  const vault_settings_port = {
    get_vault_setting: vi.fn().mockResolvedValue(null),
    set_vault_setting: vi.fn().mockResolvedValue(undefined),
  };
  const vault_store = new VaultStore();
  const op_store = new OpStore();
  const service = new VaultService(
    vault_port as never,
    notes_port as never,
    index_port as never,
    settings_port as never,
    vault_settings_port as never,
    vault_store,
    new NotesStore(),
    new EditorStore(),
    op_store,
    new SearchStore(),
    () => 1,
  );
  const question = () =>
    vi.waitFor(() => {
      expect(vault_store.link_question).not.toBeNull();
      return vault_store.link_question;
    });
  const startup = (as_folder = false) =>
    service.initialize({
      reset_app_state: false,
      bootstrap_default_vault_path: LINKED.path,
      bootstrap_as_folder: as_folder,
    });
  return {
    service,
    vault_store,
    vault_port,
    vault_settings_port,
    index_port,
    op_store,
    question,
    startup,
    ask_again: () => {
      is_approved = false;
    },
  };
}

type Harness = ReturnType<typeof create_harness>;

const ENTRY_POINTS: [string, (harness: Harness) => Promise<unknown>][] = [
  ["path", ({ service }) => service.change_vault_by_path(LINKED.path)],
  ["recent vault", ({ service }) => service.change_vault_by_id(LINKED.id)],
  ["folder", ({ service }) => service.change_folder_by_path(LINKED.path)],
  [
    "pinned slot",
    ({ service, vault_store }) => {
      vault_store.set_recent_vaults([LINKED]);
      vault_store.set_pinned_vault_ids([LINKED.id]);
      return service.select_pinned_vault_by_slot(0);
    },
  ],
  [
    "promotion",
    ({ service, vault_store }) => {
      vault_store.set_vault({ ...LINKED, mode: "browse" });
      return service.promote_current_to_vault();
    },
  ],
  ["startup", ({ startup }) => startup()],
  ["startup as a folder", ({ startup }) => startup(true)],
];

describe("a vault whose .carbide folder leads out of it", () => {
  it.each(ENTRY_POINTS)(
    "asks before the open, and opens after the approval: %s",
    async (_name, open) => {
      const harness = create_harness();
      const opened = open(harness);

      expect(await harness.question()).toEqual({
        vault_id: "vault-a",
        vault_path: "/vault/a",
        links_hash: "hash-1",
        links: [
          { path: ".carbide", target: "/home/user/dotfiles/carbide" },
          { path: ".carbide/bases", target: "/srv/bases" },
        ],
      });
      expect(harness.vault_port.approve_vault_links).not.toHaveBeenCalled();
      expect(harness.vault_port.remember_last_vault).not.toHaveBeenCalled();

      harness.service.answer_link_question(true);
      await opened;

      expect(harness.vault_port.approve_vault_links.mock.calls).toEqual([
        ["vault-a", "hash-1"],
      ]);
      expect(harness.vault_store.vault?.id).toBe(LINKED.id);
      expect(harness.vault_store.vault?.mode).toBe("vault");
      expect(harness.vault_store.link_question).toBeNull();
    },
  );

  it.each(ENTRY_POINTS)(
    "opens and writes nothing after Cancel: %s",
    async (_name, open) => {
      const harness = create_harness();
      const opened = open(harness);
      await harness.question();
      const before = harness.vault_store.vault;

      harness.service.answer_link_question(false);
      await opened;

      expect(harness.vault_store.vault).toEqual(before);
      expect(harness.vault_store.link_question).toBeNull();
      expect(harness.vault_port.approve_vault_links).not.toHaveBeenCalled();
      expect(harness.vault_port.remember_last_vault).not.toHaveBeenCalled();
      expect(
        harness.vault_settings_port.set_vault_setting,
      ).not.toHaveBeenCalled();
    },
  );

  it("shows the launcher with the recent vaults after Cancel at startup", async () => {
    const { startup, question, service, vault_store, op_store } =
      create_harness();
    const started = startup();
    await question();
    service.answer_link_question(false);

    expect(await started).toMatchObject({ status: "ready", has_vault: false });
    expect(vault_store.recent_vaults).toHaveLength(2);
    expect(op_store.get("app.startup").status).toBe("success");
  });

  it("keeps the vault before it, with its index events, after Cancel", async () => {
    const { service, question, vault_store, index_port, op_store } =
      create_harness();
    await service.change_vault_by_path(PRESENT.path);
    index_port.sync_index.mockClear();
    index_port.subscribe_index_progress.mockClear();

    const opened = service.change_vault_by_path(LINKED.path);
    await question();
    service.answer_link_question(false);

    expect(await opened).toEqual({ status: "cancelled" });
    expect(vault_store.vault?.id).toBe(PRESENT.id);
    expect(op_store.get("vault.change").status).toBe("idle");
    expect(index_port.subscribe_index_progress).toHaveBeenCalledTimes(1);
    expect(index_port.sync_index.mock.calls).toEqual([[PRESENT.id]]);
  });

  it("drops the question when the user opens a different vault", async () => {
    const { service, question, vault_store, vault_port } = create_harness();
    const first = service.change_vault_by_path(LINKED.path);
    await question();

    const second = await service.change_vault_by_path(PRESENT.path);

    expect(second.status).toBe("opened");
    expect(await first).toEqual({ status: "stale" });
    expect(vault_store.link_question).toBeNull();
    expect(vault_store.vault?.id).toBe(PRESENT.id);
    expect(vault_port.approve_vault_links).not.toHaveBeenCalled();
  });

  it("asks again when a target changes between the question and the answer", async () => {
    const { service, question, vault_port, vault_store, ask_again } =
      create_harness();
    vault_port.approve_vault_links.mockImplementationOnce(() => {
      ask_again();
      return Promise.resolve();
    });
    const opened = service.change_vault_by_path(LINKED.path);
    await question();
    service.answer_link_question(true);
    await question();
    expect(vault_store.vault).toBeNull();

    service.answer_link_question(true);
    expect((await opened).status).toBe("opened");
  });

  it("fails with the cause when the approval cannot be saved", async () => {
    const { service, question, vault_port, vault_store } = create_harness();
    vault_port.approve_vault_links.mockRejectedValueOnce(
      new Error("disk full"),
    );
    const opened = service.change_vault_by_path(LINKED.path);
    await question();
    service.answer_link_question(true);

    expect(await opened).toEqual({ status: "failed", error: "disk full" });
    expect(vault_store.vault).toBeNull();
  });
});
