---
"carbide": patch
---

Changes to one note from MCP clients, the `carbide` CLI, plugins and the agent now run one after the other. Before, two changes at the same time could lose one. The MCP frontmatter tool now writes the local day as `date_created`.
