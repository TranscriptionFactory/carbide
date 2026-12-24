---
"carbide": patch
---

Security: a note save, the lint settings and the Markdown language server no longer follow a link in a vault to replace a file outside it. Before, a vault from another person could contain such links and change a file elsewhere on your computer. An edit from the language server that would change a file outside the vault is refused in full, and a message says why.
