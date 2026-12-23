import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { toast } from "svelte-sonner";
import {
  create_note_open_harness,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({
  toast: { error: vi.fn(), dismiss: vi.fn() },
}));

const VAULT = "/vaults/main";

type Disk = {
  files: string[];
  symlinks?: Record<string, string>;
  vaults?: Record<string, string>;
};

function normalize(path: string): string | null {
  const output: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (output.length === 0) return null;
      output.pop();
    } else {
      output.push(part);
    }
  }
  return output.join("/") || null;
}

function strip_suffix(target: string): string {
  return target.split("#", 1)[0]?.split("?", 1)[0] ?? "";
}

function resolve_on_disk({ files, symlinks = {}, vaults }: Disk) {
  const registered = Object.entries(vaults ?? { main: VAULT });
  return (path: string) => {
    const link = Object.keys(symlinks).find(
      (from) => path === from || path.startsWith(`${from}/`),
    );
    const real = link
      ? `${symlinks[link] ?? ""}${path.slice(link.length)}`
      : path;
    const exists =
      real === VAULT ||
      files.some((file) => file === real || file.startsWith(`${real}/`));
    if (!exists) {
      return Promise.reject(
        new Error("No such file or directory (os error 2)"),
      );
    }
    const match = registered.find(([, root]) => real.startsWith(root));
    if (!match) return Promise.resolve(null);
    return Promise.resolve({
      vault_id: match[0],
      vault_path: match[1],
      relative_path: real.slice(match[1].length).replace(/^\/+/, ""),
    });
  };
}

function setup(disk: Disk) {
  const harness = create_note_open_harness();
  const { services, stores } = harness;
  stores.vault.set_vault(make_vault("main", VAULT, "vault"));
  services.vault.resolve_file_to_vault.mockImplementation(
    resolve_on_disk(disk),
  );
  services.search.resolve_note_link.mockImplementation(
    (source: string, target: string) => {
      const path = strip_suffix(target);
      const base = path.startsWith("/")
        ? ""
        : source.slice(0, source.lastIndexOf("/") + 1);
      const leaf = path.split("/").pop() ?? "";
      return Promise.resolve(
        normalize(`${base}${path}${leaf.includes(".") ? "" : ".md"}`),
      );
    },
  );
  services.search.resolve_wiki_link.mockImplementation(
    (_source: string, target: string) => {
      const path = strip_suffix(target);
      return Promise.resolve(
        normalize(path.endsWith(".md") ? path : `${path}.md`),
      );
    },
  );

  const click = (raw_path: string, source: "markdown" | "wiki" = "markdown") =>
    harness.registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path,
      base_note_path: "notes/source.md",
      source,
    });
  const open = (note_path: string) =>
    harness.registry.execute(ACTION_IDS.note_open, note_path);

  return { ...harness, click, open };
}

function expect_nothing_opened(harness: ReturnType<typeof setup>) {
  expect(harness.services.note.open_wiki_link).not.toHaveBeenCalled();
  expect(harness.services.note.open_note).not.toHaveBeenCalled();
  expect(harness.services.document.open_document).not.toHaveBeenCalled();
  expect(harness.stores.tab.tabs).toHaveLength(0);
}

