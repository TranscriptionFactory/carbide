---
"carbide": patch
---

Escaped square brackets keep their backslash when a note is saved. `\[ ]` and `\[x]` at the start of a list item stay text instead of becoming a task, and `\[-]` and `\[/]` are no longer read as an in-progress task. `\[label]: text` stays a paragraph instead of becoming a link definition, and `\[label]` stays text when the note defines that label. Real tasks, links and references are written as before.
