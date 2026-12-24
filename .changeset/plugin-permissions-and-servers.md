---
"carbide": patch
---

Security: a plugin that calls Carbide's note tools now also needs the file permission for that tool. Before, `mcp:access` alone let it read and change notes. When you disable, remove or reload a plugin, its background server now stops. A plugin's AI call shows in the runs list with the name of the plugin, and you can stop it. Calls to a plugin's server no longer end after 5 seconds: a tool call has 2 minutes. `carbide.mcp.registerTool` is removed, because a tool registered with it could never run.
