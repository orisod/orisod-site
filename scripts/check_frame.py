#!/usr/bin/env python3
"""Fail if a tool page in the Orisod 2.0 page frame doesn't have the frame's structure (CI: check-frame).

A page opts into the frame with <body class="o-frame"> (see "Page frame" in .claude/docs/orisod-2.md). Every such
page, in English and in Spanish, must have, inside <main> and in this order:

    1. the H1;
    2. the frame: exactly one .o-frame-top holding one .o-frame-body (the tool);
    3. the bottom row: exactly one .o-row holding "How it works" (exactly one .how.o-panel, with its .o-steps list)
       and then Related tools (exactly one aside.related-aside.o-panel with exactly four a.o-tile, and no .o-tile
       anywhere else on the page); each tile is a tilt card (the 3D tilt with gears, "Tilt cards" in
       assets/css/orisod.css): an a.o-tile.o-cd that is the only child of a div.o-pr standing directly in the .o-tiles
       grid, holding exactly one span.o-gears with aria-hidden="true" and its <svg> (no <title>); no .o-pr or
       .o-gears anywhere else;
    4. Help and details: exactly one details.more.o-help, after the row.

The page frame is copied by hand for now (only its CSS, tiles and icons are generated), so this check is what keeps
the structure from drifting while the frame is rolled out tool by tool. Both languages must match: an English frame
page needs its /es/ twin in the frame too, and the twin must have the same structure (the same components in the
same order, the same number of steps, and tiles linking to the same tools, /es/ aside).

    python scripts/check_frame.py              check every frame page
    python scripts/check_frame.py --root DIR   check a copy of the site (used by scripts/test_check_frame.py)

scripts/test_check_frame.py proves it fails on each kind of problem. verify_new_content.py runs it too.
"""
import argparse
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

SKIP_DIRS = {".git", ".github", ".claude", "assets", "docs", "scripts", "audit", "node_modules", "prototypes", "claude"}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
FRAME_BODY = re.compile(r'<body\b[^>]*\bclass="[^"]*\bo-frame\b')
# Comments, styles and scripts are taken out before looking for the <body> tag: the shared stylesheet's own comment
# says "A page opts in with <body class="o-frame">", which must not count as opting in.
NOT_MARKUP = re.compile(r"<!--.*?-->|<style\b.*?</style>|<script\b.*?</script>", re.S | re.I)


def in_frame(text):
    return bool(FRAME_BODY.search(NOT_MARKUP.sub("", text)))


class Element:
    def __init__(self, tag, attrs, parent, index):
        self.tag = tag
        self.attrs = dict(attrs)
        self.classes = set((self.attrs.get("class") or "").split())
        self.parent = parent
        self.index = index  # document order

    def has(self, *classes):
        return all(c in self.classes for c in classes)

    def inside(self, other):
        p = self.parent
        while p is not None:
            if p is other:
                return True
            p = p.parent
        return False


