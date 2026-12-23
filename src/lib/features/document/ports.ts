import type { EpubInput } from "$lib/shared/types/epub";
import type { PdfPageDimensions } from "$lib/shared/types/pdf_export";

export interface DocumentPort {
  read_file(
    vault_id: string,
    relative_path: string,
    force?: boolean,
  ): Promise<string>;
  write_file(
    vault_id: string,
    relative_path: string,
    content: string,
    expected_content?: string,
    create_only?: boolean,
  ): Promise<void>;
  delete_file(vault_id: string, relative_path: string): Promise<void>;
  resolve_asset_url(vault_id: string, file_path: string): string;
  open_buffer(
    id: string,
    vault_id: string,
    relative_path: string,
  ): Promise<number>;
  read_buffer_window(
    id: string,
    start_line: number,
    end_line: number,
  ): Promise<string>;
  close_buffer(id: string): Promise<void>;
}

export type DocumentFindOptions = {
  case_sensitive: boolean;
  whole_word: boolean;
  scope?: "document" | "selection";
  range?: { from: number; to: number };
};

export type DocumentFindResult = {
  match_count: number;
  selected_index: number;
};

export interface DocumentEditorController {
  get_selection_range(): { from: number; to: number; text: string } | null;
  update_find_state(
    query: string,
    selected_index: number,
    options: DocumentFindOptions,
    on_matches_change?: (update: {
      match_count: number;
      selected_index: number;
      range: { from: number; to: number } | null;
    }) => void,
  ): number;
  replace_at_match(
    match_index: number,
    replacement: string,
  ): DocumentFindResult;
  replace_all_matches(replacement: string): DocumentFindResult;
}

export type NoteExportFormat = "pdf" | "html" | "epub";

export interface NoteExportPort {
  pick_save_path(
    default_name: string,
    format: NoteExportFormat,
  ): Promise<string | null>;
  export_html_to_pdf(
    html: string,
    save_path: string,
    page: PdfPageDimensions,
  ): Promise<void>;
  write_html(html: string, save_path: string): Promise<void>;
  write_epub(
    vault_id: string,
    input: EpubInput,
    save_path: string,
  ): Promise<void>;
}

export type TrustLevel = "safe" | "live" | "live+net";
export type TrustScope = "file" | "folder";

export type TrustEntry = {
  path: string;
  scope: TrustScope;
  level: TrustLevel;
};

export interface ReadingPositionPort {
  get(vault_id: string, path: string): Promise<string | null>;
  set(vault_id: string, path: string, cfi: string): Promise<void>;
}

export interface TrustedHtmlPort {
  get_level(vault_id: string, file_path: string): Promise<TrustLevel>;
  list(vault_id: string): Promise<TrustEntry[]>;
  grant(
    vault_id: string,
    path: string,
    scope: TrustScope,
    level: TrustLevel,
  ): Promise<void>;
  revoke(vault_id: string, path: string, scope: TrustScope): Promise<void>;
  parent_folder(file_path: string): Promise<string>;
}
