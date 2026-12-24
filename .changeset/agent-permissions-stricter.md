---
"carbide": patch
---

Security: with "Auto-approve" off, an agent now asks in more cases where it could leave the vault or change a file. Before, some searches and reads outside the vault, and some writes that the agent described as a read, ran with no question. An approval now pays for one call with the arguments that you saw, not for each call of the same tool. A plan from Claude Code always waits for your answer, also with "Auto-approve" on. With "Auto-approve" on, a Carbide tool can use only the vault of the chat. You can see more prompts than before.
