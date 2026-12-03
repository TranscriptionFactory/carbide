import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import type { TagService } from "./tag_service";
import type { TagStore } from "../state/tag_store.svelte";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";

export function register_tag_actions(
  registry: ActionRegistry,
  tag_service: TagService,
  tag_store: TagStore,
  ui_store: UIStore,
) {
  registry.register({
    id: ACTION_IDS.tags_refresh,
    label: "Refresh Tags",
    execute: async () => {
      await tag_service.refresh_tags();
    },
  });

  registry.register({
    id: ACTION_IDS.tags_select,
    label: "Select Tag",
    execute: async (tag: unknown) => {
      if (tag === null || tag === undefined) {
        tag_service.deselect_tag();
        return;
      }
      if (typeof tag !== "string") return;
      await tag_service.select_tag(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_select_prefix,
    label: "Select Tag (with descendants)",
    execute: async (tag: unknown) => {
      if (tag === null || tag === undefined) {
        tag_service.deselect_tag();
        return;
      }
      if (typeof tag !== "string") return;
      await tag_service.select_tag_prefix(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_set_color,
    label: "Set Tag Color",
    execute: async (tag: unknown, color: unknown) => {
      if (typeof tag !== "string" || typeof color !== "string") return;
      await tag_service.set_tag_color(tag, color);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_clear_color,
    label: "Clear Tag Color",
    execute: async (tag: unknown) => {
      if (typeof tag !== "string") return;
      await tag_service.clear_tag_color(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_promote,
    label: "Promote to Tag",
    execute: async (tag: unknown) => {
      if (typeof tag !== "string") return;
      await tag_service.promote(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_demote,
    label: "Demote to Candidate",
    execute: async (tag: unknown) => {
      if (typeof tag !== "string") return;
      await tag_service.demote(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_promote_all,
    label: "Promote All Candidate Tags",
    execute: async () => {
      await tag_service.promote_all_candidates();
    },
  });

  registry.register({
    id: ACTION_IDS.tags_toggle_expanded,
    label: "Toggle Tag Expanded",
    execute: (tag: unknown) => {
      if (typeof tag !== "string") return;
      tag_store.toggle_expanded(tag);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_open_note,
    label: "Open Note from Tags",
    execute: async (note_path: unknown) => {
      await registry.execute(ACTION_IDS.note_open, note_path);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_set_search_query,
    label: "Set Tags Search Query",
    execute: (query: unknown) => {
      if (typeof query !== "string") return;
      tag_store.set_search_query(query);
    },
  });

  registry.register({
    id: ACTION_IDS.tags_toggle_panel,
    label: "Toggle Tags Panel",
    execute: () => {
      ui_store.toggle_view(SIDEBAR_VIEWS.tags);
    },
  });
}
