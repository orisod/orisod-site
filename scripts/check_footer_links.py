#!/usr/bin/env python3
"""Fail if a link in the generated footer points at a page (or a section) that doesn't exist.

Reads every href of the footer region sync_footer.py generates for every page (the 404's Spanish copy in its
<template> included) and checks each distinct internal target once: /x/ must be a folder with an index.html (/ the homepage), and /x/#name must also have an element
with id="name" on that page (the /tools sections #image, #pdf and #utility). Links to other hosts (the source code
on GitHub) aren't checked here.

The footer links a few pages that don't exist yet (owner decision: orisod-2 isn't deployed while they're built).
They are listed, exactly, in ALLOWLIST. The check also fails when an allowlisted page now exists, or is no longer
linked from the footer, so the list can only shrink as the pages are built.

    python scripts/check_footer_links.py [--root DIR]
"""

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_footer import REPO_ROOT, Source, pages  # noqa: E402

# Footer links to pages that are planned but not built yet.
# THIS LIST MUST BE EMPTY BEFORE orisod-2 IS MERGED INTO main: every page here has to exist by then.
ALLOWLIST = (
    "/faq/", "/es/faq/",
    "/site-map/", "/es/site-map/",
    "/contact/", "/es/contact/",
)

HREF = re.compile(r'<a\b[^>]*\bhref="([^"]*)"')


def target_file(root, path):
    return root / (path.lstrip("/") + "index.html") if path.endswith("/") else root / path.lstrip("/")


def check(root):
    """(problems, number of distinct internal targets checked)."""
    source = Source(root)
    if source.problems:
        return [f"the footer sources have problems (run scripts/check_footer_sync.py): {p}" for p in source.problems], (0, 0)
    problems, targets, linked, seen = [], set(), set(), set()
    page_list = list(pages(root))
    for rel in page_list:
        for href in HREF.findall(source.region("html", rel)):
            if href in seen:
                continue  # each distinct link is checked once, named with the first page that has it
            seen.add(href)
            if re.match(r"https?://", href):
                if not href.startswith("https://"):
                    problems.append(f"{rel}: the footer links {href} over plain http")
                continue
            if not href.startswith("/"):
                problems.append(f"{rel}: the footer link {href} isn't root-absolute")
                continue
            path, _, anchor = href.partition("#")
            targets.add(href)
            if path in ALLOWLIST:
                linked.add(path)
                continue
            f = target_file(root, path)
            if not f.is_file():
                problems.append(f"{rel}: the footer links {href}, but {f.relative_to(root).as_posix()} doesn't exist "
                                "(build the page, fix the link, or, for a planned page, add it to ALLOWLIST)")
            elif anchor and not re.search(rf'\bid="{re.escape(anchor)}"', f.read_text(encoding="utf-8")):
                problems.append(f"{rel}: the footer links {href}, but {f.relative_to(root).as_posix()} has no id=\"{anchor}\"")
    for path in ALLOWLIST:
        if target_file(root, path).is_file():
            problems.append(f"ALLOWLIST has {path}, which exists now: remove it from the list in scripts/check_footer_links.py")
        elif path not in linked:
            problems.append(f"ALLOWLIST has {path}, which the footer no longer links: remove it from the list")
    return problems, (len(targets), len(page_list))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(REPO_ROOT), help="site root (default: this repo)")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    problems, (n, n_pages) = check(Path(args.root))
    if problems:
        print("Footer link problems found:")
        print("\n".join(f"  - {p}" for p in problems))
        return 1
    print(f"OK: {n} internal footer links on {n_pages} page(s) lead to existing pages and sections; "
          f"{len(ALLOWLIST)} allowlisted planned page(s) ({', '.join(ALLOWLIST)}) still to build. "
          "The allowlist must be empty before orisod-2 merges into main.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
