---
"carbide": patch
---

The MCP and agent note tools, and the `carbide` CLI, now refuse a path inside a dot folder (`.git`, `.carbide`, `.claude`). They also refuse a file that is not a Markdown note. `prepend_note` keeps the frontmatter of a note with Windows line endings, and it no longer crashes on a note that ends at the closing `---`.
