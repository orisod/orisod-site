"""Prove that check_frame.py fails on every kind of problem it's meant to catch (CI: check-frame).

Builds a copy of the site in a temporary folder (the two frame pilots, Merge PDF and the WhatsApp link generator,
EN and ES, plus About EN and ES, a page that is never framed (it isn't a tool) and must be ignored, even though About
is given the shared stylesheet's comment that mentions <body class="o-frame">), checks that it passes, then
breaks it one way at a time and checks that each copy fails with the expected message.

    python scripts/test_check_frame.py
"""
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHECK = ROOT / "scripts" / "check_frame.py"
MERGE, MERGE_ES = "merge-pdf/index.html", "es/merge-pdf/index.html"
WA, WA_ES = "whatsapp-link-generator/index.html", "es/whatsapp-link-generator/index.html"
PLAIN, PLAIN_ES = "about/index.html", "es/about/index.html"  # never framed: not a tool
PAGES = (MERGE, MERGE_ES, WA, WA_ES, PLAIN, PLAIN_ES)
# A whole tile: the tilt card wrapper and the link inside it.
TILE = re.compile(r'\n[ \t]*<div class="o-pr">\s*<a class="o-tile o-cd" href="[^"]*">.*?</a>\s*</div>', re.S)
GEARS_OPEN = '<span class="o-gears" aria-hidden="true">'
GEARS = re.compile(r'<span class="o-gears" aria-hidden="true">.*?</span>', re.S)
SHARE = re.compile(r"<!-- share-tool: start\..*?<!-- share-tool: end -->\n", re.S)
HELP = re.compile(r'<details class="more o-help".*?</details>', re.S)
VERB = re.compile(r'<span class="o-v-vs o-v-pdf">.*?</svg></span>', re.S)


def build(d):
    for rel in PAGES:
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, d / rel)
    # A page that isn't in the frame but carries the stylesheet's comment naming <body class="o-frame">.
    edit(d, PLAIN, lambda t: t.replace("<style>", '<style>\n/* A page opts in with <body class="o-frame">. */', 1))


def edit(d, rel, change):
    """Apply a text change to a copied page, keeping that page's own line endings (a CRLF or an LF checkout)."""
    p = d / rel
    t = p.read_bytes().decode("utf-8")
    nl = "\r\n" if "\r\n" in t else "\n"
    new = change(t.replace("\r\n", "\n")).replace("\n", nl)
    assert new != t.replace("\r\n", "\n").replace("\n", nl), f"test setup: the change did nothing to {rel}"
    p.write_bytes(new.encode("utf-8"))


def drop_last_tile(t):
    tiles = list(TILE.finditer(t))
    last = tiles[-1]
    return t[:last.start()] + t[last.end():]


def add_fifth_tile(t):
    first = TILE.search(t)
    return t[:first.end()] + first.group(0) + t[first.end():]


def help_before_row(t):
    block = HELP.search(t).group(0)
    t = t.replace(block, "", 1)
    return t.replace('<div class="how-grid o-row">', block + '\n<div class="how-grid o-row">', 1)


def related_before_how(t):
    how = re.search(r'<section class="how o-panel".*?</section>', t, re.S).group(0)
    aside = re.search(r'<aside class="related-aside o-panel".*?</aside>', t, re.S).group(0)
    return t.replace(how, "@@HOW@@", 1).replace(aside, how, 1).replace("@@HOW@@", aside, 1)


def tile_after_h1(t):
    tile = TILE.search(t).group(0)
    return re.sub(r"(</h1>)", lambda m: m.group(1) + tile, t, count=1)


def in_aside(change):
    """Apply change to the Related tools <aside> only (the stylesheet's comment also names the tile markup)."""
    def apply(t):
        m = re.search(r'<aside class="related-aside o-panel".*?</aside>', t, re.S)
        return t[:m.start()] + change(m.group(0)) + t[m.end():]
    return apply


def unwrap_tile(t):
    tile = TILE.search(t)
    link = re.search(r"<a .*?</a>", tile.group(0), re.S).group(0)
    return t[:tile.start()] + "\n" + link + t[tile.end():]


def wrap_wrapper(t):
    tile = TILE.search(t)
    return t[:tile.start()] + "\n<div>" + tile.group(0) + "</div>" + t[tile.end():]


def drop_gears(t):
    return GEARS.sub("", t, count=1)


def gears_title(t):
    i = t.index(GEARS_OPEN) + len(GEARS_OPEN)
    j = t.index(">", i) + 1  # the end of the gears' <svg ...> tag
    return t[:j] + "<title>Gears</title>" + t[j:]


def after_h1(extra):
    return lambda t: re.sub(r"(</h1>)", lambda m: m.group(1) + extra, t, count=1)


def drop_one_step(t):
    return re.sub(r'(<ol class="o-steps">\s*<li>.*?</li>)\s*<li>.*?</li>', r"\1", t, count=1, flags=re.S)



