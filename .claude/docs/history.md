> Split from CLAUDE.md on 2026-12-07, moved word for word. This file holds records only, not rules: text moved out of CLAUDE.md that is due to be deleted in the next cleanup PR. Don't follow it as current guidance.

**The self-hosting series is complete (2026-10-29):** no page needs an outside script host any more. A check of all 314 production pages and a headless load of 56 of them (every tool family, EN and ES) found no outside host contacted except orisod.goatcounter.com. The tools' third-party libraries moved off the CDNs one PR per group of libraries. The order was: small utilities first (spark-md5, qrcodejs, suncalc, turndown, turndown-plugin-gfm, done 2026-10-28), then pdf-lib (done 2026-10-28), PDF.js (with its worker, done 2026-10-28), the jsPDF family (jsPDF, jspdf-autotable, html2canvas, JSZip, done 2026-10-28), the Office libraries (docx, mammoth, SheetJS, done 2026-10-28), heic2any (unmodified, with the libheif/libde265 LGPL texts and a link to their source, done 2026-10-28), Tesseract (worker, the 3 LSTM `.wasm.js` core variants and the eng/spa language data, done 2026-10-28), and finally the privacy pages, the OCR FAQ and the open-source notice (PR 8, 2026-10-29; the strict guard itself landed with Tesseract). Since PR 8, `/privacy/` says the libraries and OCR PDF's engine and language data are served from orisod.com, OCR PDF's FAQ says its language data comes from orisod.com, and About (EN+ES, under "Your files stay on your device") has an open-source paragraph linking heic2any's `NOTICE.txt`, the libheif and libde265 source archives and the manifest. Library versions stayed as they were during the move; upgrades are separate PRs (the first: jsPDF 2.5.1 to 4.2.1 with autotable 3.8.4 to 5.0.9, 2026-11-01).

**Correction (2026-08-23): the note that used to be here ("Logo removed for now... reverted to plain text branding... do not re-attempt logo integration") was stale.** It described the state right after the first attempt was reverted (commit `04c4e6d`, 2026-08-03) for a transparent-background problem, but a fixed version was tested and then approved for site-wide rollout two weeks later (`a6e8067` "TEST: swap favicon + nav icon + hero logo on homepage (EN only)" → `39e60f4` "Roll out logo/icon refresh site-wide (approved from homepage test)", both 2026-08-17). Nobody updated this section afterward, so it kept contradicting the **Site-wide navigation** section below, which has correctly described the nav bar as including a **logo** all along. The logo is intentional and live: the two-gear icon (small icon + "Orisod" text) in every page's nav bar, and the full wordmark in the Home page hero, in both languages — About does not have a hero logo. Don't remove any of this without being asked.

- **`.theme-toggle` CSS must be self-contained, including an explicit `margin:0`.** Every tool page defines its own generic `button, .back{...}` rule for that tool's action button (e.g. "Compress Image"), and that bare `button` element selector applies to *every* `<button>` on the page — including the nav's `<button class="theme-toggle">`. Class selectors on `.theme-toggle` (like `display`, `padding`, `background`) already win over the element selector on specificity, but `margin` is a property the tool's generic `button` rule sets and `.theme-toggle` didn't use to set, so it fell through unopposed and visibly misaligned the toggle relative to the EN/ES pills next to it. The standard `.theme-toggle` rule now is: `box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:30px;margin:0;padding:0 9px;background:var(--card-bg);border:1px solid var(--border);border-radius:6px;color:var(--text);cursor:pointer;font-size:15px;line-height:1;` — and `.lang-flag` uses the matching box model (`box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 10px;...`) so both sit on an identical height/baseline regardless of being an `<a>`/`<span>` vs a `<button>`. When propagating the nav to a tool page, always use these exact rules rather than copying the tool page's pre-existing `.lang-flag`/theme styles verbatim.

## Nav/theming propagation — status: done

The shared nav bar + light/dark theming (see **Site-wide navigation** and 
**Theming** above) has been propagated to every page: Home, All Tools, 
About, Privacy, and the 36 tools of the time in both English and Spanish 
(every page added since carries the same pattern). Two bugs surfaced and were fixed during this rollout, kept 
here as a record so they don't get reintroduced:

- **/tools nav links:** it originally showed only "All Tools" instead of 
  all 4 links — since fixed, then further revised per the `/tools` 
  exception documented in Site-wide navigation (that page's top nav now 
  omits category links entirely, since the filter pills below duplicate 
  them).
- **`.theme-toggle` misalignment:** on tool pages specifically (not the 
  base pages), the toggle button sat visibly lower than the EN/ES pills 
  next to it. Root cause and the permanent fix are documented in the 
  Theming section's `.theme-toggle` bullet — every propagated page now 
  uses that exact CSS.
