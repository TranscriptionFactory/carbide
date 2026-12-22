---
"carbide": patch
---

"Always allow" for an agent tool now covers only what its menu item states: one exact shell command with its arguments, one tool in one folder, or one web host, always in one vault. Before, allowing one shell command allowed every shell command in every vault. Earlier grants have no scope and are ignored. A tool of unknown kind now asks. So does every shell command and every web search, whatever the agent calls it. With auto-approve off, each web request and each read outside the vault asks as well. A path counts as inside the vault by its real location, so a link that leads outside the vault asks. A tool call that names no vault now acts on the vault of its chat.
