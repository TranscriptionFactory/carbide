---
"carbide": patch
---

Security: the clean-up of old trash items can no longer delete files outside the vault. Before, if the trash folder of a vault was a link to a different folder, Carbide deleted the folders older than 7 days in that folder when the vault opened, with no question. If the trash folder leads out of the vault, Delete now stops with an error that names the path. A delete that stops in the middle now keeps the full copy in the trash and says where it is. Before, that copy was removed, and files could be lost.
