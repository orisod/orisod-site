# Orisod 2.0: visual redesign

"Orisod 2.0" is the working name for the visual redesign of orisod.com. The site works; the goal is for it to look professional and consistent across the whole catalog. Started 2026-11-08.

**Rollout rule (2026-11-08):** everything for 2.0 is built locally (long branch, not merged to main). Nothing is published live until the whole site is renewed; then 2.0 launches at once. Small fixes to current pages still ship separately.

## Status (2026-11-10)

Decided: page frame, typography (Inter), icons (Lucide), styles architecture (option 3). Mockups exist in the private artifact "Orisod 2.0 maquetas" (WhatsApp and Merge PDF, empty and in use, light and dark, desktop and 390 px mobile, typography and icon comparisons). Still open: color system, spacing, buttons, motion, animated verbs, home and catalog.

## Baseline (kept)

- Page structure first shipped on whatsapp-link-generator (also present on remove-blank-pages): short "How it works", related tools beside it, collapsible "Help and details" (content stays in the HTML for SEO).
- Share button: single icon that expands into all options; on mobile it opens the native share sheet. Considered one of the best parts of the new design. Its opening animation will be polished later, together with the site-wide motion style.
- Background grid: stays. Possible refinements to test: fade toward edges or behind the main card, slightly softer in light mode.
- Current site nav (inspected live 2026-11-09), reproduced in the mockups: brand (gear icon + "Orisod") at left; four 36 px icon buttons at right (Support heart, Search, theme toggle, Menu); the menu is a dropdown with All Tools, Image Tools, PDF Tools, Utility Tools (category icons), Blog and an EN/ES language selector. In 2.0 the theme toggle uses an SVG icon instead of the emoji.

## Diagnosis (2026-11-08, live review of pdf-to-jpg and whatsapp-link-generator)

- Arial everywhere. A self-hosted modern font (in assets/vendor, no CDN) is the biggest single upgrade.
- Emojis used as icons (upload zone, trust strip, guide link, theme toggle). Replace with a uniform self-hosted SVG icon set.
- Category colors (orange PDF, blue image, purple utilities) have no defined system; dark-mode cards barely separate from the background.
- Supporting text small and low contrast; FAQ question/answer spacing tight; disabled primary button looks washed out.
- No shared stylesheet: every tool page carries its own 14 to 26 KB inline CSS. First technical step of 2.0: one source of styles with design tokens and a block per frame (see the decided architecture below).

## Decision: one page frame for every tool

- Top frame: the tool, full content width. Its height is dynamic and every tool defines two states: before use (low: upload zone or minimal form, so the bottom row is visible) and in use (expands for settings and results). The height change animates smoothly; scroll to results if they land off screen. Narrow tools (e.g. WhatsApp) center their content inside the frame; the frame itself does not shrink.
- Bottom row: two frames of equal width (half and half). Left: "How it works". Right: "Related tools". Their combined width equals the top frame.
- "How it works": numbered steps in circles joined by a vertical line (timeline style, reusable as an Orisod trait in guides and the home page), then the guide link.
- "Related tools" (inside tool pages only): 2 x 2 tiles, icon on top and tool name below, no description. Always four related tools per tool (today some pages show three; the fourth must be chosen with judgment). Icon tinted with the category color. The /tools page and the catalog keep their cards with descriptions; only sync_related_cards.py changes, copying icon and name only.
- "Help and details": full width below the bottom row.
- Mobile: stacked in order: tool, How it works, Related tools, Help and details.
- Avoid looking like a copy of Fair Go PDF (they use a 2/3 and 1/3 split with a vertical list of related tools).

## Component vocabulary

- Tiles: navigation between tools (related tools).
- Pills: tags and quick links where free flow helps, e.g. "tools mentioned in this guide" at the end of blog posts, category or subcategory filters in the catalog.

## Styles architecture (decided 2026-11-10: option 3)

CLAUDE.md currently requires self-contained pages with no shared CSS or JS. Options considered:
1. External shared stylesheet: caching and one place to change; breaks the self-contained rule, which would have to be rewritten along with CI checks.
2. Keep fully inline per page (status quo): every design change touches every page.
3. **Chosen.** Single source file `assets/css/orisod.css` plus a sync script, like sync_related_cards.py, that copies it into each page's inline style block, and a CI check that each page matches the source. One place to change, pages stay self-contained (CLAUDE.md rule kept); only cross-page caching is lost (minor at 14 to 26 KB per page). The script must touch only a marked region of the style block, so per-tool styles are never overwritten.

## Typography (decided 2026-11-09)

- Decision: Inter for the whole site, headings and body text, one font only. Reason: it balances modern and traditional while staying sober.
- Compared on a Merge PDF mockup of the new frame (headings only and whole text, light and dark) against Sora, Exo 2, Oxanium and Chakra Petch. The more futuristic ones (Exo 2, Oxanium, Chakra Petch) only work for headings and slow reading in paragraphs; Sora was the only other one able to hold the whole site.
- Also considered earlier: Manrope, Plus Jakarta Sans, Space Grotesk, Rajdhani, Unbounded, Michroma, Orbitron (the last ones display only).
- Self-hosted through the normal vendoring process (manifest, OFL license, hash; byte-identical files from the official release). Variable font: one file covers every weight.
- Hebrew: Inter does not include Hebrew glyphs. Today no page renders Hebrew characters (the Hebrew calendar generator uses transliterated names, and its PDF embeds Helvetica). If Hebrew text is added later, pair Inter with an OFL Hebrew font declared with unicode-range so it only downloads on pages with Hebrew: Heebo or Assistant (clean, neutral), IBM Plex Sans Hebrew (more technical), Noto Sans Hebrew (most complete).
- Hebrew inside generated PDFs is a separate project: pdf-lib standard fonts have no Hebrew, so a Hebrew TTF must be embedded and right-to-left text handled, as Liberation Sans was for Excel and PowerPoint to PDF.

