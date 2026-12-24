---
"carbide": patch
---

A rename or a move now updates each common form of link to the note: `[[name]]`, embeds, relative Markdown links, links with a title, links in tables, and reference definitions. Before, many of these kept the old name, and a move of a folder that was closed in the tree updated no link at all. Links in inline code are no longer changed, and text in open notes stays as you typed it. Boards follow too, also for a rename by an agent or the CLI. The message counts the changed notes and names a note that could not be updated. Links in frontmatter are not updated.
