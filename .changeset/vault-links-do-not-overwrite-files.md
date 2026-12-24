---
"carbide": patch
---

Security: a note that is itself a link, the lint settings and the Markdown language server can no longer replace a file outside the vault. Before, a vault from another person could contain such links and change a file elsewhere on your computer. An edit from the language server that would change a file outside the vault is refused in full, and a message says why. The language server also can no longer replace a note that exists when it creates or renames a file.
