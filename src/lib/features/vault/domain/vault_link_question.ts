import type { VaultLinkQuestion } from "$lib/features/vault/types/vault_link_question";

const LINKS_NOT_APPROVED = "vault:carbide_links_not_approved:";

export function parse_vault_link_question(
  message: string,
): VaultLinkQuestion | null {
  if (!message.startsWith(LINKS_NOT_APPROVED)) return null;
  return JSON.parse(
    message.slice(LINKS_NOT_APPROVED.length),
  ) as VaultLinkQuestion;
}
