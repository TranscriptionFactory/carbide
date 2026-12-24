---
"carbide": patch
---

The built-in agent now stops when the model sends no output for the time in "Execution Timeout". Before, a server that did not answer could block the run with no end. Stop now also ends a run while a tool reads, and the oldest text of a long run is left out before it fills the context of the model. A tool call with invalid arguments is reported to the model and does not run. The agent must read a note in full in the same turn before it can replace the full note. A chat whose provider was removed from Settings now says so, and no longer sends your text to a different provider.