def share_after_help(t):
    block = SHARE.search(t).group(0)
    t = t.replace(block, "", 1)
    return t.replace("</main>", block + "</main>", 1)


CASES = [
    ("the real pages", None, None),
    ("a missing tile (three in Related tools)", (MERGE, drop_last_tile), "3 a.o-tile in the Related tools block (want exactly 4)"),
    ("a fifth tile", (WA_ES, add_fifth_tile), "5 a.o-tile in the Related tools block (want exactly 4)"),
    ("Help and details before the row (wrong order)", (MERGE, help_before_row), "comes before"),
    ("Related tools before How it works (wrong order)", (WA, related_before_how), "aside.related-aside comes before .how.o-panel"),
    ("no .o-help", (MERGE_ES, lambda t: t.replace('class="more o-help"', 'class="more"', 1)), "0 details.more.o-help (want exactly 1)"),
    ("no .o-frame-top", (WA, lambda t: t.replace('class="o-frame-top"', 'class="o-frame-x"', 1)), "0 .o-frame-top (want exactly 1)"),
    ("no How it works panel", (MERGE, lambda t: t.replace('class="how o-panel"', 'class="how"', 1)), "0 .how.o-panel (want exactly 1)"),
    ("How it works without its steps", (MERGE, lambda t: t.replace('<ol class="o-steps">', "<ol>", 1)), "has no .o-steps list"),
    ("a tile outside Related tools", (WA, tile_after_h1), ".o-tile outside the Related tools block"),
    ("Help and details inside the row", (MERGE, lambda t: help_inside_row(t)), "details.more.o-help is inside the .o-row"),
    ("the Spanish twin not in the frame", (MERGE_ES, lambda t: re.sub(r'(?m)^<body class="o-frame">', "<body>", t, count=1)), "is in the page frame but es/merge-pdf/index.html isn't"),
    ("the Spanish twin missing", (MERGE_ES, "delete"), "its other-language page es/merge-pdf/index.html doesn't exist"),
    ("the Spanish twin linking another tool", (WA_ES, lambda t: t.replace('<a class="o-tile o-cd" href="/es/exif-remover/"', '<a class="o-tile o-cd" href="/es/resize-image/"', 1)), "differ in their Related tools tiles"),
    ("a tile that isn't a tilt card (no .o-cd)", (MERGE, lambda t: t.replace('class="o-tile o-cd"', 'class="o-tile"', 1)), "is not a tilt card (want a.o-tile.o-cd)"),
    ("a tile without its .o-pr wrapper", (WA, unwrap_tile), "is not the only child of a div.o-pr"),
    ("a .o-pr wrapper holding something besides its tile", (MERGE_ES, in_aside(lambda t: t.replace('<div class="o-pr">', '<div class="o-pr"><span></span>', 1))), "is not the only child of a div.o-pr"),
    ("a .o-pr wrapper not directly in the .o-tiles grid", (WA_ES, wrap_wrapper), "is not directly in the .o-tiles grid"),
    ("a tile without its gears", (MERGE, in_aside(drop_gears)), 'needs exactly one span.o-gears with aria-hidden="true"'),
    ("gears without aria-hidden", (WA, in_aside(lambda t: t.replace(GEARS_OPEN, '<span class="o-gears">', 1))), 'needs exactly one span.o-gears with aria-hidden="true"'),
    ("gears with a <title>", (MERGE_ES, in_aside(gears_title)), "have a <title> (they are decorative)"),
    ("gears outside a tile", (WA, after_h1(GEARS_OPEN + "<svg></svg></span>")), "1 .o-gears outside a Related tools tile"),
    ("a .o-pr wrapper without a tile", (MERGE, after_h1('<div class="o-pr"></div>')), "1 .o-pr without a Related tools tile in it"),
    ("the Spanish twin with a step less", (WA_ES, drop_one_step), "differ in their How it works steps"),
    ("no <main> around the frame", (MERGE, lambda t: re.sub(r"(?m)^<main>", "<div>", t, count=1)), "0 <main> elements (want 1)"),
    # The share button: exactly one, generated, after the row and before Help and details.
    ("no share button", (MERGE, lambda t: SHARE.sub("", t, count=1)), "0 div.share-tool (the share button) (want exactly 1)"),
    ("two share buttons", (WA, lambda t: t.replace(SHARE.search(t).group(0), SHARE.search(t).group(0) * 2, 1)), "2 div.share-tool (the share button) (want exactly 1)"),
    ("a hand-made share button (not the generated region)", (MERGE_ES, lambda t: t.replace("<!-- share-tool: start. Generated", "<!-- share tool, copied by hand", 1)), "0 generated share-tool regions (want exactly 1"),
    ("the share button inside the row", (WA_ES, lambda t: (lambda b: t.replace(b, "", 1).replace("</aside>", "</aside>\n" + b, 1))(SHARE.search(t).group(0))), "the share button (div.share-tool) is inside the .o-row"),
    ("the share button after Help and details", (MERGE, share_after_help), "details.more.o-help comes before div.share-tool"),
    # The animated verb (scripts/sync_verbs.py): at most one, inside .o-frame-top, in both languages or neither.
    ("two animated verbs", (MERGE, lambda t: (lambda v: t.replace(v, v * 2, 1))(VERB.search(t).group(0))), "2 animated verbs (span.o-v-vs; want at most 1)"),
    ("an animated verb outside the frame", (MERGE_ES, lambda t: (lambda v: t.replace(v, "", 1).replace("</h1>", "</h1>" + v, 1))(VERB.search(t).group(0))), "the animated verb (span.o-v-vs) is outside .o-frame-top"),
    ("an animated verb in English only", (MERGE_ES, lambda t: VERB.sub("", t, count=1)), "differ in their animated verbs: 1 vs 0"),
    ("an animated verb on WhatsApp's frame outside its top", (WA, lambda t: (lambda v: t.replace("</aside>", "</aside>" + v, 1))(VERB.search(read_merge()).group(0))), "the animated verb (span.o-v-vs) is outside .o-frame-top"),
]