## Icons (decided 2026-11-10)

- Lucide (ISC license), self-hosted as SVG through the normal vendoring process (manifest, license, hash). Replaces all emoji icons. Tabler (MIT) was compared side by side on the mockups' icons and not chosen. Inline SVG versus sprite is still to decide at build time.

## Design references (2026-11-08: list brought by ChatGPT, then explored live here)

What to take from each, and where it fits in 2.0:
- Squoosh: before use, almost nothing on screen except one large animated drop target ("Drop OR Paste"), plus "Or try one of these" sample images with their file size. In use: full-screen image with a draggable before/after slider and floating settings. Take: sample files ("Try with a sample file", hosted on the site) in the "before use" state of the top frame, and a before/after comparison slider for compress and filter tools. Do not take the full-screen editor (it breaks the frame).
- Omatsuri: catalog cards with a large illustration on top, all in one consistent style (thick black outline, flat colors), then name and description. Inside tools: fixed sidebar with the tool list and a "Load example" button. Take: one single illustration style across the site (apply to the animated "verbs"). Do not take the sidebar (it takes the frame's space).
- fffuel: each card is a full-bleed visual of the tool's output. Works for graphic generators; does not translate to PDF and document tools (white pages). Some cards use a grid background with shapes peeking from the edges, which supports making Orisod's grid part of the identity, not just a background.
- IT Tools: thin-line icons from one set, in gray, with name and short description; sober but professional because it is uniform (the opposite of emoji icons). A heart on every card for favorites; search with a keyboard shortcut (Ctrl+K). Tools never start empty: the QR generator already shows a code built from example text. Take: compact tools (WhatsApp, QR, password generator, and so on) open with an example already loaded instead of empty fields. Favorites, recents and search for the catalog later, stored in the browser only.
- Realtime Colors: loaded with Orisod's dark palette and Inter (https://www.realtimecolors.com/?colors=e8edf5-0b0f1a-2563eb-1a2236-60a5fa&fonts=Inter-Inter). #2563eb works well as the primary button on the dark background; cards at #1a2236 (instead of today's #111827) separate clearly from the #0b0f1a background. Use it as a test bench: change the colors in the URL to try any combination on a real page before touching Orisod.
- Neumorphism.io: large preview on the left, settings panel on the right; very clear for editors. Take this layout for the "in use" state of the Canvas archetype. Do not take the soft shadows (gray on gray, low contrast).
- fffuel and Omatsuri together: each tool shows visually what it does. Instead of 78 separate illustrations, a reusable system of 10 to 12 animated SVG "verbs" (merge, split, compress, convert, rotate, crop, extract, sign, generate, and so on) combined with the file type icon. Use on /tools catalog cards and in the empty state of the top frame, not in the Related tools tiles, which stay simple.
- css-doodle (not explored live): geometric identity with discreet motion. Only for the home page header, not tool pages; respect prefers-reduced-motion.

## Tool UI inventory (2026-11-08, 78 English tool pages, read from the public repo)

Classified by the shape of the tool area. Categories by breadcrumb: 21 image, 37 PDF, 20 utility.

| Archetype | Count | Examples |
|---|---|---|
| Compact (form or text, no file) | 14 | whatsapp-link-generator, qr-code-generator, word-character-counter, json-formatter, password-generator, image-to-base64 |
| File: one in, one out | 26 | compress-image, rotate-pdf, word-to-pdf, remove-blank-pages, extract-pdf-text |
| File: several in | 13 | merge-pdf, image-to-pdf, jpg-to-pdf, the batch format converters, alternate-mix-pages, compare-pdfs |
| File: one in, several out | 4 | pdf-to-jpg, split-pdf, extract-images-from-pdf, favicon-generator |
| Viewer (result is information) | 2 | image-metadata-viewer, image-dimension-checker |
| Canvas (editor with large preview) | 19 | crop-image, sign-pdf, watermark-pdf, pdf-editor, fill-pdf-forms, pdf-page-organizer, collage-maker, calendar generators, handwriting-worksheets |

Borderline, to decide by hand: handwriting-worksheets and the calendar generators (put in Canvas for their preview), extract-pdf-text and image-to-base64 (text output), compare-pdfs (two inputs, visual result).

The archetypes only change what lives inside the top frame; the page frame is the same for all.

## Still to define

- Mockups still missing: in-use states for the other archetypes (canvas, viewer, one-in-several-out).
- Visual layer: color system (accent #2563eb, category colors, dark-mode surfaces), spacing scale, button styles.
- Animated "verbs" set for the catalog and empty states.
- Motion style (frame expansion, share button, panels, hover).
- Home and catalog pages.
