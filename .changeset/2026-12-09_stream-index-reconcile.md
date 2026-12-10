---
"carbide": patch
---

Opening an indexed vault no longer loads a second index's worth of embeddings from SQLite at once. Carbide checks one embedding at a time and updates the search graph only where the stored data differs.
