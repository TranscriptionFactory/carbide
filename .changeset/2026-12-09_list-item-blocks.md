---
"carbide": patch
---

Blocks inside a list item survive repeated saves. An embed, a horizontal rule, a link definition, a `<details>` block or a custom HTML block that follows a paragraph keeps its blank line and is no longer merged into the paragraph. Embeds that follow each other stay embeds, and a paragraph that follows an embed or an HTML block stays a paragraph.

A list item that starts with an embed can be split with Enter, and a task that starts with an embed keeps its checkbox.