function expect_missing_error(path: string) {
  expect(vi.mocked(toast.error).mock.calls).toEqual([
    [
      "Couldn't open the link",
      expect.objectContaining({
        description: expect.stringContaining(path) as string,
      }),
    ],
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each([
  ["an absolute path", (path: string) => path],
  ["a file: URL", (path: string) => `file://${path}`],
  ["a file: URL with a host", (path: string) => `file://localhost${path}`],
])("a click on a link with %s", (_label, link) => {
  it.each(["/outside/out.md", "/outside/a b.md", "/outside/a.zip"])(
    "shows %s in the file manager and makes no note",
    async (path) => {
      const harness = setup({ files: [path] });

      await harness.click(link(path));

      expect_nothing_opened(harness);
      expect(harness.reveal_in_file_manager.mock.calls).toEqual([[path]]);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["/outside/report.pdf", "pdf"],
    ["/outside/ext.xyz", "text"],
    ["/outside/shot.png", "image"],
    ["/outside/page.html", "html"],
    ["/outside/data.csv", "csv"],
  ])("opens the outside file %s in a tab", async (path, type) => {
    const harness = setup({ files: [path] });

    await harness.click(link(path));

    expect(harness.services.document.open_document).toHaveBeenCalledWith(
      path,
      path,
      type,
      undefined,
      undefined,
      undefined,
    );
    expect(harness.reveal_in_file_manager).not.toHaveBeenCalled();
  });

  it("keeps the page of an outside PDF", async () => {
    const harness = setup({ files: ["/outside/report.pdf"] });

    await harness.click(link("/outside/report.pdf#page=3"));

    expect(harness.services.document.open_document).toHaveBeenCalledWith(
      "/outside/report.pdf",
      "/outside/report.pdf",
      "pdf",
      3,
      undefined,
      undefined,
    );
  });

  it.each(["/gone/out.md", "/gone/a.zip", "/gone/report.pdf", "/gone/out"])(
    "names the real path when %s exists in no place",
    async (path) => {
      const harness = setup({ files: [`${VAULT}/docs/a.md`] });

      await harness.click(link(path));

      expect_nothing_opened(harness);
      expect(harness.reveal_in_file_manager).not.toHaveBeenCalled();
      expect_missing_error(path);
    },
  );

  it("opens the vault note that the real path names", async () => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`] });

    await harness.click(link(`${VAULT}/docs/a.md#Results`));

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([
      ["docs/a.md"],
    ]);
    expect(
      harness.services.editor.scroll_to_heading_fragment,
    ).toHaveBeenCalledWith("Results");
  });

  it("opens the vault file that the real path names", async () => {
    const harness = setup({ files: [`${VAULT}/docs/report.pdf`] });

    await harness.click(link(`${VAULT}/docs/report.pdf`));

    expect(harness.stores.tab.active_tab_id).toBe("docs/report.pdf");
  });

  it("opens the vault note behind a symbolic link", async () => {
    const harness = setup({
      files: [`${VAULT}/docs/a.md`],
      symlinks: { "/alias": VAULT },
    });

    await harness.click(link("/alias/docs/a.md"));

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([
      ["docs/a.md"],
    ]);
  });

  it("keeps a file of a folder whose name starts with the vault path outside", async () => {
    const harness = setup({ files: [`${VAULT}2/a.md`, `${VAULT}/b.md`] });

    await harness.click(link(`${VAULT}2/a.md`));

    expect_nothing_opened(harness);
    expect(harness.reveal_in_file_manager.mock.calls).toEqual([
      [`${VAULT}2/a.md`],
    ]);
  });

  it("shows a note of another vault in the file manager", async () => {
    const harness = setup({
      files: ["/vaults/other/a.md"],
      vaults: { main: VAULT, other: "/vaults/other" },
    });

    await harness.click(link("/vaults/other/a.md"));

    expect_nothing_opened(harness);
    expect(harness.reveal_in_file_manager.mock.calls).toEqual([
      ["/vaults/other/a.md"],
    ]);
  });

  it("does not take a path that leaves the vault with .. as a vault path", async () => {
    const harness = setup({ files: ["/vaults/out.md", `${VAULT}/a.md`] });

    await harness.click(link(`${VAULT}/../out.md`));

    expect_nothing_opened(harness);
    expect(harness.reveal_in_file_manager.mock.calls).toEqual([
      ["/vaults/out.md"],
    ]);
  });
});

describe("a click on a link from the vault root", () => {
  it("opens the vault note, also when the same real path exists", async () => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`, "/docs/a.md"] });

    await harness.click("/docs/a.md");

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([
      ["docs/a.md"],
    ]);
    expect(harness.reveal_in_file_manager).not.toHaveBeenCalled();
  });

  it("opens the vault file", async () => {
    const harness = setup({ files: [`${VAULT}/docs/report.pdf`] });

    await harness.click("/docs/report.pdf");

    expect(harness.stores.tab.active_tab_id).toBe("docs/report.pdf");
  });

  it("opens the note that the index gives for a different letter case", async () => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`] });
    harness.services.search.resolve_note_link.mockResolvedValue("docs/a.md");

    await harness.click("/Docs/A.md");

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([
      ["docs/a.md"],
    ]);
  });

  it.each([
    ["/docs/new.md", "docs/new.md"],
    ["/docs/new", "docs/new.md"],
    ["/new.md", "new.md"],
  ])("makes the note for %s in a folder that exists", async (link, path) => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`] });

    await harness.click(link);

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([[path]]);
  });

  it("shows the error for a missing file that is not a note", async () => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`] });

    await harness.click("/docs/gone.zip");

    expect_nothing_opened(harness);
    expect(harness.reveal_in_file_manager).not.toHaveBeenCalled();
    expect_missing_error("/docs/gone.zip");
  });
});

