import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import {
  create_note_open_harness,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
    dismiss: vi.fn(),
  },
}));

describe("note_open in browse window context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a tab when opening the first note", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");

    expect(services.note.open_note).toHaveBeenCalledWith(
      "cheatsheets/bash.md",
      false,
      { cleanup_if_missing: false },
    );
    expect(stores.tab.tabs).toHaveLength(1);
    const tab0 = stores.tab.tabs[0];
    expect(tab0?.kind === "note" && tab0.note_path).toBe("cheatsheets/bash.md");
    expect(stores.tab.active_tab_id).toBe("cheatsheets/bash.md");
    expect(stores.editor.open_note?.meta.path).toBe(
      as_note_path("cheatsheets/bash.md"),
    );
  });

  it("creates a second tab when opening another note", async () => {
    const { registry, stores } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");
    expect(stores.tab.tabs).toHaveLength(1);

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/git.md");
    expect(stores.tab.tabs).toHaveLength(2);
    expect(stores.tab.active_tab_id).toBe("cheatsheets/git.md");
    expect(stores.editor.open_note?.meta.path).toBe(
      as_note_path("cheatsheets/git.md"),
    );
  });

  it("does not open note when vault is null (when guard)", async () => {
    const { registry, stores, services } = create_note_open_harness();
    // vault NOT set — when_vault_open should block

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");

    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(stores.tab.tabs).toHaveLength(0);
  });

  it("reuses existing tab when opening same note again", async () => {
    const { registry, stores } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");
    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");

    expect(stores.tab.tabs).toHaveLength(1);
  });

  it("handles note_open with object payload (from execute_app_mounted)", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, {
      note_path: as_note_path("cheatsheets/bash.md"),
      cleanup_if_missing: false,
    });

    expect(services.note.open_note).toHaveBeenCalled();
    expect(stores.tab.tabs).toHaveLength(1);
    const tab0 = stores.tab.tabs[0];
    expect(tab0?.kind === "note" && tab0.note_path).toBe("cheatsheets/bash.md");
  });

  it("scrolls to an initial fragment after opening a note", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, {
      note_path: "cheatsheets/bash.md",
      initial_fragment: "Flags",
    });

    expect(services.editor.scroll_to_heading_fragment).toHaveBeenCalledWith(
      "Flags",
    );
  });

  it("scrolls to a section line after opening a note", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, {
      note_path: "cheatsheets/bash.md",
      line: 12,
    });

    expect(services.editor.scroll_to_line).toHaveBeenCalledWith(12);
  });

  it("opens multiple notes sequentially in browse window", async () => {
    const { registry, stores } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    const paths = ["notes/a.md", "notes/b.md", "notes/c.md"];

    for (const path of paths) {
      await registry.execute(ACTION_IDS.note_open, path);
    }

    expect(stores.tab.tabs).toHaveLength(3);
    expect(stores.tab.active_tab_id).toBe("notes/c.md");
    expect(stores.editor.open_note?.meta.path).toBe(as_note_path("notes/c.md"));
  });

  it("opens linked pdfs in the document viewer", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());
    services.search.resolve_note_link.mockResolvedValue("docs/report.pdf");

    await registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: "docs/report.pdf",
      base_note_path: "notes/source.md",
      source: "markdown",
    });

    expect(services.search.resolve_note_link).toHaveBeenCalledWith(
      "notes/source.md",
      "docs/report.pdf",
    );
    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(services.document.open_document).toHaveBeenCalledWith(
      "docs/report.pdf",
      "docs/report.pdf",
      "pdf",
      undefined,
      undefined,
      undefined,
    );
    expect(stores.tab.tabs).toHaveLength(1);
    const tab0 = stores.tab.tabs[0];
    expect(tab0?.kind).toBe("document");
    expect(tab0?.title).toBe("report.pdf");
    expect(stores.tab.active_tab_id).toBe("docs/report.pdf");
  });

  it("shows unknown file types in the file manager", async () => {
    const { registry, stores, services, reveal_in_file_manager } =
      create_note_open_harness();
    stores.vault.set_vault(make_vault());
    services.search.resolve_note_link.mockResolvedValue("docs/archive.docx");

    await registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: "docs/archive.docx",
      base_note_path: "notes/source.md",
      source: "markdown",
    });

    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(services.document.open_document).not.toHaveBeenCalled();
    expect(reveal_in_file_manager).toHaveBeenCalledWith(
      "/vaults/v1/docs/archive.docx",
    );
    expect(services.shell.open_path).not.toHaveBeenCalled();
  });

  it("passes pdf page fragments through to the document viewer", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());
    services.search.resolve_note_link.mockResolvedValue("docs/report.pdf");

    await registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: "docs/report.pdf#page=3",
      base_note_path: "notes/source.md",
      source: "markdown",
    });

    expect(services.search.resolve_note_link).toHaveBeenCalledWith(
      "notes/source.md",
      "docs/report.pdf#page=3",
    );
    expect(services.document.open_document).toHaveBeenCalledWith(
      "docs/report.pdf",
      "docs/report.pdf",
      "pdf",
      3,
      undefined,
      undefined,
    );
  });

  it("passes pdf page queries through to the document viewer", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());
    services.search.resolve_note_link.mockResolvedValue("docs/report.pdf");

    await registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: "docs/report.pdf?page=4",
      base_note_path: "notes/source.md",
      source: "markdown",
    });

    expect(services.document.open_document).toHaveBeenCalledWith(
      "docs/report.pdf",
      "docs/report.pdf",
      "pdf",
      4,
      undefined,
      undefined,
    );
  });
});

