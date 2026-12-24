---
"carbide": minor
---

The new command "Recently Deleted" lists what you deleted in the last 7 days, with Restore and "Delete for good". A restore never replaces a file that exists. When an agent, an MCP client or the `carbide` CLI replaces or edits text in a note, Carbide now keeps a copy of the old text in the trash for 7 days, below "Earlier versions" in the same dialog. A tool can also send the time of the version that it read, and Carbide then refuses the change if the note is newer. Changes by the editor, the task list and the agent tools to one note now run one after the other; before, two at the same time could lose one change. A deleted saved view or saved query now goes to the trash and has Undo; before, one click removed it for good.
