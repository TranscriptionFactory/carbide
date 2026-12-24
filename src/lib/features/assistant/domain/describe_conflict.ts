import type { Proposal } from "$lib/features/assistant/types/proposal";

// A conflict holds character offsets, which mean nothing to a reader. A span
// that covers the whole text names no place.
export function describe_conflict(
  proposal: Pick<Proposal, "target" | "conflict" | "base_content">,
): string {
  const { conflict, base_content: base, target } = proposal;
  if (!conflict) return "";
  const names_a_place =
    base !== undefined && (conflict.start > 0 || conflict.end < base.length);
  const place = names_a_place
    ? ` near line ${String(base.slice(0, conflict.start).split("\n").length)}`
    : "";
  return `The ${target.kind} changed${place}. ${conflict.reason}`;
}
