---
"carbide": patch
---

Stop now reaches a Claude Code or Codex agent in the middle of a turn. The agent is cancelled and its open permission prompts are answered. An agent that does not stop within 10 seconds is ended. An agent that fails to start now shows an error instead of a spinner that never ends. A long turn is no longer cut off by the idle-session cleanup, and a second permission prompt in one turn is no longer missed.
