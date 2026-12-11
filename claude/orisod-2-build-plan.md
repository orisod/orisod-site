# Orisod 2.0: build plan and menu decision

Companion to claude/orisod-2-design.md. Started 2026-11-11.

## Rules for the build

- Everything lives on a long branch (`orisod-2`), never merged to main until the full 2.0 launch. Main is merged into the branch periodically to keep it current. Small fixes to current pages still ship separately from main.
- Local review first: Luis approves each step from Code's report here, as with every other PR into the branch.
- Content rules stay: sentence case, no em dashes, no tool counts anywhere, title and meta wording never rewritten, dates only through scripts/content_dates.py, JSON-LD checked, EN and ES always in sync.

## Menu decision (2026-11-11)

- The hamburger menu must behave the same on every page: on desktop, hovering a category (Image, PDF, Utility) opens a panel listing all its tools; on mobile (below 600 px) there is no panel and the categories stay plain links to /tools/#category.
- Finding: today the home and the catalog have the panels (`.menu-flyout` plus `data-flyout`), but tool pages do not (0 panels on /whatsapp-link-generator/). The menu is duplicated per page and only some copies carry the panels.
- Target: the menu is generated from a single source and synced into every page, like sync_related_cards.py, with a CI check. The panels live in the same source, so a tool added to the catalog appears in the menu everywhere.
- In 2.0 the theme toggle becomes an SVG icon (no emoji) and the nav icons use Lucide.

## Step order

1. Foundation (pilot): branch, Inter vendored, `assets/css/orisod.css` with design tokens, marked-region sync script plus CI check, applied first to the WhatsApp Link Generator pages (EN and ES) only, to prove the pipeline.
2. Shared menu: one source for the nav and flyouts, synced to all pages, CI check.
3. Lucide vendored and emoji icons replaced.
4. Page frame (top frame, How it works, Related tools with four tiles, Help and details) rolled out by archetype.
5. Home and catalog.
