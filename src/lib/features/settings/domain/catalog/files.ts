import type {
  DailyNoteSubfolderFormat,
  DocumentEpubFlow,
  DocumentImageBackground,
  DocumentPdfScrollMode,
  DocumentPdfZoomMode,
} from "$lib/shared/types/editor_settings";
import {
  numeric_options,
  select,
  slider,
  slot,
  text,
  toggle,
  type SettingEntry,
  type SettingOption,
} from "$lib/features/settings/domain/settings_schema";

const DAILY_NOTE_SUBFOLDER_OPTIONS: SettingOption<DailyNoteSubfolderFormat>[] =
  [
    { value: "none", label: "No Subfolders" },
    { value: "year", label: "By Year" },
    { value: "year_month", label: "By Year and Month" },
  ];

const PDF_ZOOM_OPTIONS: SettingOption<DocumentPdfZoomMode>[] = [
  { value: "actual_size", label: "Actual Size" },
  { value: "fit_width", label: "Fit Width" },
];

const PDF_SCROLL_MODE_OPTIONS: SettingOption<DocumentPdfScrollMode>[] = [
  { value: "continuous", label: "Continuous" },
  { value: "paginated", label: "Paginated" },
];

const IMAGE_BACKGROUND_OPTIONS: SettingOption<DocumentImageBackground>[] = [
  { value: "checkerboard", label: "Checkerboard" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const DOCUMENT_CACHE_LIMIT_OPTIONS = numeric_options(
  [1, 2, 3, 5, 8],
  (n) => `${String(n)} documents`,
);

const EPUB_FLOW_OPTIONS: SettingOption<DocumentEpubFlow>[] = [
  { value: "scrolled", label: "Scrolled" },
  { value: "paginated", label: "Paginated" },
];

const EPUB_COLUMN_OPTIONS = numeric_options([1, 2], (n) =>
  n === 1 ? "Single" : "Double",
);

export const FILES_SETTINGS: SettingEntry[] = [
  text("default_note_name_template", {
    section: "New notes",
    label: "Default Note Name",
    description:
      "Template using strftime tokens: %Y (year), %m (month), %d (day), %H (hour), %M (minute), %S (second). Leave empty for Untitled-N.",
    keywords: [
      "name",
      "template",
      "date",
      "daily",
      "zettelkasten",
      "strftime",
      "default",
      "naming",
    ],
    placeholder: "e.g. %Y-%m-%d",
    resettable: true,
  }),
  text("daily_notes_folder", {
    section: "Daily notes",
    label: "Daily Notes Folder",
    description: "Vault-relative folder where daily notes are stored",
    keywords: [
      "daily",
      "journal",
      "diary",
      "folder",
      "path",
      "notes",
      "obsidian",
    ],
    placeholder: "e.g. Journal",
    resettable: true,
  }),
  text("daily_note_name_format", {
    section: "Daily notes",
    label: "Daily Note Name Format",
    description:
      "Template using strftime tokens: %Y (year), %m (month), %d (day)",
    keywords: [
      "daily",
      "name",
      "format",
      "strftime",
      "date",
      "journal",
      "template",
    ],
    placeholder: "e.g. %Y-%m-%d",
    resettable: true,
  }),
  text("attachment_folder", {
    section: "New notes",
    label: "Attachment Folder",
    description: "Folder name for storing pasted images and attachments",
    keywords: [
      "assets",
      "images",
      "attachments",
      "folder",
      "path",
      "upload",
      "paste",
    ],
    placeholder: ".assets",
  }),
  slot("ignored_folders", {
    key: "ignored_folders",
    section: "Vault contents",
    label: "Ignored Folders",
    description:
      "One vault-relative folder per line. These are combined with .vaultignore and .gitignore.",
    keywords: [
      "ignore",
      "ignored",
      "vaultignore",
      "gitignore",
      "folder",
      "exclude",
      "skip",
    ],
  }),
  toggle("show_hidden_files", {
    section: "Vault contents",
    label: "Show Hidden Files",
    description: "Show dot-prefixed files and folders in the file tree",
    keywords: [
      "hidden",
      "dot",
      "dotfiles",
      "dotfolders",
      "invisible",
      "show",
      "hide",
    ],
  }),
  select("document_pdf_default_zoom", {
    section: "PDF viewer",
    label: "PDF Default Zoom",
    description: "Initial zoom mode when opening PDFs",
    keywords: ["pdf", "zoom", "fit width", "documents", "viewer"],
    options: PDF_ZOOM_OPTIONS,
    resettable: true,
  }),
  select("document_pdf_scroll_mode", {
    section: "PDF viewer",
    label: "PDF Scroll Mode",
    description: "Continuous scrolling or single-page navigation",
    keywords: [
      "pdf",
      "scroll",
      "continuous",
      "paginated",
      "page",
      "documents",
      "viewer",
    ],
    options: PDF_SCROLL_MODE_OPTIONS,
    resettable: true,
  }),
  toggle("document_code_wrap", {
    section: "Other viewers",
    label: "Wrap Code and Text Files",
    description: "Wrap long lines in code and plain-text viewers",
    keywords: ["documents", "viewer", "code", "text", "wrap", "line wrap"],
  }),
  select("document_image_background", {
    section: "Other viewers",
    label: "Image Background",
    description: "Background style behind images in the document viewer",
    keywords: ["documents", "image", "background", "checkerboard", "viewer"],
    options: IMAGE_BACKGROUND_OPTIONS,
    resettable: true,
    width: "w-36",
  }),
  select("document_inactive_cache_limit", {
    section: "Other viewers",
    label: "Inactive Document Cache",
    description: "How many inactive documents keep their payload cached",
    keywords: ["documents", "cache", "inactive", "performance", "memory"],
    options: DOCUMENT_CACHE_LIMIT_OPTIONS,
    resettable: true,
    width: "w-36",
  }),
  select("document_epub_flow", {
    section: "EPUB reader",
    label: "EPUB Reading Mode",
    description: "Continuous scrolling or paginated page-turning",
    keywords: [
      "epub",
      "ebook",
      "reading",
      "mode",
      "scrolled",
      "paginated",
      "flow",
    ],
    options: EPUB_FLOW_OPTIONS,
    resettable: true,
  }),
  select("document_epub_max_column_count", {
    section: "EPUB reader",
    label: "EPUB Columns",
    description: "Single or double pages when paginated (wide windows)",
    keywords: ["epub", "ebook", "columns", "single", "double", "spread"],
    options: EPUB_COLUMN_OPTIONS,
    resettable: true,
    enabled_when: (settings) => settings.document_epub_flow !== "scrolled",
    disabled_hint: "Columns apply in Paginated reading mode only.",
  }),
  slider("document_epub_max_inline_size", {
    section: "EPUB reader",
    label: "EPUB Text Width",
    description: "Maximum width of a text column",
    keywords: ["epub", "ebook", "text", "width", "line", "length"],
    min: 480,
    max: 1200,
    step: 20,
    resettable: true,
    unit: "px",
  }),
  slider("document_epub_font_scale", {
    section: "EPUB reader",
    label: "EPUB Font Size",
    description: "Scales the book's text relative to its default",
    keywords: ["epub", "ebook", "font", "size", "scale", "zoom"],
    min: 70,
    max: 200,
    step: 5,
    resettable: true,
    unit: "%",
  }),
  slider("document_epub_line_height", {
    section: "EPUB reader",
    label: "EPUB Line Spacing",
    description: "Line height multiplier for body text",
    keywords: ["epub", "ebook", "line", "spacing", "height"],
    min: 1.2,
    max: 2.2,
    step: 0.1,
    resettable: true,
    decimals: 1,
  }),
  select("daily_note_subfolder_format", {
    section: "Daily notes",
    label: "Daily Note Subfolder",
    description:
      "How to organize daily notes: flat, by year, or by year and month",
    keywords: [
      "daily",
      "notes",
      "subfolder",
      "folder",
      "year",
      "month",
      "flat",
      "organize",
    ],
    options: DAILY_NOTE_SUBFOLDER_OPTIONS,
    width: "w-40",
    resettable: true,
  }),
];
