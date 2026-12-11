# Orisod 2.0: motion, card effect and catalog cards (decided 2026-11-15)

Supersedes these parts of `claude/orisod-2-archetype-mockups.md`: the "Animated verbs" use rule (verbs NOT in Related tools tiles) and the "Catalog" section (name-only pills). Everything else there still holds.

## Where each effect goes

- **3D tilt with gears:** every card that offers a choice of tool: Home category cards and tool cards, Tools catalog, Related tools. Own implementation (ideas from Fair Go PDF and Uiverse, no code copied).
- **Animated verbs:** the empty frame at the top of each tool page. In the blog, a guide shows the verb only when its tool has one.
- Related tools no longer use verbs (owner decision, 2026-11-15).

## Card effect spec

- Wrapper `.pr`: `perspective:900px`, `position:relative`; on hover or focus-within `z-index:3`. The tilt is triggered on the wrapper (avoids edge flicker).
- Card `.cd`: `transform-style:preserve-3d`; on hover or focus-within `transform:rotate3d(.5,1,0,24deg)`, border turns category color, soft shadow. Card is not clipped: it may overlap neighbors (owner likes it).
- Content layers lifted in Z: icon 34 px, name 22 px, description 14 px.
- Gears: two meshing gears in the lower right, opposite directions, 5 s linear, clipped to the card, invisible at rest, about 70% opacity on hover, rotation paused until hover. Gears never cover text.
- `@media (hover:none)` and `prefers-reduced-motion`: no tilt, no rotation. Keyboard works through `:focus-within`.

## Motion rules

150 ms for small changes (hover, focus), 300 ms for large ones (frame, panels), one curve `cubic-bezier(.2,.8,.2,1)`, no decorative loops outside verbs, reduced motion makes everything instant.

## Animated verbs, final rules

- Style: thin outline pages in category color, 3.6 s ease-in-out loop, CSS only inside inline SVG, aria-hidden, still frame with reduced motion.
- Optional per tool: declared in the tool's data. A tool without a verb keeps its static icon, with a soft entrance and no loop.
- Verb = an action, shared by tools (Merge PDF, Alternate and Mix Pages and Collage Maker share "merge"). Made: Merge, Split, Compress, Rotate, Crop, Extract, Sign, Generate, Convert. Next candidates: watermark, resize, blur, compare. New verbs are small SVGs added over time, most visited tools first.

## Catalog as description cards

Icon in tinted circle, tool name, one-line description (existing live copy; any shortening goes through the text audit), 4 columns on desktop (3, 2, 1 as the width shrinks). Subcategory groups are collapsible (native details; the first group of each category open; closed groups show a preview of the first tool names). Subcategories as in the archetype doc. Mockup: standalone interactive page "Orisod catalog" (desktop dark); light and mobile versions pending approval.

## Layout rules decided 2026-11-16 (Home, Tools, Related tools)

- Category order stays as the live site: Image, PDF, Utilities (both are the strength of the site).
- Columns adapt to width: `repeat(auto-fill,minmax(max(210px,(100% - 48px)/4),1fr))`, so up to 4, then 3, then 2.
- Up to about 560 px: 2 columns, no description, icon on the left and name on the right, low cards (about 76 px), no gears (no hover on touch).
- Home: 8 popular tools per category (4x2); the two extra per category (Rotate PDF Pages, Delete PDF Pages, Rotate Image, Watermark Adder, Color Picker & Converter, Read Aloud) are placeholders for the owner to confirm. Links read "See all Image tools" (category name plus arrow). Related tools: one row of 4.
- Interactive mockups: "Orisod catalog" and "Orisod home" standalone pages with light/dark toggle.

## Home copy approved by the text reviewer (2026-11-16)

Under the title: EN "Fast, simple and in your browser." / ES "Rápido, sencillo y en tu navegador." ("private" and "all" avoided as absolutes).
Trust strip: EN "Files processed in your browser", "No account required, no ads", "Free, supported by donations" / ES "Los archivos se procesan en tu navegador", "Sin cuenta ni anuncios", "Gratis, gracias a las donaciones".
Section links (sentence case): EN "See all image tools", "See all PDF tools", "See all utilities" / ES "Ver todas las herramientas de imagen", "Ver todas las herramientas de PDF", "Ver todas las utilidades".
Search field: EN "Search tools" / ES "Buscar herramientas".
Not yet audited: the Home H1 and meta stay as on the live site; the live "See all Image tools" link differs (capital I) and changes with the 2.0 rollout.