def catalog(*tools):
    """A /tools and /es/tools page listing these tools as cards (the rollout-complete rule reads only the card links)."""
    def page(prefix):
        cards = "".join(f'<a class="card tool-card" href="{prefix}{slug}/">x</a>\n' for slug in tools)
        return f"<!doctype html><html><head><title>t</title></head><body><main><h1>Tools</h1>\n{cards}</main></body></html>\n"
    def apply(d):
        for rel, prefix in (("tools/index.html", "/"), ("es/tools/index.html", "/es/")):
            (d / rel).parent.mkdir(parents=True, exist_ok=True)
            (d / rel).write_text(page(prefix), encoding="utf-8")
    return apply


# The "rollout complete" switch (ROLLOUT_COMPLETE in check_frame.py, off in this PR): --rollout-complete turns it on
# for one run. With it on, every tool on /tools must be in the frame; with it off, a tool outside the frame is fine.
FRAMED = ("merge-pdf", "whatsapp-link-generator")
ROLLOUT_CASES = [
    ("rollout switch off: a /tools tool outside the frame is allowed", catalog(*FRAMED, "about"), (), None),
    ("rollout switch on: every /tools tool in the frame", catalog(*FRAMED), ("--rollout-complete",), None),
    ("rollout switch on: a /tools tool outside the frame", catalog(*FRAMED, "about"), ("--rollout-complete",),
     "about/index.html: is a tool on /tools/ but isn't in the page frame"),
    ("rollout switch on: a /tools card without a page", catalog(*FRAMED, "no-such-tool"), ("--rollout-complete",),
     "tools/index.html lists /no-such-tool/, which has no page"),
    ("rollout switch on: no /tools page to list the tools", lambda d: None, ("--rollout-complete",),
     "tools/index.html: missing, so the rollout-complete rule can't list the tools"),
]


def read_merge():
    return (ROOT / MERGE).read_bytes().decode("utf-8").replace("\r\n", "\n")


def help_inside_row(t):
    block = HELP.search(t).group(0)
    t = t.replace(block, "", 1)
    return t.replace("</aside>", "</aside>\n" + block, 1)


def run(d, *args):
    p = subprocess.run([sys.executable, str(CHECK), "--root", str(d), *args], capture_output=True, text=True, encoding="utf-8")
    return p.returncode, p.stdout + p.stderr


def main():
    failed = 0
    for label, change, want in CASES:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            build(d)
            if change:
                rel, fn = change
                if fn == "delete":
                    (d / rel).unlink()
                else:
                    edit(d, rel, fn)
            code, out = run(d)
        ok = (code == 0) if want is None else (code == 1 and want in out)
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}: check_frame {'passed' if code == 0 else 'failed'}"
              + ("" if ok else f" (expected {'a pass' if want is None else repr(want)})\n{out}"))
    for label, setup, args, want in ROLLOUT_CASES:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            build(d)
            setup(d)
            code, out = run(d, *args)
        ok = (code == 0) if want is None else (code == 1 and want in out)
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}: check_frame {'passed' if code == 0 else 'failed'}"
              + ("" if ok else f" (expected {'a pass' if want is None else repr(want)})\n{out}"))
    # The switch ships off: the constant itself must be False until the PR that frames the last tool.
    switch = re.search(r"^ROLLOUT_COMPLETE = (\w+)$", CHECK.read_text(encoding="utf-8"), re.M)
    off = bool(switch) and switch.group(1) == "False"
    failed += not off
    print(f"  {'PASS' if off else 'FAIL'}  the rollout-complete switch ships off (ROLLOUT_COMPLETE = {switch.group(1) if switch else '?'})")
    total = len(CASES) + len(ROLLOUT_CASES) + 1
    print(f"{total - failed} of {total} check_frame tests passed." if not failed else f"{failed} test(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
