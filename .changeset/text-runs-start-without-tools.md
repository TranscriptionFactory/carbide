---
"carbide": patch
---

Ask, Edit and inline runs through pi and opencode can no longer edit files or run shell commands. Any program named `pi` starts with `--no-tools`, and opencode starts with every tool denied and without the vault's own opencode config. The same applies to the IWE transforms (Rewrite, Summarize, Expand). opencode text runs therefore no longer read the vault's `AGENTS.md`. Ollama runs now hide the model's reasoning (`--hidethinking`), so it no longer lands in the note as answer text.
