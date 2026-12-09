#!/usr/bin/env python3
"""Fail if a link in the generated footer points at a page (or a section) that doesn't exist.

Reads every href of the footer region sync_footer.py generates for every page (the 404's Spanish copy in its
<template> included) and checks each distinct internal target once: /x/ must be a folder with an index.html (/ the homepage), and /x/#name must also have an element
with id="name" on that page (the /tools sections #image, #pdf and #utility). Links to other hosts (the source code
on GitHub) aren't checked here.

A footer link to a page that is planned but not built yet must be listed, exactly, in ALLOWLIST (owner decision:
orisod-2 isn't deployed while such pages are built). The list is empty since the FAQ pages were built (2026-12-09):
every page the footer links exists. The check also fails when an allowlisted page now exists, or is no longer linked
from the footer, so the list can only shrink as the pages are built. --planned PATH adds a path for one run (the
tests use it to prove those two failures while ALLOWLIST is empty).

    python scripts/check_footer_links.py [--root DIR] [--planned PATH ...]
"""

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_footer import REPO_ROOT, Source, pages  # noqa: E402

# Footer links to pages that are planned but not built yet (empty since the FAQ pages were built, 2026-12-09).
# THIS LIST MUST BE EMPTY BEFORE orisod-2 IS MERGED INTO main: every page here has to exist by then.
ALLOWLIST = ()

HREF = re.compile(r'<a\b[^>]*\bhref="([^"]*)"')


def target_file(root, path):
    return root / (path.lstrip("/") + "index.html") if path.endswith("/") else root / path.lstrip("/")


def check(root, planned=ALLOWLIST):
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
            if path in planned:
                linked.add(path)
                continue
            f = target_file(root, path)
            if not f.is_file():
                problems.append(f"{rel}: the footer links {href}, but {f.relative_to(root).as_posix()} doesn't exist "
                                "(build the page, fix the link, or, for a planned page, add it to ALLOWLIST)")
            elif anchor and not re.search(rf'\bid="{re.escape(anchor)}"', f.read_text(encoding="utf-8")):
                problems.append(f"{rel}: the footer links {href}, but {f.relative_to(root).as_posix()} has no id=\"{anchor}\"")
    for path in planned:
        if target_file(root, path).is_file():
            problems.append(f"ALLOWLIST has {path}, which exists now: remove it from the list in scripts/check_footer_links.py")
        elif path not in linked:
            problems.append(f"ALLOWLIST has {path}, which the footer no longer links: remove it from the list")
    return problems, (len(targets), len(page_list))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(REPO_ROOT), help="site root (default: this repo)")
    ap.add_argument("--planned", nargs="+", default=(), metavar="PATH", help="treat these paths as planned pages too, for this run (used by the tests)")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    planned = tuple(ALLOWLIST) + tuple(args.planned)
    problems, (n, n_pages) = check(Path(args.root), planned)
    if problems:
        print("Footer link problems found:")
        print("\n".join(f"  - {p}" for p in problems))
        return 1
    if planned:
        print(f"OK: {n} internal footer links on {n_pages} page(s) lead to existing pages and sections; "
              f"{len(planned)} allowlisted planned page(s) ({', '.join(planned)}) still to build. "
              "The allowlist must be empty before orisod-2 merges into main.")
    else:
        print(f"OK: {n} internal footer links on {n_pages} page(s) lead to existing pages and sections; "
              "the allowlist of planned pages is empty.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
