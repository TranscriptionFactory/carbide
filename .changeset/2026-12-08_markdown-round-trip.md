---
"carbide": patch
---

Opening a note with a wikilink no longer marks it as edited. Windows line endings no longer cause the editor to drop the first character of the next line.

Saving a note preserves wikilink aliases in tables, empty inline HTML tags, formatting around inline math, and numbered lists that start at zero. Text inside an unsupported formatting mark is kept even when the mark itself cannot be saved. Details summaries no longer gain backslashes on each save, and the opening tag keeps attributes such as `class` and `name`.
