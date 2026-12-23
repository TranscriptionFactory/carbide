import type { LocalOutlink } from "$lib/features/links/types/link";
import { decode_href } from "$lib/shared/utils/decode_href";

export function outlink_open_payload(
  { target, source }: LocalOutlink,
  base_note_path: string,
) {
  return {
    raw_path: source === "markdown" ? decode_href(target) : target,
    base_note_path,
    source,
  };
}
