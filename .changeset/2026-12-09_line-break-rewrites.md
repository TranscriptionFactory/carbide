---
"carbide": patch
---

Opening or saving a note no longer rewrites its text to mark line breaks. Trailing spaces in frontmatter, code blocks, HTML, comments and link definitions stay as written. A table whose rows end in spaces stays a table, and headings and horizontal rules no longer gain a backslash. Zero-width spaces in your text are kept. Source mode saves trailing spaces as you typed them.

In the visual editor, a line break written as two trailing spaces is still saved as a backslash break once you edit the note. The invisible spacer that the editor adds after a link is no longer written to the file.
