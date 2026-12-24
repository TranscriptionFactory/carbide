---
"carbide": patch
---

Security: a note that is itself a link, the lint settings and the Markdown language server can no longer replace a file outside the vault. Before, a vault from another person could contain such links and change a file elsewhere on your computer. Carbide now refuses a linked config file of the language server with a message or a log line, and it saves each note through a new temporary file. An edit from the language server that leaves the vault is refused in full. A `.iwe` folder that links to a place outside the vault no longer starts IWE. The language server also can no longer replace a note that exists when it creates or renames a file.
