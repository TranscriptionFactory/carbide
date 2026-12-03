---
"carbide": patch
---

Fix LaTeX equations rendering with fallback glyphs in PDF, HTML, and EPUB exports by embedding every KaTeX font as a data URI regardless of how the bundler names the font files, and by no longer caching a failed font load.
