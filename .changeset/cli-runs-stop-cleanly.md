---
"carbide": patch
---

Stop, the timeout and quitting Carbide now end an AI command-line tool together with the processes that it started. Before, they could continue in the background. Stop also works while a run starts, and a tool that ends early shows its own error in place of "Broken pipe". A custom tool that takes the prompt in its arguments no longer waits until the timeout. One invalid character no longer cuts an answer, and a one-shot answer keeps the indentation of its first line.
