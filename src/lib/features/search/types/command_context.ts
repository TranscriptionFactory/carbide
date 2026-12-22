export type CommandContext = {
  has_open_note: boolean;
  has_open_document?: boolean;
  has_git_repo: boolean;
  has_git_remote: boolean;
  is_split_view: boolean;
  is_read_only: boolean;
  is_pane_split: boolean;
  pane_tab_count: number;
  has_closed_tabs: boolean;
  has_selection: boolean;
  is_canvas_file: boolean;
  is_excalidraw_file: boolean;
  is_html_document: boolean;
  has_source_view: boolean;
  is_editable_document: boolean;
  is_vault_mode: boolean;
};
