import type { KeywordOnlyReason } from "$lib/shared/types/search";

export const KEYWORD_ONLY_CAUSES: Record<KeywordOnlyReason, string> = {
  model_loading: "The search model is still loading.",
  embeddings_disabled: "Embeddings are off.",
  model_failed: "The search model did not load.",
};

export function keyword_only_notice(reason: KeywordOnlyReason): string {
  return `Answered from keyword matches. ${KEYWORD_ONLY_CAUSES[reason]}`;
}
