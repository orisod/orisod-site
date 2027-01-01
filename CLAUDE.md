# Orisod — Project Context for Claude Code

## Permanent rules

**Always run `git pull` at the start of every session before making changes**, since manual edits sometimes happen directly on GitHub's web editor.

**Never commit or push directly to `main`.** Every change, without exception, goes through: create a feature branch → commit → push the branch → open a PR → wait for CI to pass → merge only after the user explicitly approves the merge. This applies regardless of how the request is phrased (e.g. "commit this," "push it") — those instructions mean "do it via the branch/PR flow," not "commit straight to main." If a step in this flow seems to conflict with a direct instruction, stop and confirm with the user rather than defaulting to the direct-to-main path.

## What this project is

Orisod (orisod.com) is a free, browser-based toolkit for images and PDFs — think a lighter, privacy-first alternative to iLovePDF/TinyWow. Static HTML site, deployed via GitHub Pages, folder-based routing (`/tool-name/index.html`).

**Core brand promise:** everything runs 100% client-side in the browser. Files are never uploaded to any server. This is the main differentiator and is mentioned explicitly on the home page and in every tool's FAQ section.

**Contact:** on `orisod-2`, visitors write through the form on `/contact/` (`/es/contact/`), which posts to Formspree; that page shows no address and no mailto (see `.claude/docs/contact.md`). The address, orisod.lab@gmail.com, stays JS-obfuscated only where it already is (Privacy's Contact section, and About on `main`): never hardcode it as plain `mailto:` text in HTML, and don't add it to other pages.

**Where things live:** the roadmap and status docs (`claude/roadmap-2026-08.md`, `claude/orisod-status-2026-11-17.md`) are in the Claude project, not in this repository; the repository's own `claude/` folder holds `reference/` and the four Orisod 2.0 design documents (`claude/orisod-2-*.md`), and is excluded from the published site (see **Published files**), and `docs/` is gitignored.

## Topic files (`.claude/docs/`)

Most detail lives in topic files that are not loaded automatically. Before working on an area, read its file (plain paths, no imports). Each line repeats the exact section names that scripts and pages cite as "see CLAUDE.md, ...", so those pointers still lead here. If you rename or move a section in a topic file, update this index and every script or page that cites the old name.

- `.claude/docs/analytics.md`: read this before editing `assets/goatcounter/` (count.js, its LICENSE), `scripts/goatcounter-privacy.patch`, `scripts/check_analytics.py`, `scripts/test_goatcounter_privacy.js` or the analytics text of `/privacy/`. Holds the rest of "Analytics (GoatCounter)": the snippet, the patch, "the update steps" (**Updating `count.js`**), what it sends and the owner's `skipgc` opt-out (`#toggle-goatcounter`), which `scripts/check_storage_keys.py` says is documented only here.
- `.claude/docs/vendor-libraries.md`: read this before adding, upgrading or changing how a page loads or calls any tool library or font (PDF.js, jsPDF, pdf-lib, heic2any, JSZip, Tesseract, Liberation Sans, Andika...). Holds the tool-library list from "Analytics (GoatCounter)" ("Tool libraries used depending on the tool").
- `.claude/docs/vendor-rules.md`: read this before editing anything under `assets/vendor/`, `assets/vendor/manifest.json`, `scripts/check_vendor.py`, `scripts/test_check_vendor.py`, `assets/js/orisod-loader.js` or `scripts/sync_loader.py`, or any `<script src>`, `fetch()` or worker path that points at a vendored file. Holds "Self-hosted libraries (`assets/vendor`)" with its update procedure (**Adding or updating a library**), and "On-demand loader block" (`orisodLoad`, `ORISOD_LIBS`).
- `.claude/docs/browser-checks.md`: read this before editing `.github/workflows/check-smoke.yml`, `scripts/check_page_load.js`, `scripts/test_vendor_smoke.js`, `scripts/browser_check_lib.js` or `scripts/tests/`, or when a browser check fails. Holds "Browser checks in CI (`check-smoke`, added 2026-10-29)" and the **`scripts/test_vendor_smoke.js`** case catalogue from "Self-hosted libraries".
- `.claude/docs/publishing.md`: read this before editing `_config.yml` or `scripts/check_published.py`, or adding a file at the site root or a new internal file or folder. Holds "Published files (`_config.yml`, `check-published`, added 2026-11-17 in #240)".
- `.claude/docs/file-names.md`: read this before changing any download in a tool, `assets/js/orisod-filename.js`, `scripts/sync_filename.py` or `scripts/check_filename.py`. Holds "Download file names" (`orisodFileName`).
- `.claude/docs/page-ranges.md`: read this before adding or changing a page-range field, `assets/js/orisod-ranges.js`, `scripts/sync_ranges.py` or `scripts/check_ranges.py`. Holds "Page ranges" (`orisodParseRanges`).
- `.claude/docs/page-view.md`: read this before changing how a tool draws on, crops, resizes or rearranges a PDF's pages (PDF Editor, Sign PDF, Add Stamps, Watermark PDF, Add Page Numbers, PDF Header & Footer, Crop, Resize, N-Up, Booklet), how Fill PDF Forms or PDF to Word reads them, `assets/js/orisod-page-view.js`, `scripts/sync_page_view.py` or `scripts/check_page_view.py`. Holds "Page view" (`orisodPageView`): turned and cropped pages.
- `.claude/docs/design-system.md`: read this before adding UI or colours to any page, changing a theme, the layout of a new tool page, Related tools cards, `scripts/sync_related_cards.py`, the logo or the favicon, or adding or changing a localStorage key (`scripts/check_storage_keys.py` and the key list in the Theming bullet). Holds the **Minimal tool layout** and "Related tools card grid" bullets of "Visual design system", plus "Logo & favicon" and "Theming (light/dark)".
- `.claude/docs/navigation.md`: read this before editing the nav, breadcrumbs, `/tools`, the homepage search or its `TOOLS` array, or `scripts/check_nav.py` / `scripts/check_breadcrumbs.py`, and before adding any page (it has to carry the nav). Holds "Site-wide navigation" (with **Breadcrumbs** and **Sticky nav**) and "Homepage search suggestions (added Phase 9.10)".
- `.claude/docs/tool-whatsapp.md`: read this before editing `whatsapp-link-generator/` or its guide. Holds the **WhatsApp link generator** bullets of "Visual design system".
- `.claude/docs/share-button.md`: read this before editing the "Share this tool" button, `assets/share/`, `scripts/sync_share.py` or its test, before moving a page into the frame (frame pages must carry the button), and before checking the share destinations (records, recheck rule, `html{overflow-anchor:none}`).
- `.claude/docs/image-format.md`: read this before changing how any image tool saves its file (the format, quality, JPG white fill, the Format menu, the notes or the "Processing..." line), `assets/format/`, `scripts/sync_format.py`, `scripts/check_format.py` or their tests. Holds "Image output format" (on `orisod-2`).
- `.claude/docs/frame.md`: read this before moving a tool page into the 2.0 frame (each frame-rollout batch) or editing `assets/frame/`, `scripts/sync_frame.py`, its test or the `smoke-frame` job. Holds the frame's anatomy, "Adding a page", and the rollout rules ("Start over", "Idle upload icon", guide line).
- `.claude/docs/verbs.md`: read this before editing an animated verb, `assets/verbs/`, `scripts/sync_verbs.py` or its test, or giving a tool page a verb (frame-rollout PRs add theirs). Holds the placement, source and sync, colour and size rules, and the tool-to-verb mapping.
- `.claude/docs/tool-remove-blank-pages.md`: read this before editing `remove-blank-pages/` (EN or ES) or `scripts/tests/blank_detection.test.mjs`. Holds the **Remove Blank Pages from PDF** bullets of "Visual design system".
- `.claude/docs/page-404.md`: read this before editing `404.html`. Holds "Custom 404 page (added 2026-10-06, expanded 2026-10-06, Spanish wired up 2026-10-07)".
- `.claude/docs/structured-data.md`: read this before editing any page's JSON-LD or `scripts/check_jsonld.py`, and before creating a tool page or post. Holds "Structured data (JSON-LD)" (redesigned 2026-10-23).
- `.claude/docs/backlog.md`: read this before working on CI action or runner versions, Node versions, the canvas `willReadFrequently` warning, loading timeouts, third-party notices, or non-Latin text in PowerPoint or Excel to PDF. Holds "Low-priority backlog (Phase 14)".
- `.claude/docs/calendar-data.md`: read this before changing anything in `assets/data/calendar/`, or `scripts/tests/calendar_dates.test.mjs`. Holds where each kind of calendar date comes from, and the sources and the India convention of the Hindu dates.
- `.claude/docs/marketing-skills.md`: read this before using the marketing skills in `.claude/skills/`. Holds "Claude Code marketing skills (`.claude/skills/`)".
- `.claude/docs/history.md`: historical notes kept for reference (including the logo correction and the self-hosting series paragraph, kept on purpose). It holds no current rules; read it only when you need the history of a decision.
- Staying in this file: "Shipping a new tool or post" (the pre-merge content audit), "Editorial rule #1" (no em dashes) and the other rules of "Editorial & accessibility standards for new pages", the "Why Orisod" rule, "Working conventions for this repo" and the rest above and below.
- `.claude/docs/orisod-2.md`, "Page frame": read this before moving a tool page into the 2.0 page frame (`<body class="o-frame">`) or editing `scripts/check_frame.py`, `scripts/test_check_frame.py` or `.github/workflows/check-frame.yml`. Holds the frame's structure rule and **Structure check** (`check-frame`).
- `.claude/docs/orisod-2.md`: read this before working on the 2.0 redesign: `assets/css/orisod.css` and `scripts/sync_styles.py`, the `--o-` tokens, Inter, Lucide icons (`assets/vendor/lucide/`, `scripts/sync_icons.py`, `INLINE_GENERATORS`), the page frame (`o-frame`), the tilt cards ("Tilt cards": `.o-pr`/`.o-cd`, `assets/cards/gears.svg`), the generated site menu ("Generated site menu": `assets/nav/`, `scripts/sync_nav.py`, `scripts/check_nav_sync.py`) or Merge PDF's lazy-loaded libraries. Holds "Orisod 2.0" (branch `orisod-2`, started 2026-11-11); its first paragraph (what was decided and must not be reopened) stays in this file.
- `claude/orisod-2-design.md`, `claude/orisod-2-build-plan.md`, `claude/orisod-2-motion-and-cards.md`, `claude/orisod-2-archetype-mockups.md`: read all four before any Orisod 2.0 design work (frame, motion, cards, verbs, catalog, home, support). They hold the owner's design decisions.
- `.claude/docs/site-map.md`: read this before editing `site-map/` or `es/site-map/`, `scripts/sync_site_map.py`, `scripts/check_site_map.py` or `scripts/test_check_site_map.py`, and before adding a tool, a top-level page or a new kind of page (the site map must list it or exclude it on purpose). Holds "Site map" (on `orisod-2`).
- `.claude/docs/contact.md`: read this before editing `contact/` or `es/contact/` (the form, its strings, its script or its endpoint), `FORM_ENDPOINTS` in `scripts/check_vendor.py`, the "Contact form" smoke cases, the Privacy "Contact form" section, or any page's contact wording. Holds "Contact page and form" (on `orisod-2`).
- `.claude/docs/faq.md`: read this before editing `faq/` or `es/faq/` or the FAQ kind in `scripts/check_jsonld.py`, and before adding or changing a tool, the privacy policy's storage text, Contact, Support or the footer's `ALLOWLIST` (FAQ answers depend on them). Holds "FAQ page" (on `orisod-2`).
- `.claude/docs/footer.md`: read this before editing any page's footer, `assets/footer/`, `scripts/sync_footer.py`, `scripts/check_footer_sync.py`, `scripts/check_footer_links.py`, `scripts/test_check_footer_sync.py`, `scripts/tests/footer_strip.test.mjs` or the `orisod-footer-strip` key. Holds "Site footer (2.0)" and the **Footer on `main`** bullet of "Visual design system".

## Tech stack

- Plain HTML/CSS/JS, no build step, no framework
- GoatCounter analytics on every page (replaced Google Analytics 4 on 2026-10-26): one snippet in `<head>`, with `count.js` self-hosted and patched so URL parameters stay in the browser. See **Analytics (GoatCounter)** below.

## Analytics (GoatCounter)

Since 2026-10-26 the site counts visits with hosted GoatCounter (site code `orisod`, dashboard https://orisod.goatcounter.com). It uses no cookies, stores no visitor IDs in the browser and keeps only aggregate counts. It holds the IP address and User-Agent in memory for up to 8 hours to tell visits apart, and runs on Hetzner servers in Germany and Finland. Individual pageviews stay **off**, the **Size** and **Language** collection settings are **off**, and data retention is set to **365 days**. The privacy policy relies on all of these settings (it lists only page views, referring websites, approximate country, browser type and operating system, and says language and screen size aren't kept), so don't change any of them in the dashboard without updating `/privacy/` and `/es/privacy/`. Never call it "anonymous" and never claim IPs aren't processed. Google Analytics is gone for good: the GA4 property still exists but nothing on the site sends to it.

## Orisod 2.0 (branch `orisod-2`, started 2026-11-11)

A full visual redesign, built on the long-lived branch `orisod-2`. **Nothing from 2.0 is merged to `main` until the whole site is renewed**; work reaches `orisod-2` through PRs that target it (never `main`), and small fixes to the current pages keep shipping from `main`. Decided and not to be reopened: Inter as the only font, Lucide icons as inline SVG (step 3, started with the nav on 2026-11-11; emoji icons elsewhere are replaced over time), one shared stylesheet copied into each page, and the palette, spacing and motion tokens below.

## Visual design system (must stay consistent across every page)

- Background `#0b0f1a`, text `white`, font `Arial, Helvetica, sans-serif` (dark theme values — see **Theming** in `.claude/docs/design-system.md` for the light-theme equivalents and how colors are now expressed as CSS custom properties, not raw hex)
- Primary blue button: `background:#2563eb`
- Tool card/box: `background:#111827; border:1px solid #1f2937; border-radius:10px`
- Dropzone pattern: dashed border `#374151`, hover state `border-color:#2563eb`
- **Uploads must work by keyboard (fixed site-wide 2026-10-21).** The dropzone is a `<label class="dropzone" for="fileInput">` with the `<input type="file">` right after it (or inside it). Never hide that input with `display:none` or `hidden`: that takes it out of the Tab order, and since a label can't take focus, keyboard users couldn't upload anything on all 130 upload pages until this fix (axe doesn't catch it). Every upload page instead has the shared block "File inputs stay in the Tab order": a visually-hidden rule for `input[type="file"]` and `label:has(+ input[type="file"]:focus-visible), label:has(input[type="file"]:focus-visible)` drawing the site's focus ring (`outline:2px solid var(--accent);outline-offset:2px`) on the dropzone. Copy it with the rest of the page. Anything clickable that isn't a link or a form field must be a real `<button type="button">` (not a `<div>` with a click handler) with a `:focus-visible` ring, as the calendar photo slots and the Hash tool's Text/File switch now are. The same goes for option pickers (JPG/PNG, filters, positions, layouts, presets): since 2026-10-22 all of them on 18 tools (EN+ES) are `<button type="button">` with `aria-pressed` kept in step with their `.active` class, and each page's "Option buttons are real <button>s" CSS block (`margin:0;font-family:inherit;line-height:inherit` plus the focus ring) keeps them looking as they did as `<div>`s against the page-wide `button{}` rule. `check_a11y.js` fails any element inside `<main>` (and, on `orisod-2`, the generated footer) with a pointer cursor that isn't a button, link or form field (`mouse-only-control`). It only sees what's on the page before an upload, so check tools that build controls afterwards by hand. Collage Maker (fixed 2026-10-22) is the model for those: its grid cells are `<button>`s (the ✕ remove button sits next to each cell, not inside it), its rebuilt button groups put focus back with `focusedKey()`/`restoreFocus()`, the selected/focus rings are drawn on a `::after` layer because a plain outline hides under the positioned photo, and every drag has a keyboard twin (Horizontal/Vertical position sliders for panning, "Swap with previous/next" for reordering). The PDF Editor's click-to-place canvas is still pointer-only. `check_a11y.js` fails any page where a file input with a visible label can't be reached by Tab. The same blue `:focus-visible` ring is on `.related-card`.
- **Error lines are announced to screen readers (since 2026-10-29).** Every error line, an element with class `error` (`#errorMsg` on most tool pages, plus `genError`, `dataLoadError`, `cropError`, `blurError`, `uploadError`, `exportError`, `encodeError` and `decodeError`) or `field-error` (Color Picker & Converter's three fields), carries `role="alert"` in the HTML, so the message a script writes into it, or the hidden line it shows, is read out. Put it on the element from the start, never add it with the message. Only errors go there: the `.warn-note` boxes (result warnings and notes) and status or progress text are not alerts and never get `role="alert"` or `aria-live="assertive"`. `check_a11y.js` fails any `.error` or `.field-error` element without `role="alert"` (or an `aria-live` value) (`error-not-announced`).

- Every tool page has: dropzone at top (no scroll needed to start converting) → tool UI → site-wide top nav (see **Site-wide navigation**) → SEO content section (what it does / when to use / 4 FAQs — **no "Why Orisod" section**, see **"Why Orisod" section — never re-add** below) → Related tools (3 cards or more, see **Related tools card grid** in `.claude/docs/design-system.md`) → footer

## Site structure as of now

**Base pages:** `/` (home), `/tools` (catalog, 3 categories), `/about`, `/privacy`, `/support`, `/blog`

**Tools**, organized into 3 categories on `/tools`. Don't write a tool count here or on the site (owner decision); hand-kept counts drifted three times. Count when needed: `grep -c 'class="card tool-card"' tools/index.html` (77 on 2026-11-22), plus the unlisted Hebrew calendar generator. Check the lists below against `/tools` when adding a tool.

**🖼️ Image tools:** webp-to-jpg, heic-to-jpg, png-to-jpg, png-to-webp, jpg-to-webp, webp-to-png, avif-to-jpg-png, gif-to-jpg-png, bmp-to-jpg-png, svg-to-png, resize-image, crop-image, compress-image, rotate-image, social-media-crop, round-image-corners, add-border-to-image, image-color-filters, watermark-adder, blur-area-tool, collage-maker

**📄 PDF tools:** jpg-to-pdf, image-to-pdf, pdf-to-jpg, pdf-to-word, word-to-pdf, excel-to-pdf, powerpoint-to-pdf, merge-pdf, split-pdf, compress-pdf, rotate-pdf, pdf-page-organizer, add-page-numbers, edit-pdf-metadata, crop-pdf-pages, resize-pdf-pages, delete-pdf-pages, extract-pdf-text, ocr-pdf, fill-pdf-forms, pdf-editor, watermark-pdf, sign-pdf, html-to-pdf, flatten-pdf, text-to-pdf, add-stamps, compare-pdfs, pdf-color-filters, n-up-pdf, alternate-mix-pages, pdf-booklet-maker, extract-images-from-pdf, pdf-header-footer, repair-pdf, handwriting-worksheets, remove-blank-pages

**🛠️ Utilities:** exif-remover, image-metadata-viewer, favicon-generator, qr-code-generator, image-to-base64, color-picker-from-image, image-dimension-checker, password-generator, uuid-generator, json-formatter, case-converter, word-character-counter, color-picker-converter, hash-checksum-generator, convert-to-markdown, ai-writing-checker, read-aloud, calendar-generator, whatsapp-link-generator

**Discarded (do not build):** "PDF first page to image" — redundant with pdf-to-jpg, which already lets users download any single page individually.

## Multi-language expansion (in progress)

**Model: English is the hub, other languages are spokes.**

- English stays at the root with no prefix: `orisod.com/compress-image` (never move it to `/en/`)
- Other languages get a prefix: `orisod.com/es/compress-image`
- Every page needs reciprocal `hreflang` tags:
  ```html
  <link rel="alternate" hreflang="en" href="https://orisod.com/compress-image">
  <link rel="alternate" hreflang="es" href="https://orisod.com/es/compress-image">
  <link rel="alternate" hreflang="x-default" href="https://orisod.com/compress-image">
  ```
- **Critical:** each Spanish (or future-language) page only needs to reference English + itself — never needs to know about other languages. Only the English version needs a new `hreflang` line added when a brand-new language launches. This keeps the system from becoming O(n²) as languages are added.
- Language switcher: lives in the Language row of the nav's Menu panel (see **Site-wide navigation**), text labels "EN" / "ES" (not flags — flags don't map cleanly to languages). The current language is a non-clickable `<span class="lang-flag active">`, the other is a clickable `<a>`.
- **Status:** every English page has its Spanish twin (160 pairs in `sitemap.xml` on 2026-11-22), with the shared nav/theming pattern. No pages are currently pending translation.
- Future languages under consideration (only add if GoatCounter shows real traffic demand from that country): French, German, Russian, Hebrew (RTL — needs separate CSS handling), Hindi.

## SEO conventions

- Every tool page: 300–600 words of real content below the tool UI (not filler) — What is X / When to use / 4 FAQs. **No "Why Orisod" section** — see **"Why Orisod" section — never re-add** below.
- **Link previews (added 2026-10-22):** every page has an Open Graph + `twitter:card` block (comment "Link previews ...") right after its `<meta name="theme-color">` line, so links shared on WhatsApp, Facebook, X, Slack, LinkedIn etc. show a title, description and image. `og:title`, `og:description` and `og:url` repeat the page's own `<title>`, meta description and canonical URL exactly, so **when you edit a title or description, edit its `og:` twin too**. The image is one site-wide card per language, `assets/og-image.jpg` / `assets/og-image-es.jpg` (1200×630, ~107 KB JPEG: dark grid background, full logo, "Free image & PDF tools that run in your browser" / "Herramientas gratis de imagen y PDF en tu navegador", the no upload/account/watermark promise, the category chips and the hero gears; approved by the owner 2026-10-22). Blog posts are `og:type` `article`, every other page `website`; `og:locale` is `en_US`/`es_ES`. A new page copies the block from a page of the same kind and language and updates the three page-specific lines. `scripts/check_social.py` (CI: `check-social`) fails any page whose block is missing, duplicated or out of step. `404.html` has none on purpose (noindex, no canonical).
- **Structured data:** every page's JSON-LD follows the design in **Structured data (JSON-LD)** below; `check_jsonld.py` (CI: `check-jsonld`) enforces it.
- `sitemap.xml` at repo root lists every page with `<lastmod>` and `<priority>`. **`<lastmod>` changes only when the page's actual content changes** (since 2026-10-23, measured, not hand-typed): it's the day of the last commit that changed the page's visible text from its H1 to the end of its content (before the CTA box, related cards and footer). In the minimal tool layout the Related tools cards sit in a sidebar (`<aside class="related-aside">`), which is skipped, so the content runs on to the footer and the collapsed block's text counts. Nav, breadcrumb, footer, JSON-LD, CSS/JS and markup-only rollouts don't count. `scripts/content_dates.py` measures it from git and is the one source for both `<lastmod>` and blog posts' JSON-LD `datePublished`/`dateModified`, so a post's `<lastmod>` always equals its `dateModified`. Run `python scripts/content_dates.py` (dry run) then `python scripts/content_dates.py --write` when shipping a new tool or post, or after editing a page's content, and commit the result with the page. A file that isn't committed yet, or whose text differs from its last commit, gets today's date. A page whose history can't be read reliably keeps its current dates; the run lists it. Currently there are none: `/html-to-pdf/` and `/es/html-to-pdf/`, whose pre-2026-10-20 revisions had literal `<style>`/`<script>` text swallowing part of the page, are measured again since frame Batch 13 changed their visible text (the walk stops there). `check_sitemap.py` fails on a malformed or future `<lastmod>`, or a post whose `<lastmod>` differs from its `dateModified`. Never edit `<lastmod>` by hand.
- Related tools should cross-link reciprocally (if A links to B, B should link back to A)
- Google Search Console: all English pages submitted and indexed. Spanish pages need submitting once live.

## "Why Orisod" section — never re-add

**Every tool page's SEO content section is exactly: What is X / When to use / 4 FAQs. There is no "Why Orisod" (or "¿Por qué Orisod?") heading+paragraph anywhere in that structure, full stop — not a stub, not a one-liner, nothing.** This was removed site-wide from all 44 tool pages (88 files, EN+ES) in Phase 9.9 (PR #17, commit `ac4993d`, 2026-08-23): it repeated brand-persuasion copy that duplicated what's already in each page's intro, FAQ, and the dedicated About page, on a site where visitors land with tool-specific intent already.

If you ever find this section on any tool page again — old or new — remove it the same way: drop the `<h2>...</h2>` line and its one following `<p>...</p>` line and the blank line after it, nothing else changes.

## Editorial & accessibility standards for new pages

These 4 rules apply to every new tool page, blog post, and guide from day
one — the goal is to never need another retroactive cleanup pass on these
categories again. The first documents a convention that's been enforced
across 4 cleanup rounds (Phase 12b PRs #81-87; PRs #88-92; PRs #93-100; and
a third-audit round covering accessibility/JSON-LD/headings) but was never
actually written down until now; the other 3 are new standing rules.

1. **No em dashes in visible content.** Use a comma, colon, parentheses, or
   a period splitting into two sentences instead — never an em dash (—) in
   anything a visitor reads or a screen reader announces. Two standing
   exceptions, permanent, not subject to a future cleanup pass: `<title>`
   and `<meta name="description">` tags are never rewritten for tone at all
   (risk of stripping "Free"/"Online"/"Gratis" from SEO-critical text — a
   Phase 12b decision). JS string literals inside `<script>` blocks
   (dropzone/progress/error messages) used to be an accepted gap too, but
   visitors do see them: the 88 em dashes there were rewritten on 2026-10-22,
   along with "file(s)"/"page(s)" plurals (pick the word from the count
   instead, e.g. `${n === 1 ? 'file' : 'files'}`). `scripts/check_copy.py`
   (CI: `check-copy`) now fails any script string with an em dash or a
   "(s)" plural (it also checks text colors, see **Theming** in `.claude/docs/design-system.md`); AI Writing
   Checker's em-dash detector is its one allowed exception. Never write a bidi control character (the Arabic letter mark,
   LRM, RLM, U+202A to U+202E, U+2066 to U+2069) literally in code: they're
   invisible and can make code read differently from what it does. Use an
   escape (`\u200F`). `scripts/check_bidi_chars.py` (CI: `check-copy`, with
   `scripts/test_check_bidi_chars.py` proving it fails) checks `scripts/`, the
   site's own JS and JSON and every page's inline scripts; page text outside
   scripts is content, where an RLM in Hebrew is fine.
2. **Every form control ships with a programmatic label.** Connect every
   `<input>`, `<select>`, `<textarea>`, and slider to a real `<label for=
   "id">` — reuse the control's existing visible label text as the `for`
   target rather than duplicating it in an `aria-label`. Only use
   `aria-label`/`aria-labelledby` when there's genuinely no visible label
   to reference (e.g. an icon-only control). Never rely on placeholder text
   alone — placeholders aren't reliably announced by assistive tech and
   disappear the moment the user types.
3. **Every new tool/post ships with JSON-LD from day one**, matching its
   page type: tool pages get `WebApplication` + `FAQPage` (built from that
   page's own real `.faq-item` Q&A content) + `BreadcrumbList`; blog/guide
   posts get `BlogPosting` + `BreadcrumbList` (no `FAQPage` — posts don't
   have genuinely structured FAQ markup, and forcing it risks a
   wasted/ineligible rich result). The tool/post `BreadcrumbList` (added
   2026-10-20, Initiative 2) is a separate `<script type="application/ld+json">`
   right before `</head>` and must list exactly the visible breadcrumb trail
   (see **Breadcrumbs** in `.claude/docs/navigation.md`); `check_breadcrumbs.py` enforces that. Index
   pages (blog index, `/tools`) get no JSON-LD at all since 2026-10-23
   (their old `BreadcrumbList` was removed because they show no visible
   breadcrumb), and never an `ItemList`/`CollectionPage` enumerating every
   post/tool (the site already has 3+ hand-synced duplicates of that list,
   homepage search array, related-cards and `/tools/index.html` itself; a
   4th adds staleness risk for marginal value). Schema must strictly
   reflect only what's on the page: never invent a rating, review count
   or author name, and post dates come only from the post's real git
   history. The full design, including the Organization `@id` stub and
   the post date rules, is in **Structured data (JSON-LD)**;
   `check_jsonld.py` enforces it.
4. **Sequential heading levels only — H1 → H2 → H3, never skip a level.**
   If a tool's settings panel uses H3 sub-labels for control groups, it
   needs a parent H2 container (reuse an existing visible section label as
   the H2 text where one already exists, rather than inventing new copy).
   Watch for CSS: if headings are styled by a bare tag-selector (`h2{...}`)
   rather than a class, adding or changing a heading level without a
   matching scoped class can visually break — a settings-panel H3 promoted
   to H2 without its own class will inherit the larger content-section H2
   style instead of staying compact.

- **Monetization plan (updated 2026-09-29):** Orisod is **permanently ad-free**: a firm product decision, not a "not yet". Google AdSense was considered early on and explicitly dropped; don't propose or build it (or any other display ads) again. The site is funded by optional, voluntary donations via the `/support` page (Stripe), with growth from SEO/organic traffic. Affiliate links (cloud storage, design software, VPN/privacy tools) were floated as an idea and are not active. Paid traffic ads (Facebook/etc.) are not worth it. The same positioning is recorded in `.agents/product-marketing.md`.
- **Trademark note:** "Orisod" is a registered US trademark for cosmetics/supplements (different class from software) — low risk, monitored, not urgent to act on.
- **Reddit/community growth strategy** is tracked in a separate conversation, not this one — don't mix Reddit tactics into this repo's context.
- The person building this (repo owner) is **not a developer** — explanations should stay practical and avoid unnecessary jargon. They've been pasting AI-generated code manually via GitHub's web editor until now; this Claude Code setup is meant to remove that friction.

## Working conventions for this repo

- New tool → new folder `tool-name/` with `index.html` inside (self-contained: CSS and JS in the same file, no external site JS files; shared code from `assets/js/` goes in as a synced inline block, see **Published files**)
- **Every new page (tool or blog post) must include the CSS grid/atmosphere background** (`--grid-alpha` tokens + the `body{}` gradient rule — see **Theming** in `.claude/docs/design-system.md` for the exact values/pattern). Copy the block from any existing page rather than reconstructing it by hand. This was missed on 42 blog posts (84 EN+ES files) until a dedicated 2026-08-24 sweep caught and fixed the gap — don't let it happen again on the next new page.
- **Every tool ships together with its blog/guide post, EN+ES, same hard requirement as shipping the tool itself in both languages — not optional, not a fast-follow (corrected 2026-08-16, superseding an earlier "recommended but not a blocker" note).** One tool = 4 pages published together: `tool-name/`, `es/tool-name/`, `blog/guide-slug/`, `es/blog/guide-slug/`. Exception: if an existing guide already substantively covers the same topic (e.g. a second UI for the same underlying action), update that guide and cross-link it instead of publishing a near-duplicate post — ask the user first if it's not clear-cut, since it's a content-strategy call, not a mechanical one.
- After creating/editing tool pages, remember to also update: the page's own breadcrumb trail + `BreadcrumbList` (see **Breadcrumbs** in `.claude/docs/navigation.md`; a new blog post needs a hand-written short label of at most 40 characters), `/tools/index.html` (add the card to the right category, in its alphabetical place by name; `check_nav.py` checks the order), `sitemap.xml` (add the URL), any `related tools` reciprocal links on relevant existing pages, `blog/index.html` + `es/blog/index.html` (add the guide's card), the guide's own reciprocal "Related articles" links, and the homepage's inline `TOOLS` search-suggestions array in both `index.html` and `es/index.html` (added Phase 9.10 — hand-maintained duplicate of the `/tools` card data, same manual-sync pattern as the "related tools" cards; see **Homepage search suggestions** in `.claude/docs/navigation.md`); on `orisod-2`, also run `python scripts/sync_site_map.py --write` once the card is on `/tools` (see `.claude/docs/site-map.md`), and for a frame page add its EN and ES paths to `assets/share/pages.json` and run `python scripts/sync_share.py --write` (see `.claude/docs/share-button.md`)
- **Every new page must carry its JSON-LD** (see **Structured data (JSON-LD)**). Copy the blocks from a page of the same kind and language, then update them. A tool page needs its H1, meta description, canonical, `applicationCategory` for its `/tools` section, `inLanguage` and the `FAQPage` copied exactly from its visible FAQ. A blog post needs the headline set to its H1 (no suffix), its meta description, canonical and `inLanguage`; for its dates, run `python scripts/content_dates.py --write`, which also sets the new pages' sitemap `<lastmod>`. Keep the Organization stub as it is. `check_jsonld.py` fails CI otherwise.
- **Every new page must carry the GoatCounter snippet** in `<head>`, exactly once and exactly as in **Analytics (GoatCounter)**; `check_analytics.py` fails CI otherwise. Never add Google Analytics or any other tracker.
- **Every new page must carry the link-preview block** (see **Link previews** in SEO conventions), with `og:title`/`og:description`/`og:url` matching that page; `check_social.py` fails CI otherwise.
- **Every new page must carry the minimal nav** (the whole `<header class="site-nav">` with its search box and menu panel, the "Minimal nav (Initiative 2)" CSS block, the sticky `.site-nav` rule, the `--site-nav-h` script after `</header>`, and the nav script before `</body>`; no flyouts, no `.active-category`, and no `aria-current` in the menu except on the blog index and `/tools`; see **Site-wide navigation**). On `orisod-2` it's the generated menu instead: copy a page of the same kind and language with its three site-nav regions, then run `python scripts/sync_nav.py --write` (a page with the old hand copy: `--write --add <page>`); `check_nav.py` fails a page without it. On `main`, copy it from an existing page of the same kind and language; `.github/workflows/check-nav.yml` runs `scripts/check_nav.py` on every push/PR to `main` and fails the build otherwise.
- **Every page must be added to `sitemap.xml` in the same commit that adds the page** — standing rule, applies to tool pages and blog posts alike (added 2026-08-17 after 2 generic/non-tool blog posts were flagged as a suspected sitemap gap; investigation found they were already present, but the gap prompted adding a CI safety net anyway). `.github/workflows/check-sitemap.yml` runs `scripts/check_sitemap.py` on every push/PR to `main` and fails the build if any folder with an `index.html` (outside `.git`, `.github`, `.claude`, `assets`, `docs`, `scripts`, `node_modules`) lacks a matching `<loc>` entry in `sitemap.xml`. There is no sitemap-generation script or content registry: the URL list is a plain hand-maintained file and this check is the guardrail. Add the new `<url>` line by hand, then let `python scripts/content_dates.py --write` fill in its `<lastmod>` (see SEO conventions).
- **Every blog post has exactly one category (added Phase 9.4): Guides, Tips, or Comparisons** — a how-to/explainer is a Guide, a quick practical trick or reference/cheat-sheet is a Tip, an "X vs Y" or best-option decision post is a Comparison. Pick the single dominant intent; don't invent a 4th category or show more than one badge on a post. As of Phase 9.4's tagging pass the corpus is heavily Guide-skewed (38 Guides / 3 Comparisons / 1 Tip across 42 EN+ES pairs) — that's an honest reflection of the content, not something to rebalance artificially. Shown as a small non-interactive `<span class="blog-cat cat-guide|cat-tip|cat-comparison">` pill (plain label, no cursor:pointer, no hover state — it's not a control) on both the post's own page (right before its `<h1>`) and its index card (first child inside `.blog-card`, before the `<h2>`) in `blog/index.html`/`es/blog/index.html`. Label text is translated ("Guides"/"Tips"/"Comparisons" EN, "Guías"/"Consejos"/"Comparativas" ES); the `cat-guide`/`cat-tip`/`cat-comparison` class names stay in English in both languages. Colors reuse the site's existing tool-category hue assignments (Guides=blue, Tips=amber, Comparisons=violet) but with dedicated per-theme text/background pairs verified at ≥5.9:1 contrast (WCAG AA) rather than reusing the raw `--accent`/icon-box hex values as pill text, which fail contrast as small text (as low as 1.7:1 in light theme) — same rigor as the existing `.disclaimer` box's dark/light color swap, whose amber pair (`#fbbf24`/`#92400e`) this reuses directly. When adding a new blog post going forward, assign it a category and add the badge to both its own page and its index card in the same commit that adds the post.
- Keep the GoatCounter snippet, the visual design system, and the SEO content structure identical across every new page — consistency across every page matters more than any individual page being clever
- Commit messages should be clear about what was added/changed (e.g. "Add Spanish version of compress-image tool")

## Shipping a new tool or post: pre-merge content audit (added 2026-10-25)

Every new tool or post (the 4 pages, EN+ES) is audited before its PR is merged, with the same process as Phase 12b and the Hebrew calendar guides (PRs #81-87, #136), now kept as scripts. The text reviewer audited the Remove Blank Pages strings (help sentence, replace confirmation, detection FAQ, Start over), the range error messages of Delete PDF Pages and PDF to JPG, the Hebrew calendar generator's city-list error and the Spanish theme toggle label on 2026-11-20 (applied in fix/approved-wording-batch-1). On the feature branch, once the pages are written:

1. **Extract:** `python scripts/audit_extract.py` writes every block of text on the pages added or changed vs `main` to `audit/out/review.json` (gitignored), including `<li>`, FAQ answers, card blurbs, figcaptions, alt text and SVG labels. Pass file paths to pick pages yourself. Check its "uncovered text" warnings: they mean a block was missed.
2. **Audit with ChatGPT:** paste `audit/chatgpt-instructions.md` (below its line) and attach the JSON. Save the file it returns as `audit/out/review.reviewed.json`. Don't retype the instructions; change the rules in that file.
3. **Apply and verify:** `python scripts/audit_apply.py audit/out/review.reviewed.json` (dry run), then the same with `--write`. It writes only blocks whose hash still matches the page and that are editable, and it keeps og: tags and JSON-LD in step. If anything is mismatched or rejected it writes nothing. Then run `python scripts/sync_related_cards.py --write` (Related tools cards come from `/tools`, never from the audit), `python scripts/content_dates.py --write` and `python scripts/verify_new_content.py`, which must say "All checks passed".
4. **Report and wait:** report the apply counts (changed / unchanged / excluded / rejected / mismatched) and the verify result in the PR, then wait for the owner's explicit approval before merging.

Rules the scripts enforce:
- **Sentence case** for `<title>`, meta descriptions, H1s and card text: first word and the first word after a colon or pipe capitalized, proper nouns and acronyms (Orisod, PDF, JPG, PNG, HEIC, URL, JSON, UUID, iPhone, Base64...) as written, everything else lowercase. Tool names ("Compress Image") keep their capitals.
- **`<title>` and `<meta name="description">` wording never changes** in an audit: only capitalization and punctuation may (`audit_apply.py` refuses anything else).
- **JSON-LD** must match the page (see **Structured data (JSON-LD)**); `verify_new_content.py` runs `check_jsonld.py` with the other CI checks.
- **Sitemap and post dates come from `python scripts/content_dates.py --write`**, never typed by hand; `verify_new_content.py` fails while a date is out of date.
- **"Read our guide" / "Lee nuestra guía" link text equals the guide's H1** (since 2026-10-27): change the post's H1, then run `python scripts/sync_guide_links.py --write` (`--check` exits 1 on any mismatch); `verify_new_content.py`'s guide-sync check fails otherwise.

`verify_new_content.py` stays a manual, local runner and is deliberately not in CI (decision confirmed 2026-09-07). `--all` runs its page checks on every page; `--a11y` adds the axe scan.
