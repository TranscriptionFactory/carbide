---
"carbide": patch
---

Undo Delete no longer gets stuck when a note or folder now exists at the original path: the item is restored next to it under a numbered name (for example `alpha-2`), and the toast names it. Any other restore failure is reported once and drops that item from the undo history, so the next Undo reaches the previous delete; the file stays in the trash for seven days.
