---
"carbide": patch
---

Security: a vault can no longer use links to make Carbide write over files outside the vault. Before, a vault from another person could contain links that made a note save, or the start of the Markdown language server, replace a file elsewhere on your computer. Carbide now refuses these config files with a message or a log line, and it saves each note through a new temporary file. An edit from the language server that leaves the vault is refused in full. A `.iwe` folder that links to a place outside the vault no longer starts IWE.
