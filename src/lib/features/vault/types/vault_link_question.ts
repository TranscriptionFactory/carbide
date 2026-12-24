export type VaultLink = { path: string; target: string };

export type VaultLinkQuestion = {
  vault_id: string;
  vault_path: string;
  links_hash: string;
  links: VaultLink[];
};
