---
"carbide": patch
---

A note open in both split panes is now one document. Typing in either pane shows up in the other at once, and each pane keeps its own cursor and scroll position. Saving from either pane writes the same content, so one pane can no longer overwrite the other's edits. Source mode in one pane and the visual editor in the other stay in step, and undo in a pane reverts only that pane's own edits.
