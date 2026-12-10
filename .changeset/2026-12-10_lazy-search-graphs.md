---
"carbide": patch
---

Opening a vault and searching by keyword no longer load semantic search graphs. The omnibar uses keyword search by default; you can still enable semantic note search in settings. Passage search loads its graph on demand and releases it after idle.

If Carbide cannot read note metadata during embedding cleanup, it reports the failure and keeps existing note and passage embeddings instead of treating the vault as empty.
