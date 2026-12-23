---
"carbide": patch
---

Source Control now drops the git state of the vault before when you change the vault. A git operation that waited in the queue no longer runs in the vault that opened later. After a git error, the panel shows the error text, Pull and Push work again, and the automatic fetch continues.
