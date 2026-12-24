/** @vitest-environment jsdom */
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { create_embed_extension } from "$lib/features/editor/extensions/embed_extension";
import { schema } from "$lib/features/editor/adapters/markdown_pipeline";
import { resolve_wiki_file_target } from "$lib/features/editor/domain/wiki_link_resolution";
import type { VaultId } from "$lib/shared/types/ids";

const VAULT_FILES = ["assets/file.png", "assets/my file.png"];

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
});

async function open_in_tab(
  src: string,
  resolve: (target: string) => Promise<string | null> = (target) =>
    Promise.resolve(resolve_wiki_file_target(target, VAULT_FILES) ?? null),
): Promise<[string, string]> {
  const on_open_document = vi.fn();
  const { plugins } = create_embed_extension({
    events: { on_open_document },
    get_note_path: () => "notes/note.md",
    get_vault_id: () => "v1" as VaultId,
    resolve_asset_url_for_vault: null,
    resolve_vault_file_path: (_vault: VaultId, target: string) =>
      resolve(target),
  } as never);
  const embed = schema.nodes["file_embed"]?.create({ src, file_type: "image" });
  if (!embed) throw new Error("no file_embed node");
  view = new EditorView(document.body, {
    state: EditorState.create({
      doc: schema.node("doc", null, [embed]),
      plugins,
    }),
  });
  const button =
    view.dom.querySelector<HTMLButtonElement>(".file-embed-expand");
  if (!button) throw new Error("no Open in tab button");
  button.click();
  await vi.waitFor(() => {
    expect(on_open_document).toHaveBeenCalledTimes(1);
  });
  return on_open_document.mock.calls[0] as [string, string];
}

describe("Open in tab of an embedded file", () => {
  it.each([
    ["file.png", "assets/file.png"],
    ["my%20file.png", "assets/my file.png"],
    ["assets/file.png", "assets/file.png"],
  ])("opens %s at its path in the vault", async (src, path) => {
    expect(await open_in_tab(src)).toEqual([path, "notes/note.md"]);
  });

  it("sends a target that no file matches as it is", async () => {
    expect(await open_in_tab("./gone.png")).toEqual([
      "./gone.png",
      "notes/note.md",
    ]);
  });

  it("sends the target as it is when the file list fails", async () => {
    const [path] = await open_in_tab("file.png", () =>
      Promise.reject(new Error("no vault")),
    );
    expect(path).toBe("file.png");
  });
});
