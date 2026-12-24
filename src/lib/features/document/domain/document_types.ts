export type { DocumentFileType } from "$lib/features/document/types/document";

import type { DocumentFileType } from "$lib/features/document/types/document";

const SPECIAL_TYPE_MAP: Record<string, DocumentFileType> = {
  ".pdf": "pdf",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".svg": "image",
  ".webp": "image",
  ".html": "html",
  ".htm": "html",
  ".epub": "epub",
  ".csv": "csv",
  ".tsv": "csv",
  ".canvas": "canvas",
  ".excalidraw": "excalidraw",
};

const BINARY_DENYLIST: ReadonlySet<string> = new Set([
  ".docx",
  ".xlsx",
  ".pptx",
  ".zip",
  ".gz",
  ".tar",
  ".7z",
  ".rar",
  ".dmg",
  ".app",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".class",
  ".o",
  ".obj",
]);

const NOTE_EXTENSIONS: ReadonlySet<string> = new Set([".md"]);

export function detect_file_type(filename: string): DocumentFileType | null {
  const dot_index = filename.lastIndexOf(".");
  if (dot_index === -1) return null;
  const ext = filename.slice(dot_index).toLowerCase();

  if (NOTE_EXTENSIONS.has(ext)) return null;
  if (BINARY_DENYLIST.has(ext)) return null;

  const special = SPECIAL_TYPE_MAP[ext];
  if (special) return special;

  return "text";
}

export function is_note_file(filename: string): boolean {
  return NOTE_EXTENSIONS.has(
    filename.slice(filename.lastIndexOf(".")).toLowerCase(),
  );
}

// A name with no extension does not tell the type. The read of the file refuses
// a file that is not text.
export function detect_openable_type(
  filename: string,
): DocumentFileType | null {
  return filename.includes(".") ? detect_file_type(filename) : "text";
}
