---
"carbide": patch
---

"Always allow" for an agent tool now covers only what its menu item states: one exact shell command, one tool in one folder, or one web host, always in one vault. Before, allowing one shell command allowed every shell command in every vault. Earlier grants have no scope and are ignored. A tool of unknown kind now asks. With auto-approve off, each web request and each read outside the vault asks as well.
