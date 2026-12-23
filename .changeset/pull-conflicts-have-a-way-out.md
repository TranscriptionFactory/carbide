---
"carbide": patch
---

A pull that conflicts now shows a Conflicts group in Source Control. Each file has Keep mine, Keep theirs, Open and Mark resolved, and the pull ends with Finish pull or Cancel. Until then, Carbide makes no commit, checkpoint or autocommit. Before, a commit or a sync during the conflict could store the raw conflict markers. Finish pull on a rebase keeps the edits that you made to other notes during the conflict. They stay on disk, outside the replayed commit. Keep mine and Keep theirs ask before they drop unsaved text. An agent turn does not start until the pull ends.
