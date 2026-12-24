---
"carbide": patch
---

"Finish pull" now keeps an edit that you staged in a terminal: a merge takes it into its commit, and a rebase leaves it on disk. In a diff of more than one file, the header of the next file no longer shows as text of the file before it, and `carbide git diff` prints the name of each file. An error in Source Control no longer starts with the name of an internal command.
