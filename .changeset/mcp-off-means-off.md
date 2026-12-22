---
"carbide": patch
---

With "Enable MCP Server" off, external MCP clients and the `carbide mcp` proxy are refused with a message that names the setting. In-app agents and a shared board keep working. A port that is in use now shows as "failed" with the cause. The stdio proxy answers with an error when the app is not running. A slow tool or plugin server no longer blocks other calls or the app exit.
