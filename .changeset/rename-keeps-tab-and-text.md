---
"carbide": patch
---

The tab of a note now stays open when you rename or move the note. Before, the tab closed and the editor showed "No note open". This also applies when an agent or the `carbide` CLI renames an open note, and the tab of a PDF or a board gets its new path when its folder moves. A save during a rename now goes to the new path. Before, Ctrl+S in that time could write nothing and say nothing; a save that fails now shows "Couldn't save" with the cause. An embed of the renamed note now shows its text and not "Note not found".
