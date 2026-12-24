import { register_trash_actions } from "$lib/features/note/application/trash_actions";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  capture_active_tab_snapshot,
  ensure_tab_capacity,
  open_active_tab_note,
  open_existing_note_tab,
  open_note_in_secondary,
  try_open_tab,
  type NotePlace,
} from "$lib/features/tab";
import type { NoteOpenResult } from "$lib/features/note/types/note_service_result";
import {
  clear_folder_filetree_state,
  delete_with_undo,
  flush_dirty_buffers_under,
  remap_focused_path,
  undo_deleted_item,
} from "$lib/features/folder";
import {
  detect_file_type,
  detect_openable_type,
  is_note_file,
} from "$lib/features/document";
import {
  build_default_attachment_name,
  build_full_path,
  build_note_path_from_name,
  close_image_paste_dialog,
  close_rename_dialog,
  close_save_dialog,
  filename_from_path,
  is_shown_note,
  parse_note_open_input,
  save_and_insert_file,
  save_and_insert_image,
} from "$lib/features/note/application/note_action_helpers";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { locate_absolute_link } from "$lib/features/note/application/locate_absolute_link";
import {
  parse_absolute_link_target,
  type AbsoluteLinkTarget,
} from "$lib/features/note/domain/absolute_link_target";
import { is_draft_note_path } from "$lib/features/note/domain/ensure_open_note";
import type {
  NoteRenameResult,
  NoteSaveResult,
} from "$lib/features/note/types/note_service_result";
import { is_linked_note_path, type NoteMeta } from "$lib/shared/types/note";
import {
  as_note_path,
  type NoteId,
  type NotePath,
} from "$lib/shared/types/ids";
import type { ImagePasteRequest } from "$lib/shared/types/editor";
import {
  note_name_from_path,
  entry_name_error,
  parent_folder_path,
} from "$lib/shared/utils/path";
import type { InternalLinkSource } from "$lib/features/editor";
import {
  format_block_link,
  resolve_wiki_link_note_path,
} from "$lib/features/editor";
import { find_frontmatter_span } from "$lib/shared/domain/frontmatter_parser";
import { inject_initial_frontmatter } from "$lib/features/metadata";
import { local_date_key } from "$lib/shared/utils/local_date";
import { follow_moved_paths, is_session_link } from "$lib/features/assistant";
import { toast } from "$lib/shared/ui/toast";
import { SAVE_TOAST_ID, toast_error } from "$lib/shared/ui/error_toast";

type WikiLinkPayload = {
  raw_path: string;
  base_note_path: string;
  source: InternalLinkSource;
  line?: number;
};

type InternalLinkSuffix = {
  fragment: string | null;
  query: string | null;
};

type SaveRequestPayload = {
  source?: "manual" | "tab_close";
};

function to_block_pos(payload: unknown): number | null {
  return typeof payload === "number" ? payload : null;
}

function parse_note_create_input(input: unknown): {
  folder?: string;
  title?: string;
} {
  if (typeof input === "string") return { folder: input };
  if (!input || typeof input !== "object") return {};
  const { folder, title } = input as Record<string, unknown>;
  return {
    ...(typeof folder === "string" && { folder }),
    ...(typeof title === "string" && { title }),
  };
}

function parse_wiki_link_payload(payload: unknown): WikiLinkPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.raw_path !== "string") {
    return null;
  }
  if (typeof record.base_note_path !== "string") {
    return null;
  }
  return {
    raw_path: record.raw_path,
    base_note_path: record.base_note_path,
    source: record.source === "wiki" ? "wiki" : "markdown",
    ...(typeof record.line === "number" ? { line: record.line } : {}),
  };
}

function parse_image_paste_request(payload: unknown): ImagePasteRequest | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.note_id !== "string") {
    return null;
  }
  if (typeof record.note_path !== "string") {
    return null;
  }
  if (!record.image || typeof record.image !== "object") {
    return null;
  }
  return record as unknown as ImagePasteRequest;
}

function parse_save_request_payload(
  payload: unknown,
): SaveRequestPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (
    record.source === undefined ||
    record.source === "manual" ||
    record.source === "tab_close"
  ) {
    return record as SaveRequestPayload;
  }
  return null;
}

function parse_note_star_path(note: unknown): string | null {
  if (typeof note === "string" && note) {
    return note;
  }
  if (note && typeof note === "object" && "path" in note) {
    const candidate = (note as { path?: unknown }).path;
    return typeof candidate === "string" && candidate ? candidate : null;
  }
  return null;
}

function parse_internal_link_suffix(raw_target: string): InternalLinkSuffix {
  const [before_fragment = "", fragment_part] = raw_target.split("#", 2);
  const [, query_part] = before_fragment.split("?", 2);
  return {
    fragment: fragment_part || null,
    query: query_part || null,
  };
}

