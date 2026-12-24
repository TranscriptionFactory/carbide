---
"carbide": patch
---

Security: a note save, or the start of the Markdown language server, no longer follows a link in a vault to replace a file outside it. Before, a vault from another person could contain such links and change a file elsewhere on your computer. Carbide now refuses a linked config file of the language server with a message or a log line, and it saves each note through a new temporary file. An edit from the language server that leaves the vault is refused in full. A `.iwe` folder that links to a place outside the vault no longer starts IWE.
