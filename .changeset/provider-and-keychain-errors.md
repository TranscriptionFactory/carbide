---
"carbide": patch
---

Errors from an AI provider now show their cause, for example a wrong model name, a rate limit or a refused key. Before, many of them told you to read a log that did not have the cause. A keychain that does not answer no longer blocks a run: Carbide waits 10 seconds at most and then shows "Keychain unavailable" if the run fails. When you remove a provider and save, Carbide also deletes its API key from the keychain. Settings no longer shows a short key in full. "Test" now works with OpenAI models that refuse a short output limit.