class Tree(HTMLParser):
    """Every element with its parent and document order. <template> content and scripts are left out."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.elements = []
        self.stack = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if self.skip:
            if tag == "template":
                self.skip += 1
            return
        if tag == "template":
            self.skip = 1
            return
        el = Element(tag, attrs, self.stack[-1] if self.stack else None, len(self.elements))
        self.elements.append(el)
        if tag not in VOID:
            self.stack.append(el)

    def handle_startendtag(self, tag, attrs):
        if self.skip:
            return
        self.elements.append(Element(tag, attrs, self.stack[-1] if self.stack else None, len(self.elements)))

    def handle_endtag(self, tag):
        if self.skip:
            if tag == "template":
                self.skip -= 1
            return
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break


def pages(root):
    for p in sorted(root.rglob("index.html")):
        rel = p.relative_to(root)
        if not set(rel.parts[:-1]) & SKIP_DIRS:
            yield rel.as_posix(), p


def structure(text):
    """(problems, signature) for one frame page. The signature is compared with the other language's."""
    tree = Tree()
    tree.feed(text)
    els = tree.elements
    problems = []

    def find(pred):
        return [e for e in els if pred(e)]

    mains = find(lambda e: e.tag == "main")
    main = mains[0] if len(mains) == 1 else None
    if not main:
        problems.append(f"{len(mains)} <main> elements (want 1)")

    def one(label, pred):
        found = find(pred)
        if len(found) != 1:
            problems.append(f"{len(found)} {label} (want exactly 1)")
            return None
        if main and not found[0].inside(main):
            problems.append(f"{label} is outside <main>")
        return found[0]

    h1 = one("<h1>", lambda e: e.tag == "h1")
    top = one(".o-frame-top", lambda e: e.has("o-frame-top"))
    body = one(".o-frame-body", lambda e: e.has("o-frame-body"))
    row = one(".o-row", lambda e: e.has("o-row"))
    how = one(".how.o-panel", lambda e: e.has("how", "o-panel"))
    related = one("aside.related-aside.o-panel", lambda e: e.tag == "aside" and e.has("related-aside", "o-panel"))
    help_ = one("details.more.o-help", lambda e: e.tag == "details" and e.has("more", "o-help"))

    if top and body and not body.inside(top):
        problems.append(".o-frame-body is not inside .o-frame-top")
    steps = find(lambda e: e.has("o-steps"))
    if how and not [s for s in steps if s.inside(how)]:
        problems.append('"How it works" (.how.o-panel) has no .o-steps list')
    step_count = 0
    if how:
        lists = [s for s in steps if s.inside(how)]
        if lists:
            step_count = len([e for e in els if e.tag == "li" and e.parent is lists[0]])
    for label, el in (("the .how.o-panel", how), ("the aside.related-aside.o-panel", related)):
        if el and row and not el.inside(row):
            problems.append(f"{label} is not inside the .o-row")
    if help_ and row and help_.inside(row):
        problems.append("details.more.o-help is inside the .o-row (it goes under it, full width)")

    tiles = find(lambda e: e.tag == "a" and e.has("o-tile"))
    stray = find(lambda e: e.has("o-tile") and not (e.tag == "a" and related and e.inside(related)))
    if stray:
        problems.append(f"{len(stray)} .o-tile outside the Related tools block (or not an <a>)")
    in_related = [t for t in tiles if related and t.inside(related)]
    if related and len(in_related) != 4:
        problems.append(f"{len(in_related)} a.o-tile in the Related tools block (want exactly 4)")

    def children(parent):
        return [e for e in els if e.parent is parent]

    for tile in in_related:
        name = tile.attrs.get("href", "?")
        wrap = tile.parent
        if not tile.has("o-cd"):
            problems.append(f"tile {name} is not a tilt card (want a.o-tile.o-cd)")
        if wrap is None or wrap.tag != "div" or not wrap.has("o-pr") or children(wrap) != [tile]:
            problems.append(f"tile {name} is not the only child of a div.o-pr (the tilt card wrapper)")
        elif not (wrap.parent is not None and wrap.parent.has("o-tiles")):
            problems.append(f"the div.o-pr of tile {name} is not directly in the .o-tiles grid")
        gears = [c for c in children(tile) if c.has("o-gears")]
        if (len(gears) != 1 or gears[0].tag != "span" or gears[0].attrs.get("aria-hidden") != "true"
                or not [c for c in children(gears[0]) if c.tag == "svg"]):
            problems.append(f'tile {name} needs exactly one span.o-gears with aria-hidden="true" holding the gears <svg>')
        elif [e for e in els if e.tag == "title" and e.inside(gears[0])]:
            problems.append(f"the gears of tile {name} have a <title> (they are decorative)")
    tile_set = set(map(id, in_related))
    stray_wrap = find(lambda e: e.has("o-pr") and not [c for c in children(e) if id(c) in tile_set])
    if stray_wrap:
        problems.append(f"{len(stray_wrap)} .o-pr without a Related tools tile in it")
    stray_gears = find(lambda e: e.has("o-gears") and not (e.parent is not None and id(e.parent) in tile_set))
    if stray_gears:
        problems.append(f"{len(stray_gears)} .o-gears outside a Related tools tile")

    order = [("the <h1>", h1), (".o-frame-top", top), (".how.o-panel", how), ("aside.related-aside", related),
             ("details.more.o-help", help_)]
    present = [(n, e) for n, e in order if e is not None]
    for (n1, e1), (n2, e2) in zip(present, present[1:]):
        if e1.index > e2.index:
            problems.append(f"{n2} comes before {n1} (want: H1, frame, How it works, Related tools, Help and details)")
            break

    hrefs = tuple(t.attrs.get("href", "") for t in in_related)
    signature = {
        "components": tuple(n for n, _ in present),
        "steps": step_count,
        "tiles": tuple(re.sub(r"^/es/", "/", h) for h in hrefs),
    }
    return problems, signature


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent), help="site root (default: the checkout)")
    root = Path(ap.parse_args().root).resolve()

    frame = {}
    texts = {}
    for rel, p in pages(root):
        text = p.read_bytes().decode("utf-8")
        texts[rel] = text
        if in_frame(text):
            frame[rel] = structure(text)

    problems = []
    for rel, (probs, _) in frame.items():
        problems += [f"{rel}: {m}" for m in probs]
    for rel, (_, sig) in frame.items():
        twin = rel[3:] if rel.startswith("es/") else "es/" + rel
        if twin not in texts:
            problems.append(f"{rel}: its other-language page {twin} doesn't exist")
        elif twin not in frame:
            problems.append(f"{rel}: is in the page frame but {twin} isn't (both languages move together)")
        elif not rel.startswith("es/"):
            other = frame[twin][1]
            for key, what in (("components", "components"), ("steps", "How it works steps"), ("tiles", "Related tools tiles")):
                if sig[key] != other[key]:
                    problems.append(f"{rel} and {twin} differ in their {what}: {list(sig[key]) if isinstance(sig[key], tuple) else sig[key]} "
                                    f"vs {list(other[key]) if isinstance(other[key], tuple) else other[key]}")

    if problems:
        print("Page frame problems:")
        for m in problems:
            print("  - " + m)
        print(f"{len(problems)} problem(s) on {len(frame)} frame page(s).")
        return 1
    print(f"OK: {len(frame)} page(s) in the page frame ({', '.join(sorted(frame))}) each have the H1, one .o-frame-top, "
          f"one .o-row with How it works and Related tools (exactly four tiles, none elsewhere) and Help and details after it, "
          f"in that order, inside <main>; every frame page has its other-language twin in the frame with the same structure.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
