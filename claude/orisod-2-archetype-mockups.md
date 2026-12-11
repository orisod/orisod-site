# Orisod 2.0: archetype, catalog, home and animation mockups (approved 2026-11-15)

Complements `claude/orisod-2-design.md`. That doc's "mockups still missing for canvas, viewer and one-in-several-out" is DONE; this doc is the record. Mockups live in the private Design artifact "Orisod 2.0 maquetas" (desktop 1280 px and mobile 390 px, dark and light).

## Approved examples, one per archetype

- **Canvas: Crop Image.** File name and size, "Choose another image", aspect ratio chips (Free, 1:1, 3:2, 4:3, 16:9), large preview with crop box, handles, thirds grid and live size badge, side panel (width, height, rotate, flip, format JPG/PNG/WebP), "Crop and download", "Reset". Mobile stacks the panel under the preview; chips scroll sideways.
- **One in, several out: PDF to JPG.** File info, then "Resolution" (Standard, High, Maximum) with the hint "High: good for most uses." and a closed "Custom quality" link that opens a JPG quality slider in percent (decided 2026-11-15: presets for the many, slider for those who want control). NO output format selector: the tool name fixes JPG (PNG from a PDF, if ever wanted, would be a separate "PDF to PNG" tool; idea only, not on the roadmap). Then a grid of result cards, "Select all", "Download selected as ZIP", "Start over". Desktop: 4 columns, each card with thumbnail, checkbox, page number, individual download button. Mobile: 3 thumbnails per row, tapping the whole thumbnail selects it (corner mark plus outline, role checkbox labelled "Page N"), page number below, NO per-card download button, sticky bar "Download selected (N)", then "Load 18 more pages" and "Start over". Loss of thumbnail detail is accepted by the owner.
- **Viewer: Compare PDFs.** Both file names, "Change files", view selector (Side by side, Overlay, List), page navigation with "Page X of N" and number of differences, documents A and B (stacked on mobile), legend (Removed in B, Added in B, Changed) distinguished by outline style and not only color, list of differences with "Go to", "Download comparison as PDF", "Start over".

All keep the shared page frame (How it works, Related tools 2x2, Help and details, footer). Only the top frame content changes per archetype.

## Rules

- Touch targets 44 px or more, real buttons and labels, contrast 4.5:1, no emoji, Lucide-style SVG icons. Color never the only signal.
- Mockups show structure; individual tools can differ in detail; pages keep evolving, decisions can be revisited.
- Tools whose name fixes the output (PDF to JPG, HEIC to JPG, PNG to JPG) never offer another output format in the same page.

## Large documents rule (no endless results view)

For one-in-several-out tools (PDF to JPG, Split PDF, Extract Images) and any big result grid; Compare PDFs already shows one page at a time.
1. Blocks: first 24 items on desktop, 18 on mobile (6 rows of 3), then "Show more" / "Load more".
2. Thumbnails render on demand (visible or about to be); others are empty placeholders (same lazy approach as Merge PDF).
3. Selection by range ("Pages 1-10, 15") next to "Select all", using the shared page-range parser (orisodParseRanges, PR #232).
4. ZIP built page by page with progress bar and "Cancel"; above a size threshold (like 300 pages or 50 MB on Remove Blank Pages) a warning, never a hard limit.
5. No inner scroll box inside the page.
New strings (Show more, Load more, Cancel, range label, progress text, range error messages) are provisional until a text audit.

## Multiple output formats (approved idea)

Image tools whose name does not fix the format (Compress Image, Resize Image, converters without a fixed target): default one format; "More formats" reveals checkboxes (JPG, WebP, AVIF, PNG), a warning of how many files will be produced ("3 formats for 2 images makes 6 files"), one result row per file with names following the file name rules, size before and after, percent saved, download button, "Download all as ZIP". Mockup: Compress Image, desktop dark.

## Catalog

Compact list: search field, category buttons (All, Image, PDF, Utilities), each category with colored icon, subcategories as headings and tools as name-only pills; no tool counts. PDF = Organize, Edit and sign, Create and convert (includes Handwriting worksheets, kept in PDF by owner decision), Optimize and repair, Extract and compare. Image = Edit, Convert, Optimize. Utilities = Text and code, Generators, Color and image data, Audio. Mockups: desktop and mobile, dark and light.

## Home page

Hero (H1 "Free tools for images, PDFs and everyday tasks", one-line lead, search), three category cards each with six popular tools and a "See all" link (PDF: Merge, Split, Compress, PDF to JPG, Sign, PDF editor; Image: Compress, Resize, Crop, HEIC to JPG, PNG to JPG, Collage maker; Utilities: QR code, WhatsApp link, Password, JSON formatter, Case converter, Word and character counter), trust strip (Processed in your browser, No account and no ads, Free supported by donations). Copy provisional until a text audit; no tool counts; privacy wording without absolutes. Mockups: desktop and mobile, dark and light.

## Animated verbs (test mockups made, style approved by use 2026-11-15)

Style: thin outlined pages in the category color (PDF orange), flat background tile, one idea per animation, 3.6 s ease-in-out loop, pure CSS in inline SVG (no JS, no library), `prefers-reduced-motion` stops on a still frame, SVG is aria-hidden (the name next to it carries the meaning). Made so far: Merge (two pages slide together), Split (dashed cut line, halves separate), Compress (page shrinks, arrows close in), Rotate, Crop, Extract (image slides out), Sign (signature draws itself), Generate (blocks form a code), Convert (one format fades into another). Use: catalog cards and empty state of the top frame; NOT the small Related tools tiles. Not yet decided: whether Image and Utility verbs use the same shapes with their category colors; the remaining verbs.

## Still open for the visual layer

Motion style of the site (frame expansion, share button, panels, hover), emoji to Lucide replacement by archetype, category icon contrast with the new palette, light versions of the verbs and the multiple-formats mockup.
