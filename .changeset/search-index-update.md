---
"carbide": patch
---

Search and Ask now find Chinese and Japanese words in the middle of a text. Before, they found them only at the start of a run of characters. For this, Carbide updates the search index of each vault one time, when you first open the vault. If you go back to version 2.51.5 or older, search cannot read the updated index: close Carbide and delete the `.db` files in `~/.carbide/caches/vaults`, and each index is built again. "Rebuild Search Index" in Settings can now also repair a damaged index. A property with no value, such as `status:`, is now in the index too.
