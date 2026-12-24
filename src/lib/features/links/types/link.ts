import type { OrphanLink } from "$lib/shared/types/search";

export type ExternalLink = {
  url: string;
  text: string;
};

export type AttachmentLink = {
  target_path: string;
  display_text: string;
};

// The two kinds find their note by different rules, so a target has no meaning
// without its kind.
export type LocalOutlink = {
  target: string;
  source: "markdown" | "wiki";
};

export type PlannedLink = OrphanLink & LocalOutlink;
