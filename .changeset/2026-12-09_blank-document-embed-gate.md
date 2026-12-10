---
"carbide": patch
---

Carbide no longer loads the embedding model at every launch because of a document with no extractable text. A scanned PDF, or any file whose text is only whitespace, was planned for embedding at each start and then skipped, so the model loaded for nothing and the file stayed counted as pending work. Such a file is now counted as skipped, and an up-to-date vault opens without loading the model.
