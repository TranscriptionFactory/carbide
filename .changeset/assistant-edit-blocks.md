---
"carbide": patch
---

Assistant **Edit** asks the model for search/replace edits instead of a rewrite of the whole note: with Codex, a two-sentence change to a 16 KB note now takes about 8 s instead of 78 s. Proposals keep the note's final newline. Every AI text run now stops at the Execution Timeout setting. That includes inline AI, generated chat titles, and API providers such as LM Studio and llama.cpp, which previously ignored it. A timeout is reported as a timeout and names the limit, not as "could not reach its backend". Codex text runs now use a read-only sandbox and stay out of Codex's session history. Error details from a failed CLI run no longer contain the echoed note.
