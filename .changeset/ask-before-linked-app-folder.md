---
"carbide": patch
---

Security: Carbide now asks before it opens a vault whose `.carbide` folder, or an item directly in it, is a link to a place outside the vault. The dialog names each place, and Cancel is the default. Carbide asks one time for each vault, and again if the links change. Before, a vault from another person could make Carbide write its settings there with no question. MCP clients and the `carbide` CLI refuse such a vault until you open it in Carbide one time.
