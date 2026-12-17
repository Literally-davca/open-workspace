# Native editors vs. Collabora / Craft, and file conversion

Open Workspace has three editing layers for office files:

1. **Native editors** (Docs/Sheets/Slides) — always available, realtime
   co-editing, comments/suggestions, AI panel.
2. **Collabora Online** via WOPI (`COLLABORA_URL` + strong `WOPI_SECRET`,
   fail-closed) — full LibreOffice fidelity for `.docx`/`.xlsx`/`.pptx`/ODF.
3. **Craft WASM apps** (`storytold/*craft`, bundles served from
   `/craft-bundles/<app>/`) — WordCraft/GridCraft/DeckCraft for office files,
   plus OpenPDF, FigCraft, PhotoCraft, VectorCraft and DesignCraft, which
   have no native equivalent and stay Craft-only.

## Audit: what the external editors offered that native lacked

Reasonable gaps were closed in the native editors; the rest stays external
on purpose (full OOXML fidelity, PDF annotation/signing, layered raster or
vector editing, interface prototyping and print layout are not sensible to
reimplement natively).

### Docs (vs. Collabora Writer / WordCraft)

Already native: styles/headings, fonts, highlight/text colour, alignment,
lists, tables, links, code blocks, find & replace, outline, word count,
comments/@mentions, suggesting mode, version history, DOCX/HTML/Markdown/PDF
export, linked Sheets charts, AI writing tools.

Added: insert image (URL or upload), superscript/subscript, page break,
generated table of contents, footnotes, checklist, table row/column
insert/delete and delete table.

Still external: headers/footers with page numbers, multi-column sections,
mail merge, bibliography, exact `.docx` round-trip fidelity.

### Sheets (vs. Collabora Calc / GridCraft)

Already native (Univer): formulas, charts, pivot tables, merge, wrap,
gridlines, XLSX/CSV export, Sheets AI (`=AI()`, Smart Fill, generation).

Added to the menus (verified Univer command ids): freeze first row/column,
unfreeze, strikethrough, superscript/subscript, insert row below / column
right, duplicate sheet, delete row/column, paste values only.

Still external: macros, exact `.xlsx` round-trip fidelity, print areas and
page setup beyond the browser print dialog.

### Slides (vs. Collabora Impress / DeckCraft)

Already native: themes/layouts, shapes (move/resize/recolour), transitions,
element animations, speaker notes, presenter mode, linked charts, PPTX export.

Added: duplicate shape, bring forward / send backward (z-order), shape
rotation (persisted, exported to PPTX as `rot`), handout export
(Markdown with titles, body and speaker notes).

Still external: freeform paths, shape text, master-slide editing, exact
`.pptx` round-trip fidelity.

### Creative Craft apps

OpenPDF (annotate/sign), FigCraft (prototyping), PhotoCraft (layered raster),
VectorCraft (vector paths) and DesignCraft (print layout) remain Craft-only.
Basic image edits (resize, rotate, grayscale, format change) are available
natively through Drive conversion below.

## File conversion in Drive

**More actions → Convert…** on a Drive file. Inspired by
[VERT](https://github.com/VERT-sh/VERT), which is licensed AGPL-3.0 — the
same licence as Open Workspace, so integration with attribution would be
permitted. No VERT code is copied (it is a Svelte app with WASM converters);
the implementation here is original, on browser primitives, with attribution
in `NOTICE`.

Local conversions (file never leaves the browser):

- Images (`png/jpg/webp/gif/bmp/avif/svg` → `png/jpg/webp`, raster → SVG
  wrapper) with quality, max dimension, rotation and grayscale.
- Audio (`mp3/ogg/m4a/flac/opus/wav/...` → WAV PCM16) with resampling and
  mono mixdown, decoded with WebAudio.
- Video → poster frame (`png/jpg`).
- Text/data: CSV/TSV → JSON/Markdown/HTML/text, JSON → CSV,
  Markdown → HTML/text, HTML → Markdown/text, plain text → HTML/Markdown.

Server conversion (existing Gotenberg route, `/api/drive/convert`):
office documents and text formats → PDF. This needs `GOTENBERG_URL` and the
`converter` feature; everything else works without any server setup.

Not covered: video transcoding (VERT uses a separate `vertd` daemon,
GPL-3.0), PDF editing, archive formats, and lossy audio encoding
(MP3/Opus) — browsers have no built-in encoder for those.