describe("a click on a wiki link with an absolute path", () => {
  it.each(["/outside/out", "/outside/out.md"])(
    "shows the outside note of %s in the file manager",
    async (link) => {
      const harness = setup({ files: ["/outside/out.md"] });

      await harness.click(link, "wiki");

      expect_nothing_opened(harness);
      expect(harness.reveal_in_file_manager.mock.calls).toEqual([
        ["/outside/out.md"],
      ]);
    },
  );

  it("opens an outside PDF in a tab", async () => {
    const harness = setup({ files: ["/outside/report.pdf"] });

    await harness.click("/outside/report.pdf", "wiki");

    expect(harness.stores.tab.active_tab_id).toBe("/outside/report.pdf");
  });

  it("opens a vault PDF in a tab", async () => {
    const harness = setup({ files: [`${VAULT}/docs/report.pdf`] });

    await harness.click("/docs/report.pdf", "wiki");

    expect(harness.stores.tab.active_tab_id).toBe("docs/report.pdf");
  });
});

describe("a click on a link that is not absolute", () => {
  it("keeps the message for a relative target that leaves the vault", async () => {
    const harness = setup({ files: ["/vaults/out.md"] });

    await harness.click("../../out.md");

    expect_nothing_opened(harness);
    expect(harness.reveal_in_file_manager).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Cannot link outside the vault",
    );
  });

  it("makes a missing note of a relative target", async () => {
    const harness = setup({ files: [] });

    await harness.click("new/idea.md");

    expect(harness.services.note.open_wiki_link.mock.calls).toEqual([
      ["notes/new/idea.md"],
    ]);
  });

  it.each([
    ["paper.pdf", "tab"],
    ["paper.md", "file manager"],
  ])("opens the linked source file %s in the %s", async (name, place) => {
    const harness = setup({ files: [] });
    harness.services.search.resolve_wiki_link.mockResolvedValue(
      `@linked/zotero/${name}`,
    );
    harness.services.reference.resolve_linked_note_file_path.mockResolvedValue(
      `/zotero/${name}`,
    );

    await harness.click(`@linked/zotero/${name}`, "wiki");

    expect(harness.services.note.open_wiki_link).not.toHaveBeenCalled();
    if (place === "tab") {
      expect(harness.stores.tab.active_tab_id).toBe(`/zotero/${name}`);
    } else {
      expect(harness.reveal_in_file_manager.mock.calls).toEqual([
        [`/zotero/${name}`],
      ]);
    }
  });
});

describe("a chat answer or a hover opens an absolute path", () => {
  it.each(["/outside/out.md", "file:///outside/out.md"])(
    "shows %s in the file manager",
    async (path) => {
      const harness = setup({ files: ["/outside/out.md"] });

      await harness.open(path);

      expect_nothing_opened(harness);
      expect(harness.reveal_in_file_manager.mock.calls).toEqual([
        ["/outside/out.md"],
      ]);
    },
  );

  it("opens the vault note of a file: URL at its heading", async () => {
    const harness = setup({ files: [`${VAULT}/docs/a.md`] });

    await harness.open(`file://${VAULT}/docs/a.md#Results`);

    expect(harness.services.note.open_note.mock.calls[0]?.[0]).toBe(
      "docs/a.md",
    );
    expect(
      harness.services.editor.scroll_to_heading_fragment,
    ).toHaveBeenCalledWith("Results");
  });

  it("keeps the tab of an outside PDF", async () => {
    const harness = setup({ files: ["/outside/report.pdf"] });

    await harness.open("/outside/report.pdf");

    expect(harness.stores.tab.active_tab_id).toBe("/outside/report.pdf");
  });

  it.each(["/gone/out.md", "/docs/new.md"])(
    "names the path and makes no note when %s does not exist",
    async (path) => {
      const harness = setup({ files: [`${VAULT}/docs/a.md`] });

      await harness.open(path);

      expect_nothing_opened(harness);
      expect_missing_error(path);
    },
  );
});
