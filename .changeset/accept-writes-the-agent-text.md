---
"carbide": patch
---

Accept of an agent edit now writes the exact text of the agent. Before, an edit near the end of a note with no final line end added the line `\ No newline at end of file` to the note. A Windows note also got mixed line endings. `carbide git diff` and the diff view show that marker as a marker.
