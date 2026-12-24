---
"carbide": patch
---

Files that a shell command changed during an agent turn are now named after the turn, and a turn that the agent ended early says why. An edit to a note that the agent also renamed can now be reviewed, accepted and reverted, with its links correct. Before, it stayed on disk without review. Two agent runs in one vault no longer run at the same time: the second one waits and says so. Your unsaved text in a note that the agent also edited stays, with no false conflict. After an app restart, a new turn no longer blocks "Revert" because it has the same number as an old one.
