import type { Proposal } from "$lib/features/assistant/types/proposal";

export function describe_stale_proposal(
  proposal: Pick<Proposal, "target" | "stale_reason">,
): string {
  const is_note = proposal.target.kind === "note";
  switch (proposal.stale_reason) {
    case "missing":
      return is_note
        ? "The note is missing or was moved, so nothing was applied."
        : "The document is not open, so nothing was applied. Open it, then try again.";
    case "unsaved":
      return "The note has unsaved text, so nothing was applied. Save the note, then try again.";
    default:
      return `The ${is_note ? "note" : "document"} changed after the draft was made, so nothing was applied.`;
  }
}
