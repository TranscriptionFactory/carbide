---
"carbide": patch
---

Security: Carbide now asks before it starts IWE with commands that it did not write. Before, a vault could bring its own `.iwe/config.toml`, and IWE started with the commands in it and no question. The dialog shows the commands and the config, Cancel is the default, and Carbide asks again when the config changes. A change of the AI provider now keeps your own IWE commands. IWE also starts when the default AI provider is an API provider; its transforms are off then, and Settings says so.
