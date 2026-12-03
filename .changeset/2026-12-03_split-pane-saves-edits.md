---
"carbide": patch
---

Fix lost edits in the split pane. A note edited in the secondary pane now shows the unsaved dot on its tab, autosaves on the same delay as the main editor, and asks before Cmd+W closes it with unsaved changes. Choosing Save in that prompt writes what you typed in the split pane. Closing the split or opening another note to the side saves the edit, or keeps it in the tab when autosave is off.
