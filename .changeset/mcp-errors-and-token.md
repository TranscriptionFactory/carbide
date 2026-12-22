---
"carbide": patch
---

A failed MCP tool call is now reported to clients as an error (`isError`). Before, clients read it as a success. Regenerate now replaces the MCP token at once: the old token stops working immediately, and the new one works without a restart. Claude Code setup no longer writes the token into the vault's `.mcp.json`. The file refers to `CARBIDE_MCP_TOKEN`, and setup shows the command that sets it.
