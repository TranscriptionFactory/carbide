import type { OpenNoteState } from "$lib/shared/types/editor";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { local_date_key } from "$lib/shared/utils/local_date";
import { format_note_name } from "$lib/features/note/domain/format_note_name";
import { sanitize_note_name } from "$lib/features/note/domain/sanitize_note_name";

const DRAFT_PREFIX = "draft:";
const UNTITLED_PATTERN = /^Untitled(?:-(\d+))?$/;

function next_untitled_title(open_titles: string[]): string {
  let max = 0;

  for (const title of open_titles) {
    const match = title.match(UNTITLED_PATTERN);
    if (!match) continue;
    const value = match[1] ? Number(match[1]) : 1;
    if (value > max) max = value;
  }

  if (max <= 0) {
    return "Untitled-1";
  }

  return `Untitled-${String(max + 1)}`;
}

function create_draft_path(now_ms: number, title: string) {
  return as_note_path(`${DRAFT_PREFIX}${String(now_ms)}:${title}`);
}

export function is_draft_note_path(path: string): boolean {
  return path.startsWith(DRAFT_PREFIX);
}

function next_template_title(base: string, open_titles: string[]): string {
  const titles_set = new Set(open_titles);
  if (!titles_set.has(base)) {
    return base;
  }
  let n = 2;
  while (titles_set.has(`${base}-${String(n)}`)) {
    n += 1;
  }
  return `${base}-${String(n)}`;
}

function file_name_from_title(title: string): string {
  const portable = title.replace(/[\\/:*?"<>|#]/g, "-");
  return without_md_extension(sanitize_note_name(`${portable}.md`));
}

function without_md_extension(name: string): string {
  return name.replace(/\.md$/, "");
}

function next_title(args: {
  open_titles: string[];
  now_ms: number;
  template?: string;
}): string {
  const formatted = args.template
    ? format_note_name(args.template, new Date(args.now_ms))
    : "";
  return formatted
    ? next_template_title(formatted, args.open_titles)
    : next_untitled_title(args.open_titles);
}

function build_initial_frontmatter(title: string, now_ms: number): string {
  const date = local_date_key(new Date(now_ms));
  return `---\ntitle: ${JSON.stringify(title)}\ndate_created: ${date}\n---\n\n`;
}

export function create_untitled_open_note(args: {
  open_titles: string[];
  now_ms: number;
  template?: string;
  folder?: string;
  title?: string;
}): OpenNoteState {
  const typed_title = args.title?.trim();
  const title = typed_title || next_title(args);
  const name = typed_title ? file_name_from_title(typed_title) : title;
  const draft_path = create_draft_path(args.now_ms, name);
  const frontmatter = build_initial_frontmatter(title, args.now_ms);

  return {
    meta: {
      id: draft_path,
      path: draft_path,
      name,
      title,
      blurb: "",
      mtime_ms: args.now_ms,
      ctime_ms: args.now_ms,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(frontmatter),
    buffer_id: `untitled:${String(args.now_ms)}:${title}`,
    is_dirty: true,
    ...(args.folder !== undefined && { draft_folder: args.folder }),
  };
}