describe("note_open extension routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delegates a .sh path to document_open instead of the markdown editor", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/setup.sh");

    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(services.document.open_document).toHaveBeenCalledWith(
      expect.any(String),
      "cheatsheets/setup.sh",
      "text",
      undefined,
      undefined,
      undefined,
    );
    const tab0 = stores.tab.tabs[0];
    expect(tab0?.kind).toBe("document");
  });

  it("opens a .md path as a note, not a document", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "cheatsheets/bash.md");

    expect(services.document.open_document).not.toHaveBeenCalled();
    expect(services.note.open_note).toHaveBeenCalledWith(
      "cheatsheets/bash.md",
      false,
      { cleanup_if_missing: false },
    );
    expect(stores.tab.tabs[0]?.kind).toBe("note");
  });

  it("opens an extensionless path as a note, not a document", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "Some Note");

    expect(services.document.open_document).not.toHaveBeenCalled();
    expect(services.note.open_note).toHaveBeenCalledWith("Some Note", false, {
      cleanup_if_missing: false,
    });
    expect(stores.tab.tabs[0]?.kind).toBe("note");
  });

  it.each(["docs/report.pdf", "page/index.html", "books/novel.epub"])(
    "routes %s from a non-omnibar surface to document_open",
    async (path) => {
      const { registry, stores, services } = create_note_open_harness();
      stores.vault.set_vault(make_vault());

      await registry.execute(ACTION_IDS.note_open, path);

      expect(services.note.open_note).not.toHaveBeenCalled();
      expect(services.document.open_document).toHaveBeenCalled();
      expect(stores.tab.tabs[0]?.kind).toBe("document");
    },
  );

  it("routes the { note_path } arg shape by extension", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, {
      note_path: "scripts/build.sh",
      cleanup_if_missing: false,
    });

    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(services.document.open_document).toHaveBeenCalledWith(
      expect.any(String),
      "scripts/build.sh",
      "text",
      undefined,
      undefined,
      undefined,
    );
  });

  it("routes the bare-string arg shape by extension", async () => {
    const { registry, stores, services } = create_note_open_harness();
    stores.vault.set_vault(make_vault());

    await registry.execute(ACTION_IDS.note_open, "scripts/build.sh");

    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(services.document.open_document).toHaveBeenCalled();
  });
});
