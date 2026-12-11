#!/usr/bin/env python3
"""Fail if any page's generated footer differs from its source, is missing, or breaks a footer rule.

Orisod 2.0 generates the site footer from one source, assets/footer/ (template, CSS, strings) plus the vendored
Lucide icons and the switch's script (assets/footer/site-footer.js), and copies it into four marked regions of every
page (see scripts/sync_footer.py for the markers).
This check (CI: check-footer-sync) fails on:

- a region that isn't what sync_footer.py would write (line endings aside): a source changed without
  `python scripts/sync_footer.py --write`, or a page's copy edited by hand
- broken regions: a marker missing or repeated, the end before the start, a page without all four regions, the
  CSS region outside a single <style>, the head, footer or script region inside a <style> or <script>, the script
  region not right after the site-nav.js region (on the 404 page, the script that swaps the Spanish footer in must
  come before it), the head region not in <head> right after the theme script; a page without the head region (the
  script that collapses the strip before the first frame) is out of date
- a page without the generated footer (every page carries it; a new page needs it too)
- a page whose <meta charset="utf-8"> is missing from <head> or ends past its first 1024 bytes (counted as
  published: LF, UTF-8), where browsers stop looking for it; the OK line prints the smallest margin
- a page that still has an old footer (class site-footer or footer-*) or a second <footer>, its footer inside
  <main> or not right after it, .site-footer / .footer-* selectors in its CSS, or anything visible after the footer
  (only scripts, comments and Calendar generator's hidden dialog may follow it)
- a language link that isn't the page's hreflang counterpart (its <link rel="alternate">), or the current language
  written as a link (it must be plain text with aria-current="true"); on the 404 page, which has no counterpart,
  an English footer linking /es/ and a Spanish copy in <template id="siteFooter-es"> linking /, plus the page
  script that swaps it in
- a source that would break pages: </style> or a marker in the CSS, </script>, <!--, a marker, a comment after code
  or another storage key than orisod-footer-strip in site-footer.js, a template section missing, an icon that
  isn't vendored, strings.json without the same keys in en and es (or a provisional key that doesn't exist)
- footer tokens that differ from assets/css/orisod.css: every --o- value the footer CSS carries must equal the same
  token there, in dark and light theme, and every var(--o-...) it uses must be one it carries

scripts/check_footer_links.py checks the links themselves.

    python scripts/check_footer_sync.py [--root DIR]
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_footer import REPO_ROOT, run  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(REPO_ROOT), help="site root (default: this repo)")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    code, lines = run(Path(args.root), check=True)
    if code:
        print("Site footer problems found:")
        print("\n".join(lines))
        return 1
    print("OK: " + lines[-1])
    return 0


if __name__ == "__main__":
    sys.exit(main())
