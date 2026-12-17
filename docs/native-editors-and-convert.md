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

- Images (`png/jpg/webp/gif/bmp/avif/svg/ico/tiff/ppm/pgm/pbm/pnm/tga`,
  HEIC where the browser decodes it) → `png/jpg/webp/avif/bmp/gif/ico/ppm/
  pgm/pbm/tga` and raster → SVG wrapper, with quality, max dimension,
  rotation and grayscale. AVIF encoding depends on the browser (none of the
  major ones encode AVIF via canvas yet; the error says so instead of saving
  a misnamed PNG). GIF output is a single frame, 256 colours.
- Audio (`mp3/ogg/m4a/aac/flac/opus/wav/wma/aiff/amr/...`) → `mp3/m4a/ogg/
  opus/flac/aac/wav` via the single-thread FFmpeg WebAssembly core
  (`@ffmpeg/core`, GPL-2.0-or-later, ~31 MB downloaded once from this
  instance, no COOP/COEP needed), with resampling and mono mixdown.
  WAV output uses WebAudio first so the engine is not downloaded for it.
- Video (`mp4/webm/mov/mkv/avi/flv/wmv/mpg/ts/3gp/ogv/...`) → `mp4/webm/
  mkv/mov`, short GIF (first 15 s), audio extraction (`mp3/wav`) and poster
  frame (`png/jpg`), also via FFmpeg WASM. Audio/video input is capped at
  200 MB: the whole file and its output live in the 32-bit WASM heap, and
  single-thread encoding is slow (roughly realtime or worse for video), so
  long clips are better converted on a desktop. MIDI is not offered —
  FFmpeg has no MIDI synth.
- Archives: `zip` ↔ `tar`/`tar.gz`, `tar` → `zip`, archive file listing →
  text/JSON, single-file `gz` compress/decompress. Limits: 5000 entries,
  256 MB unpacked; path traversal entries are refused.
- Fonts: `ttf/otf` → `woff` and `woff` → `ttf`. WOFF2 is not offered
  (Chrome has no brotli in CompressionStream and the glyf transform needs a
  real font engine).
- E-books: `epub`/`fb2` → text/HTML/Markdown, `fb2`/text/Markdown/HTML →
  `epub`.
- Text/data: CSV/TSV → JSON/Markdown/HTML/text, JSON → CSV,
  Markdown → HTML/text, HTML → Markdown/text, plain text → HTML/Markdown.
- Documents (Pandoc-like, block model: headings, lists, tables, code,
  quotes, links, bold/italic): Markdown/HTML/text/LaTeX/Org/reStructuredText/
  MediaWiki/Jupyter (`.ipynb`, also → `.py`) → DOCX/ODT/RTF/Markdown/HTML/
  text, and DOCX/ODT/RTF → Markdown/HTML/text plus the other office formats.
  Images, footnotes and page layout are dropped.
- Data: JSON ↔ YAML/TOML/XML/INI (YAML anchors/tags and TOML datetimes are
  out of scope; TOML has no null), CSV/TSV ↔ XLSX/ODS (first sheet, values
  only, no formulas/styles).

Server conversion (existing Gotenberg route, `/api/drive/convert`, accepts a
`target` field): office documents → PDF, and binary formats the browser
cannot read (`.doc/.xls/.ppt/.pptx/.odp`) → PDF/DOCX/ODT/XLSX/ODS/PPTX/ODP/
text/HTML by family, requested via LibreOffice's `convertTo` form field.
This needs `GOTENBERG_URL` and the `converter` feature; everything else
works without any server setup. Note Gotenberg 8's LibreOffice route is
documented as PDF-only (no `convertTo`): against that image non-PDF server
targets fail with an explicit error instead of returning a misnamed PDF,
while the local conversions above cover DOCX/ODT/XLSX/ODS/RTF/text/HTML.

Not covered: camera RAW, PSD and the long tail of ImageMagick formats VERT
reaches through magick-wasm, WOFF2, password-protected archives, and PDF
editing (that is the separate PDF tools page).