function parse_pdf_page_suffix(suffix: InternalLinkSuffix): number | undefined {
  const fragment_match = suffix.fragment?.match(/^page=(\d+)$/i);
  if (fragment_match?.[1]) {
    const page = Number.parseInt(fragment_match[1], 10);
    return page > 0 ? page : undefined;
  }

  const query_params = new URLSearchParams(suffix.query ?? "");
  const page_value = query_params.get("page");
  if (!page_value) {
    return undefined;
  }
  const page = Number.parseInt(page_value, 10);
  return page > 0 ? page : undefined;
}

function resolve_wiki_link_fallback(
  stores: ActionRegistrationInput["stores"],
  raw_path: string,
): string | null {
  return resolve_wiki_link_note_path(
    raw_path,
    stores.notes.notes.map((note) => note.path),
  );
}

export function register_note_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  const when_vault_open = () => stores.vault.vault !== null;

  function can_open_more_tabs() {
    return ensure_tab_capacity(input);
  }

  function cache_open_note_for_tab(tab_id: string) {
    const open_note = stores.editor.open_note;
    if (!open_note || !open_note.is_dirty) {
      return;
    }
    stores.tab.set_cached_note(tab_id, open_note);
  }

  function scroll_to_place(
    fragment: string | null | undefined,
    line: number | undefined,
  ) {
    if (fragment) services.editor.scroll_to_heading_fragment(fragment);
    if (line !== undefined) services.editor.scroll_to_line(line);
  }

  async function open_note_by_path(
    note_path: string,
    cleanup_if_missing: boolean,
  ) {
    const result = await services.note.open_note(note_path, false, {
      cleanup_if_missing,
    });
    if (result.status === "opened") {
      stores.ui.set_selected_folder_path(result.selected_folder_path);
    }
    if (result.status === "failed") {
      toast_error(
        `Couldn't open ${note_name_from_path(note_path)}`,
        result.error,
      );
    }
    await show_active_tab_after(result);
    return result;
  }

  // The open stopped the read of the active tab, so the editor can still show
  // the note of the tab before it.
  async function show_active_tab_after(result: NoteOpenResult) {
    if (result.status !== "failed" && result.status !== "not_found") return;
    if (stores.tab.active_tab?.kind !== "note") return;
    await open_active_tab_note(input);
  }

  async function handle_resolved_internal_target(
    resolved: string,
    suffix: InternalLinkSuffix,
  ): Promise<"note" | "handled"> {
    const filename = filename_from_path(resolved);
    const file_type = detect_file_type(filename);
    if (file_type) {
      await registry.execute(ACTION_IDS.document_open, {
        file_path: resolved,
        initial_pdf_page:
          file_type === "pdf" ? parse_pdf_page_suffix(suffix) : undefined,
      });
      return "handled";
    }
    if (resolved.toLowerCase().endsWith(".md")) {
      return "note";
    }
    const vault_path = stores.vault.vault?.path;
    if (!vault_path) {
      return "handled";
    }
    await registry.execute(
      ACTION_IDS.shell_reveal_in_file_manager,
      `${vault_path}/${resolved}`,
    );
    return "handled";
  }

  async function resolve_vault_link(
    link: WikiLinkPayload,
  ): Promise<string | null> {
    const resolved =
      link.source === "wiki"
        ? ((await services.search.resolve_wiki_link(
            link.base_note_path,
            link.raw_path,
          )) ?? resolve_wiki_link_fallback(stores, link.raw_path))
        : await services.search.resolve_note_link(
            link.base_note_path,
            link.raw_path,
          );
    if (!resolved) toast.error("Cannot link outside the vault");
    return resolved;
  }

  async function open_file_outside_vault(
    path: string,
    suffix: InternalLinkSuffix,
  ) {
    const file_type = detect_file_type(filename_from_path(path));
    if (!file_type) {
      await registry.execute(ACTION_IDS.shell_reveal_in_file_manager, path);
      return;
    }
    await registry.execute(ACTION_IDS.document_open, {
      file_path: path,
      initial_pdf_page:
        file_type === "pdf" ? parse_pdf_page_suffix(suffix) : undefined,
    });
  }

  async function resolve_absolute_link(
    target: AbsoluteLinkTarget,
    options: {
      source: InternalLinkSource;
      base_note_path: string;
      allow_new_note: boolean;
    },
  ): Promise<string | null> {
    const vault = stores.vault.vault;
    if (!vault) return null;
    const location = await locate_absolute_link(
      {
        vault,
        allow_new_note: options.allow_new_note,
        resolve_real_path: (path) => services.vault.resolve_file_to_vault(path),
        resolve_from_vault_root: (path) =>
          options.source === "wiki"
            ? services.search.resolve_wiki_link(options.base_note_path, path)
            : services.search.resolve_note_link(options.base_note_path, path),
      },
      target,
    );
    if (stores.vault.vault?.id !== vault.id) return null;
    if (location.kind === "vault") return location.path;
    if (location.kind === "outside") {
      await open_file_outside_vault(
        location.path,
        parse_internal_link_suffix(target.suffix),
      );
    } else {
      toast_error(
        "Couldn't open the link",
        `Nothing exists at ${location.path}`,
      );
    }
    return null;
  }

  function clear_parent_folder_filetree(note_path: string) {
    clear_folder_filetree_state(input, parent_folder_path(note_path));
  }

  function update_active_tab_path(saved_path: NotePath) {
    if (!stores.tab.active_tab_id) {
      return;
    }
    stores.tab.update_tab_path(
      stores.tab.active_tab_id as NotePath,
      saved_path,
    );
  }

  function refresh_tree_after_rename(old_path: NotePath, new_path: NotePath) {
    remap_focused_path(input, old_path, new_path);
    clear_parent_folder_filetree(old_path);
    const old_parent = parent_folder_path(old_path);
    const new_parent = parent_folder_path(new_path);
    if (old_parent !== new_parent) {
      clear_folder_filetree_state(input, new_parent);
    }
  }

  function suggested_save_folder({ draft_folder }: OpenNoteState): string {
    const is_available =
      draft_folder === "" ||
      (draft_folder !== undefined &&
        stores.notes.folder_paths.includes(draft_folder));
    return is_available ? draft_folder : stores.ui.selected_folder_path;
  }

  function open_save_note_dialog(source: "manual" | "tab_close") {
    const open_note = stores.editor.open_note;
    if (!open_note) {
      return;
    }
    const folder_path = suggested_save_folder(open_note);
    const filename = is_draft_note_path(open_note.meta.path)
      ? `${open_note.meta.name || "Untitled"}.md`
      : filename_from_path(open_note.meta.path) || "Untitled";
    stores.ui.save_note_dialog = {
      open: true,
      folder_path,
      new_path: build_full_path(folder_path, filename),
      show_overwrite_confirm: false,
      is_checking_existence: false,
      source,
    };
    services.note.reset_save_operation();

    const vault_id = stores.vault.vault?.id;
    if (vault_id) {
      void services.note
        .list_all_folders(vault_id)
        .then((folders) => stores.notes.set_folder_paths(folders))
        .catch(() => {});
    }
  }

  function apply_saved_note(
    previous_path: NotePath | null,
    saved_path: NotePath,
    close_dialog: boolean,
  ) {
    update_active_tab_path(saved_path);
    if (previous_path && previous_path !== saved_path) {
      input.on_paths_moved?.([{ from: previous_path, to: saved_path }]);
    }
    clear_parent_folder_filetree(saved_path);
    if (close_dialog) {
      close_save_dialog(input);
    }
  }

  function sync_pending_close_saved_path(
    previous_path: NotePath,
    saved_path: NotePath,
  ) {
    const close_confirm = stores.ui.tab_close_confirm;
    stores.ui.tab_close_confirm = {
      ...close_confirm,
      tab_id:
        close_confirm.tab_id === previous_path
          ? saved_path
          : close_confirm.tab_id,
      pending_dirty_tab_ids: close_confirm.pending_dirty_tab_ids.map(
        (tab_id) => (tab_id === previous_path ? saved_path : tab_id),
      ),
    };
  }

  async function finalize_saved_note(args: {
    previous_path: NotePath | null;
    saved_path: NotePath;
    source: "manual" | "tab_close";
  }) {
    apply_saved_note(args.previous_path, args.saved_path, true);
    if (!args.previous_path || args.source !== "tab_close") {
      return;
    }
    sync_pending_close_saved_path(args.previous_path, args.saved_path);
    await registry.execute(ACTION_IDS.tab_confirm_close_save);
  }

  function clear_pending_tab_close() {
    stores.ui.tab_close_confirm = {
      ...stores.ui.tab_close_confirm,
      open: false,
      tab_id: null,
      tab_title: "",
      pending_dirty_tab_ids: [],
      close_mode: "single",
      keep_tab_id: null,
      apply_to_all: false,
      has_conflict: false,
    };
  }

  function get_rename_target() {
    const note = stores.ui.rename_note_dialog.note;
    const new_name = stores.ui.rename_note_dialog.new_name.trim();
    if (!note || !new_name) {
      return null;
    }
    const parent = parent_folder_path(note.path);
    const new_path = build_note_path_from_name(parent, new_name);
    return {
      note,
      new_path,
    };
  }

  async function rename_note_to(
    note: NoteMeta,
    new_path: NotePath,
    overwrite: boolean,
  ): Promise<NoteRenameResult> {
    const flush_failure = await flush_dirty_buffers_under(input, note.path);
    if (flush_failure) {
      toast_error(`Couldn't rename ${note.name}`, flush_failure, {
        description: `${flush_failure}. The unsaved changes could not be saved, so nothing was renamed.`,
      });
      return { status: "failed", error: flush_failure };
    }
    const vault_id = stores.vault.vault?.id;
    const result = await services.note.rename_note(note, new_path, overwrite);
    if (result.status === "renamed") {
      follow_moved_paths(input, vault_id, [{ from: note.path, to: new_path }]);
      refresh_tree_after_rename(note.path, new_path);
      close_rename_dialog(input);
    }
    return result;
  }

  async function run_note_rename(overwrite: boolean) {
    const target = get_rename_target();
    if (!target) {
      return;
    }
    if (target.new_path === target.note.path) {
      close_rename_dialog(input);
      return;
    }

    if (!overwrite) {
      stores.ui.rename_note_dialog.is_checking_conflict = true;
    }

    const result = await rename_note_to(
      target.note,
      target.new_path,
      overwrite,
    );

    if (!overwrite) {
      stores.ui.rename_note_dialog.is_checking_conflict = false;
    }

    if (result.status === "conflict") {
      stores.ui.rename_note_dialog.show_overwrite_confirm = true;
    }
  }

  async function commit_inline_note_rename() {
    const pending = stores.ui.inline_rename;
    if (!pending || pending.kind !== "note") {
      return;
    }
    const error = entry_name_error(pending.draft);
    if (error) {
      pending.error = error;
      return;
    }
    const note =
      stores.notes.notes.find((n) => n.path === pending.path) ??
      (await services.note.find_note(as_note_path(pending.path)));
    if (!note) {
      stores.ui.inline_rename = null;
      return;
    }
    const new_path = build_note_path_from_name(
      parent_folder_path(note.path),
      pending.draft.trim(),
    );
    if (new_path === note.path) {
      stores.ui.inline_rename = null;
      return;
    }
    const result = await rename_note_to(note, new_path, false);
    if (result.status === "conflict") {
      pending.error = "A note with that name already exists";
    } else if (result.status === "failed") {
      pending.error = result.error;
    } else {
      stores.ui.inline_rename = null;
    }
  }

  async function try_open_in_secondary_pane(
    note_path: string,
    place: NotePlace,
  ): Promise<boolean> {
    const opens_there =
      stores.tab.active_pane === "secondary" &&
      note_path.endsWith(".md") &&
      stores.notes.notes.some((note) => note.path === note_path);
    if (!opens_there) return false;
    const tab = await open_note_in_secondary(
      input,
      note_path as NotePath,
      note_name_from_path(note_path),
    );
    if (tab && (place.fragment || place.line !== undefined)) {
      services.note.scroll_secondary_to_place(note_path as NotePath, place);
    }
    return true;
  }

  function register_open_actions() {
    registry.register({
      id: ACTION_IDS.note_create,
      label: "Create Note",
      shortcut: "CmdOrCtrl+N",
      when: when_vault_open,
      execute: async (payload: unknown) => {
        const { folder, title } = parse_note_create_input(payload);
        if (!can_open_more_tabs()) {
          return;
        }

        await capture_active_tab_snapshot(input);

        const open_titles = stores.tab.tabs.map((tab) => tab.title);
        const template = stores.ui.editor_settings.default_note_name_template;
        services.note.create_new_note(
          open_titles,
          template || undefined,
          folder,
          title,
        );

        const open_note = stores.editor.open_note;
        if (!open_note) {
          return;
        }

        const tab = stores.tab.open_tab(
          open_note.meta.path,
          open_note.meta.title || "Untitled",
        );
        cache_open_note_for_tab(tab.id);
      },
    });

    registry.register({
      id: ACTION_IDS.note_open,
      label: "Open Note",
      when: when_vault_open,
      execute: async (note_input: unknown) => {
        const parsed = parse_note_open_input(note_input);
        const absolute_target = parse_absolute_link_target(parsed.note_path);
        const suffix = parse_internal_link_suffix(
          absolute_target?.suffix ?? "",
        );
        const note_path = absolute_target
          ? await resolve_absolute_link(absolute_target, {
              source: "markdown",
              base_note_path: "",
              allow_new_note: false,
            })
          : parsed.note_path;
        if (note_path === null) return;
        const initial_fragment = parsed.initial_fragment ?? suffix.fragment;

        if (is_linked_note_path(note_path)) {
          const resolved =
            await services.reference.resolve_linked_note_file_path(note_path);
          if (resolved) {
            const fname = filename_from_path(resolved);
            const file_type = detect_file_type(fname);
            if (file_type) {
              await registry.execute(ACTION_IDS.document_open, {
                file_path: resolved,
              });
            } else {
              await registry.execute(
                ACTION_IDS.shell_reveal_in_file_manager,
                resolved,
              );
            }
          }
          return;
        }

        if (
          absolute_target &&
          (await handle_resolved_internal_target(note_path, suffix)) ===
            "handled"
        ) {
          return;
        }

        const filename = filename_from_path(note_path);
        const document_type = detect_openable_type(filename);
        if (!is_note_file(filename) && !is_draft_note_path(note_path)) {
          await registry.execute(ACTION_IDS.document_open, {
            file_path: note_path,
          });
          if (!document_type) return;
          const meta = stores.notes.notes.find(
            (note) => note.path === note_path,
          );
          stores.notes.add_recent_note(
            meta ?? {
              id: note_path as NoteId,
              path: note_path as NotePath,
              name: filename,
              title: filename,
              blurb: "",
              mtime_ms: 0,
              ctime_ms: 0,
              size_bytes: 0,
              file_type: document_type,
            },
          );
          return;
        }

        const place = { fragment: initial_fragment, line: parsed.line };
        if (await try_open_in_secondary_pane(note_path, place)) return;

        const existing = await open_existing_note_tab(
          input,
          note_path as NotePath,
          {
            cleanup_if_missing: parsed.cleanup_if_missing,
            opens_at_place:
              Boolean(initial_fragment) || parsed.line !== undefined,
          },
        );
        if (existing) {
          if (existing.status === "opened") {
            scroll_to_place(initial_fragment, parsed.line);
          }
          if (existing.status === "not_found") {
            toast.error("Note no longer exists");
          }
          return;
        }

        if (!can_open_more_tabs()) {
          return;
        }

        await capture_active_tab_snapshot(input);

        const result = await open_note_by_path(
          note_path,
          parsed.cleanup_if_missing,
        );
        if (result.status === "opened") {
          const title = note_name_from_path(note_path);
          const tab = stores.tab.open_tab(note_path as NotePath, title);
          cache_open_note_for_tab(tab.id);
          scroll_to_place(initial_fragment, parsed.line);
        }
        if (result.status === "not_found") {
          toast.error("Note no longer exists");
        }
      },
    });

    registry.register({
      id: ACTION_IDS.note_open_wiki_link,
      label: "Open Wiki Link",
      when: when_vault_open,
      execute: async (payload: unknown) => {
        const parsed = parse_wiki_link_payload(payload);
        if (!parsed) {
          return;
        }

        if (is_session_link(parsed.raw_path)) {
          const session = services.search.resolve_session_link(parsed.raw_path);
          if (session)
            await registry.execute(
              ACTION_IDS.assistant_open_session,
              session.id,
            );
          return;
        }

        const absolute_target = parse_absolute_link_target(parsed.raw_path);
        const resolved = absolute_target
          ? await resolve_absolute_link(absolute_target, {
              source: parsed.source,
              base_note_path: parsed.base_note_path,
              allow_new_note: true,
            })
          : await resolve_vault_link(parsed);
        if (!resolved) return;

        if (is_linked_note_path(resolved)) {
          const abs_path =
            await services.reference.resolve_linked_note_file_path(resolved);
          if (abs_path) {
            const fname = filename_from_path(abs_path);
            const file_type = detect_file_type(fname);
            if (file_type) {
              await registry.execute(ACTION_IDS.document_open, {
                file_path: abs_path,
              });
            } else {
              await registry.execute(
                ACTION_IDS.shell_reveal_in_file_manager,
                abs_path,
              );
            }
          }
          return;
        }

        const suffix = parse_internal_link_suffix(parsed.raw_path);
        if (
          (await handle_resolved_internal_target(resolved, suffix)) ===
          "handled"
        ) {
          return;
        }

        const place = { fragment: suffix.fragment, line: parsed.line };
        if (await try_open_in_secondary_pane(resolved, place)) return;

        const existing = await open_existing_note_tab(
          input,
          resolved as NotePath,
          {
            opens_at_place:
              Boolean(suffix.fragment) || parsed.line !== undefined,
          },
        );
        if (existing) {
          if (existing.status === "opened") {
            scroll_to_place(suffix.fragment, parsed.line);
          }
          return;
        }

        if (!can_open_more_tabs()) {
          return;
        }

        await capture_active_tab_snapshot(input);

        const result = await services.note.open_wiki_link(resolved);
        if (result.status === "opened") {
          const opened_path = stores.editor.open_note?.meta.path ?? resolved;
          const title = note_name_from_path(opened_path);
          const tab = try_open_tab(input, opened_path as NotePath, title);
          if (!tab) {
            return;
          }
          stores.ui.set_selected_folder_path(result.selected_folder_path);
          clear_folder_filetree_state(input, result.selected_folder_path);
          cache_open_note_for_tab(tab.id);
          scroll_to_place(suffix.fragment, parsed.line);
        }
        if (result.status === "failed") {
          toast_error("Couldn't open the linked note", result.error);
        }
        await show_active_tab_after(result);
      },
    });

    registry.register({
      id: ACTION_IDS.note_copy_markdown,
      label: "Copy Markdown",
      execute: async () => {
        await services.clipboard.copy_open_note_markdown();
      },
    });

    registry.register({
      id: ACTION_IDS.note_copy_block_link,
      label: "Copy Block Link",
      execute: async (pos: unknown) => {
        if (stores.editor.editor_mode === "read_only") return;
        const note_path = stores.editor.open_note?.meta.path;
        if (!note_path) return;
        const block_id = services.editor.ensure_block_id_at(to_block_pos(pos));
        if (!block_id) return;
        await services.clipboard.copy_text(
          format_block_link(note_path, block_id),
        );
        toast.success("Block link copied");
      },
    });

    registry.register({
      id: ACTION_IDS.note_copy_block_id,
      label: "Copy Block ID",
      execute: async (pos: unknown) => {
        if (stores.editor.editor_mode === "read_only") return;
        const block_id = services.editor.ensure_block_id_at(to_block_pos(pos));
        if (!block_id) return;
        await services.clipboard.copy_text(block_id);
        toast.success("Block ID copied");
      },
    });

    registry.register({
      id: ACTION_IDS.note_paste_html_as_markdown,
      label: "Paste HTML as Markdown",
      execute: async () => {
        try {
          const items = await navigator.clipboard.read();
          let html = "";
          for (const item of items) {
            if (item.types.includes("text/html")) {
              const blob = await item.getType("text/html");
              html = await blob.text();
              break;
            }
          }
          if (!html) {
            toast.error("No HTML found in clipboard");
            return;
          }
          const { html_to_markdown } = await import("$lib/shared/html");
          const markdown = html_to_markdown(html).replace(/\r\n/g, "\n");
          services.editor.insert_text(markdown);
        } catch (e) {
          toast_error("Couldn't paste HTML", e);
        }
      },
    });
  }

  function register_image_actions() {
    registry.register({
      id: ACTION_IDS.note_insert_pasted_image,
      label: "Insert Pasted Image",
      when: when_vault_open,
      execute: async (request: unknown) => {
        const payload = parse_image_paste_request(request);
        if (!payload) {
          return;
        }
        if (!is_shown_note(input, payload.note_id)) {
          return;
        }

        await save_and_insert_image(
          input,
          payload.note_id,
          payload.note_path,
          payload.image,
        );
      },
    });

    registry.register({
      id: ACTION_IDS.note_insert_dropped_file,
      label: "Insert Dropped File",
      when: when_vault_open,
      execute: async (request: unknown) => {
        const payload = parse_image_paste_request(request);
        if (!payload) return;
        if (!is_shown_note(input, payload.note_id)) return;

        const attachment_folder =
          stores.ui.editor_settings.attachment_folder || ".assets";

        await save_and_insert_file(
          input,
          payload.note_id,
          payload.note_path,
          payload.image,
          { attachment_folder },
        );
      },
    });

    registry.register({
      id: ACTION_IDS.note_request_image_paste,
      label: "Request Image Paste",
      when: when_vault_open,
      execute: (request: unknown) => {
        const payload = parse_image_paste_request(request);
        if (!payload) {
          return;
        }

        if (!is_shown_note(input, payload.note_id)) {
          return;
        }

        const estimated_size_bytes = payload.image.bytes.byteLength;
        const target_folder =
          stores.ui.editor_settings.attachment_folder || ".assets";

        stores.ui.image_paste_dialog = {
          open: true,
          note_id: payload.note_id,
          note_path: payload.note_path,
          image: payload.image,
          filename: build_default_attachment_name(new Date(Date.now())),
          estimated_size_bytes,
          target_folder,
        };
        services.note.reset_asset_write_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.note_update_image_paste_filename,
      label: "Update Image Paste Filename",
      execute: (filename: unknown) => {
        stores.ui.image_paste_dialog.filename = String(filename);
      },
    });

    registry.register({
      id: ACTION_IDS.note_confirm_image_paste,
      label: "Confirm Image Paste",
      execute: async () => {
        const dialog = stores.ui.image_paste_dialog;
        if (
          !dialog.open ||
          !dialog.note_id ||
          !dialog.note_path ||
          !dialog.image
        ) {
          return;
        }

        if (!is_shown_note(input, dialog.note_id)) {
          return;
        }

        const attachment_folder =
          stores.ui.editor_settings.attachment_folder || ".assets";
        const custom_filename = dialog.filename.trim();

        await save_and_insert_image(
          input,
          dialog.note_id,
          dialog.note_path,
          dialog.image,
          {
            ...(custom_filename ? { custom_filename } : {}),
            attachment_folder,
          },
        );

        close_image_paste_dialog(input);
      },
    });

    registry.register({
      id: ACTION_IDS.note_cancel_image_paste,
      label: "Cancel Image Paste",
      execute: () => {
        close_image_paste_dialog(input);
        services.note.reset_asset_write_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.image_copy,
      label: "Copy Image",
      execute: async () => {
        toast.info("Copy image not yet implemented");
      },
    });

    registry.register({
      id: ACTION_IDS.image_copy_url,
      label: "Copy Image URL",
      execute: async (src: unknown) => {
        if (typeof src !== "string" || !src) return;
        await services.clipboard.copy_text(src);
        toast.success("Image URL copied");
      },
    });

    registry.register({
      id: ACTION_IDS.image_open_in_browser,
      label: "Open in Browser",
      execute: async (src: unknown) => {
        if (typeof src !== "string" || !src) return;
        if (/^[a-z][a-z0-9+.-]*:/i.test(src)) {
          void registry.execute(ACTION_IDS.shell_open_url, src);
        } else {
          toast.info("Local images cannot be opened in browser");
        }
      },
    });

    registry.register({
      id: ACTION_IDS.image_save_as,
      label: "Save Image As",
      execute: async (src: unknown) => {
        if (typeof src !== "string" || !src) return;
        toast.info("Save image not yet implemented");
      },
    });

    registry.register({
      id: ACTION_IDS.image_delete,
      label: "Delete Image",
      execute: async (pos: unknown) => {
        if (typeof pos !== "number" || pos < 0) return;
        toast.info("Delete image not yet implemented");
      },
    });

    registry.register({
      id: ACTION_IDS.image_edit_alt_text,
      label: "Edit Alt Text",
      execute: async (_args: unknown) => {
        toast.info("Edit alt text not yet implemented");
      },
    });
  }

  function register_delete_actions() {
    registry.register({
      id: ACTION_IDS.note_request_delete,
      label: "Request Delete Note",
      execute: async (note_input: unknown) => {
        const note =
          typeof note_input === "string"
            ? await services.note.find_note(note_input as NotePath)
            : (note_input as NoteMeta);
        if (!note) {
          toast.error("Note no longer exists");
          return;
        }
        await delete_with_undo(
          input,
          { path: note.path, label: note.title || note.name },
          () => services.note.delete_note(note),
        );
      },
    });

    registry.register({
      id: ACTION_IDS.note_undo_delete,
      label: "Undo Delete",
      execute: async (trash_id: unknown) => {
        await undo_deleted_item(
          input,
          typeof trash_id === "string" ? trash_id : undefined,
        );
      },
    });
  }

  function register_rename_actions() {
    registry.register({
      id: ACTION_IDS.note_request_rename,
      label: "Request Rename Note",
      execute: (note: unknown) => {
        const note_meta = note as NoteMeta;
        stores.ui.rename_note_dialog = {
          open: true,
          note: note_meta,
          new_name: note_name_from_path(note_meta.path),
          show_overwrite_confirm: false,
          is_checking_conflict: false,
        };
        services.note.reset_rename_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.note_update_rename_name,
      label: "Update Rename Note Name",
      execute: (name: unknown) => {
        stores.ui.rename_note_dialog.new_name = String(name);
        stores.ui.rename_note_dialog.show_overwrite_confirm = false;
      },
    });

    registry.register({
      id: ACTION_IDS.note_confirm_rename,
      label: "Confirm Rename Note",
      execute: async () => {
        await run_note_rename(false);
      },
    });

    registry.register({
      id: ACTION_IDS.note_confirm_rename_overwrite,
      label: "Confirm Rename Note Overwrite",
      execute: async () => {
        await run_note_rename(true);
      },
    });

    registry.register({
      id: ACTION_IDS.note_commit_inline_rename,
      label: "Commit Inline Rename Note",
      execute: commit_inline_note_rename,
    });

    registry.register({
      id: ACTION_IDS.note_cancel_rename,
      label: "Cancel Rename Note",
      execute: () => {
        close_rename_dialog(input);
        services.note.reset_rename_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.note_retry_rename,
      label: "Retry Rename Note",
      execute: async () => {
        await run_note_rename(true);
      },
    });
  }

  function shown_note() {
    return stores.tab.active_pane === "secondary"
      ? (services.note.secondary_open_note() ?? stores.editor.open_note)
      : stores.editor.open_note;
  }

  function report_unwritten_save(
    note: OpenNoteState | null,
    result: NoteSaveResult,
  ) {
    if (result.status === "saved") return;
    const path = note?.meta.path;
    if (result.status === "conflict" && path) {
      const has_card = stores.tab.has_conflict(path);
      services.tab.mark_conflict(path);
      const active_tab = stores.tab.active_tab;
      const shows_card =
        !has_card &&
        stores.tab.active_pane === "primary" &&
        active_tab?.kind === "note" &&
        active_tab.note_path === path;
      if (shows_card) return;
    }
    const reasons = {
      conflict: "The file changed on disk or no longer exists",
      skipped:
        stores.op.get("note.save").error ?? "The note has no file to write to",
      failed: result.status === "failed" ? result.error : "",
    };
    toast_error(
      `Couldn't save ${note?.meta.name ?? "the note"}`,
      reasons[result.status],
      { id: SAVE_TOAST_ID },
    );
  }

  async function save_shown_note() {
    const note = shown_note();
    const result = await services.note.save_note(null, true, "active");
    const present = shown_note();
    // The note can get a new path during the save.
    const is_same_note = present?.buffer_id === note?.buffer_id;
    report_unwritten_save(is_same_note ? present : note, result);
  }

  function register_save_actions() {
    registry.register({
      id: ACTION_IDS.note_request_save,
      label: "Save",
      shortcut: "CmdOrCtrl+S",
      when: when_vault_open,
      execute: async (payload?: unknown) => {
        const source = parse_save_request_payload(payload)?.source ?? "manual";
        if (
          source === "manual" &&
          stores.tab.active_pane === "secondary" &&
          services.note.secondary_open_note()
        ) {
          await save_shown_note();
          return;
        }

        const active_tab = stores.tab.active_tab;
        if (active_tab?.kind === "document") {
          await registry.execute(ACTION_IDS.document_save);
          return;
        }
        if (active_tab?.kind === "settings") {
          await registry.execute(ACTION_IDS.settings_save);
          return;
        }

        const open_note = stores.editor.open_note;
        if (!open_note) {
          return;
        }

        if (!is_draft_note_path(open_note.meta.path)) {
          await save_shown_note();
          return;
        }

        open_save_note_dialog(source);
      },
    });

    registry.register({
      id: ACTION_IDS.note_update_save_path,
      label: "Update Save Note Path",
      execute: (path: unknown) => {
        stores.ui.save_note_dialog.new_path = as_note_path(String(path));
        stores.ui.save_note_dialog.show_overwrite_confirm = false;
      },
    });

    registry.register({
      id: ACTION_IDS.note_update_save_folder,
      label: "Update Save Note Folder",
      execute: (folder: unknown) => {
        const folder_str = String(folder ?? "");
        stores.ui.save_note_dialog.folder_path = folder_str;
        const current_path = stores.ui.save_note_dialog.new_path;
        const filename = current_path
          ? filename_from_path(String(current_path))
          : "Untitled.md";
        stores.ui.save_note_dialog.new_path = build_full_path(
          folder_str,
          filename,
        );
        stores.ui.save_note_dialog.show_overwrite_confirm = false;
      },
    });

    registry.register({
      id: ACTION_IDS.note_confirm_save,
      label: "Confirm Save Note",
      execute: async () => {
        if (!stores.ui.save_note_dialog.open) {
          await save_shown_note();
          return;
        }

        const previous_path = stores.editor.open_note?.meta.path ?? null;
        const source = stores.ui.save_note_dialog.source;
        const path = stores.ui.save_note_dialog.new_path;
        if (!path) {
          return;
        }

        stores.ui.save_note_dialog.is_checking_existence = true;
        const result = await services.note.save_note(path, false);
        stores.ui.save_note_dialog.is_checking_existence = false;

        if (result.status === "conflict") {
          stores.ui.save_note_dialog.show_overwrite_confirm = true;
          return;
        }

        if (result.status === "saved") {
          await finalize_saved_note({
            previous_path,
            saved_path: result.saved_path,
            source,
          });
        }
      },
    });

    registry.register({
      id: ACTION_IDS.note_confirm_save_overwrite,
      label: "Confirm Save Note Overwrite",
      execute: async () => {
        const previous_path = stores.editor.open_note?.meta.path ?? null;
        const source = stores.ui.save_note_dialog.source;
        const path = stores.ui.save_note_dialog.new_path;
        if (!path) {
          return;
        }

        const result = await services.note.save_note(path, true);
        if (result.status === "saved") {
          await finalize_saved_note({
            previous_path,
            saved_path: result.saved_path,
            source,
          });
        }
      },
    });

    registry.register({
      id: ACTION_IDS.note_retry_save,
      label: "Retry Save Note",
      execute: async () => {
        const previous_path = stores.editor.open_note?.meta.path ?? null;
        const source = stores.ui.save_note_dialog.source;
        const path = stores.ui.save_note_dialog.open
          ? stores.ui.save_note_dialog.new_path
          : null;
        const result = await services.note.save_note(path, true);
        if (result.status === "saved" && stores.ui.save_note_dialog.open) {
          await finalize_saved_note({
            previous_path,
            saved_path: result.saved_path,
            source,
          });
        }
      },
    });

    registry.register({
      id: ACTION_IDS.note_cancel_save,
      label: "Cancel Save Note",
      execute: () => {
        if (stores.ui.save_note_dialog.source === "tab_close") {
          clear_pending_tab_close();
        }
        close_save_dialog(input);
        services.note.reset_save_operation();
      },
    });
  }

  function register_star_actions() {
    registry.register({
      id: ACTION_IDS.note_toggle_star,
      label: "Toggle Star",
      execute: (note: unknown) => {
        const note_path = parse_note_star_path(note);
        if (!note_path) {
          return;
        }
        stores.notes.toggle_star_path(note_path);
      },
    });
  }

  register_open_actions();
  register_image_actions();
  register_delete_actions();
  register_trash_actions(input);
  register_rename_actions();
  register_save_actions();
  register_star_actions();

  registry.register({
    id: ACTION_IDS.note_add_frontmatter,
    label: "Add Frontmatter",
    execute: () => {
      const open_note = stores.editor.open_note;
      if (!open_note) return;

      const markdown = services.editor.get_live_markdown() ?? "";
      if (find_frontmatter_span(markdown)) {
        toast.info("Note already has frontmatter");
        return;
      }

      const title = open_note.meta.title;
      const date_created_iso = local_date_key(
        new Date(open_note.meta.mtime_ms),
      );
      const new_markdown = inject_initial_frontmatter(
        markdown,
        title,
        date_created_iso,
      );

      services.editor.replace_markdown_undoable(new_markdown);
    },
  });
}
