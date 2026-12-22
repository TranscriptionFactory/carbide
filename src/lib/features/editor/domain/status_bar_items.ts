export type StatusBarSide = "left" | "right";

export type StatusBarItemDef = {
  id: string;
  label: string;
  side: StatusBarSide;
};

export const BUILT_IN_STATUS_BAR_ITEMS = [
  { id: "vault", label: "Vault", side: "left" },
  { id: "browse_mode", label: "Browse mode", side: "left" },
  { id: "git", label: "Git status", side: "left" },
  { id: "problems", label: "Problems", side: "left" },
  { id: "git_conflicts", label: "Merge conflicts", side: "left" },
  { id: "note_info", label: "Note details", side: "left" },
  { id: "vim_nav", label: "Vim navigation", side: "left" },
  { id: "html_trust", label: "HTML trust level", side: "left" },
  { id: "assistant", label: "Assistant", side: "left" },
  { id: "cursor", label: "Cursor position", side: "right" },
  { id: "word_count", label: "Word count", side: "right" },
  { id: "editor_mode", label: "Editor mode", side: "right" },
  { id: "split", label: "Split view", side: "right" },
  { id: "width", label: "Note width", side: "right" },
  { id: "line_numbers", label: "Line numbers", side: "right" },
  { id: "zoom", label: "Zoom", side: "right" },
  { id: "saved", label: "Saved time", side: "right" },
  { id: "link_repair", label: "Link repair", side: "right" },
  { id: "indexing", label: "Indexing", side: "right" },
  { id: "embedding", label: "Embedding", side: "right" },
  { id: "theme_mode", label: "Theme toggle", side: "right" },
  { id: "notifications", label: "Notifications", side: "right" },
] as const satisfies readonly StatusBarItemDef[];

export type BuiltInStatusBarItemId =
  (typeof BUILT_IN_STATUS_BAR_ITEMS)[number]["id"];

const PLUGIN_ID_PREFIX = "plugin:";

export function plugin_status_bar_item_id(plugin_item_id: string): string {
  return `${PLUGIN_ID_PREFIX}${plugin_item_id}`;
}

export function status_bar_item_defs(
  plugin_item_ids: readonly string[],
): StatusBarItemDef[] {
  const plugin_defs = plugin_item_ids.map(
    (id): StatusBarItemDef => ({
      id: plugin_status_bar_item_id(id),
      label: id,
      side: "left",
    }),
  );
  const built_in_left = BUILT_IN_STATUS_BAR_ITEMS.filter(
    (def) => def.side === "left",
  );
  const built_in_right = BUILT_IN_STATUS_BAR_ITEMS.filter(
    (def) => def.side === "right",
  );
  return [...built_in_left, ...plugin_defs, ...built_in_right];
}

export type StatusBarItemState = {
  present: ReadonlySet<string>;
  failing: ReadonlySet<string>;
  hidden: readonly string[];
};

export function visible_status_bar_item_ids(
  defs: readonly StatusBarItemDef[],
  side: StatusBarSide,
  { present, failing, hidden }: StatusBarItemState,
): string[] {
  return defs
    .filter((def) => def.side === side && present.has(def.id))
    .filter((def) => failing.has(def.id) || !hidden.includes(def.id))
    .map((def) => def.id);
}

export function toggle_hidden_status_bar_item(
  hidden: readonly string[],
  id: string,
): string[] {
  return hidden.includes(id)
    ? hidden.filter((hidden_id) => hidden_id !== id)
    : [...hidden, id];
}
