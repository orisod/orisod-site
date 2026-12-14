#!/usr/bin/env python3
"""Prove that scripts/sync_verbs.py --check passes on the real site and fails on each kind of broken copy.

Each case copies the verb source (assets/verbs/), the two /tools pages (the verb's colour comes from the tool's
category there), the manifest pages, the WhatsApp link generator (a frame page without a verb) and Compress Image
(a page outside the frame) into a temporary folder, breaks one thing and runs sync_verbs.py --check --root on it.
It also proves that --write adopts a page from scratch (its static icon replaced) with the same result as the
committed page, and that a second --write changes nothing.

    python scripts/test_sync_verbs.py
"""
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "sync_verbs.py"
sys.path.insert(0, str(ROOT / "scripts"))
import sync_verbs  # noqa: E402

MERGE, MERGE_ES = "merge-pdf/index.html", "es/merge-pdf/index.html"
WA, OTHER = "whatsapp-link-generator/index.html", "about/index.html"  # OTHER: never framed, not a tool
EXTRA = [WA, "es/whatsapp-link-generator/index.html", OTHER, "tools/index.html", "es/tools/index.html"]
HTML_REGION = re.compile(r"[ \t]*<!-- verb: start\..*?<!-- verb: end -->\n", re.S)
CSS_REGION = re.compile(r"/\* verbs\.css: start\..*?/\* verbs\.css: end \*/\n", re.S)
SPAN = re.compile(r'<span class="o-v-vs o-v-pdf">.*?</svg></span>', re.S)


def build(d):
    shutil.copytree(ROOT / sync_verbs.SOURCE_DIR, d / sync_verbs.SOURCE_DIR)
    for rel in list(json.loads((ROOT / sync_verbs.MANIFEST).read_text(encoding="utf-8"))["pages"]) + EXTRA:
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, d / rel)


def read(p):
    return p.read_text(encoding="utf-8").replace("\r\n", "\n")


def edit(d, rel, change):
    t = read(d / rel)
    new = change(t)
    assert new != t, f"test setup: the change did nothing to {rel}"
    (d / rel).write_text(new, encoding="utf-8", newline="\n")


def run(d, *args):
    p = subprocess.run([sys.executable, str(SCRIPT), "--root", str(d), *args], capture_output=True, text=True, encoding="utf-8")
    return p.returncode, p.stdout + p.stderr


def svg_of(verb):
    return re.sub(r"<!--.*?-->", "", (ROOT / sync_verbs.SOURCE_DIR / f"{verb}.svg").read_text(encoding="utf-8"), flags=re.S).strip()


def move_region(target):
    """Move the markup region to just after the first occurrence of target."""
    def change(t):
        block = HTML_REGION.search(t).group(0)
        t = t.replace(block, "", 1)
        return t.replace(target, target + "\n" + block, 1)
    return change


def copy_regions_to_wa(t):
    merge = read(ROOT / MERGE)
    css, html = CSS_REGION.search(merge).group(0), HTML_REGION.search(merge).group(0)
    return t.replace("/* site-nav.css: start", css + "/* site-nav.css: start", 1).replace(
        '<div class="o-frame-body">', '<div class="o-frame-body">\n' + html, 1)


CASES = [
    ("the site as committed", None, None),
    ("a manifest page without its verb", (MERGE, lambda t: HTML_REGION.sub("", CSS_REGION.sub("", t))),
     "merge-pdf/index.html: is listed in assets/verbs/pages.json but lacks its verb"),
    ("a manifest page missing one region (markup)", (MERGE_ES, lambda t: HTML_REGION.sub("", t)), "has only the css verb region"),
    ("a manifest page missing one region (CSS)", (MERGE, lambda t: CSS_REGION.sub("", t)), "has only the html verb region"),
    ("a region edited by hand (markup)", (MERGE, lambda t: t.replace('x="20" y="22" width="40"', 'x="21" y="22" width="40"', 1)),
     "out of date: merge-pdf/index.html"),
    ("a region edited by hand (CSS)", (MERGE_ES, lambda t: t.replace("--o-verb-size:96px", "--o-verb-size:120px", 1)),
     "out of date: es/merge-pdf/index.html"),
    ("a stale copy (the source changed)", ("css", lambda t: t.replace(".o-v-mg1{animation:o-v-mgl 3.6s", ".o-v-mg1{animation:o-v-mgl 3.5s", 1)),
     "out of date: merge-pdf/index.html"),
    ("a manifest verb that isn't defined", ("manifest", lambda t: t.replace('"es/merge-pdf/index.html": "merge"', '"es/merge-pdf/index.html": "fuse"', 1)),
     "gives es/merge-pdf/index.html the verb \"fuse\", which assets/verbs/verbs.json doesn't define"),
    ("two verb regions on one page", (MERGE, lambda t: (lambda b: t.replace(b, b + b, 1))(HTML_REGION.search(t).group(0))),
     "has 2 verb html start marker(s)"),
    ("a second verb outside the region", (MERGE_ES, lambda t: t.replace('<span id="dropzoneText">', SPAN.search(t).group(0) + '<span id="dropzoneText">', 1)),
     "has 2 verbs (a verb outside its region)"),
    ("two verbs inside the region", (MERGE, lambda t: (lambda s: t.replace(s, s + s, 1))(SPAN.search(t).group(0))),
     "has 2 verbs in its region"),
    ("the verb outside .o-frame-top", (MERGE, move_region("</h1>")), "has its verb outside .o-frame-top"),
    ("the verb in the frame but outside the idle upload zone", (MERGE_ES, move_region('<div class="o-when-active">')),
     "has its verb outside the idle upload zone"),
    ("the CSS region outside <style>", (MERGE, lambda t: (lambda b: t.replace(b, "", 1).replace("</head>", "<!--x-->\n" + b + "</head>", 1))(CSS_REGION.search(t).group(0))),
     "has its verbs.css region outside a single <style> element"),
    ("a page outside the manifest with a verb (regions)", (WA, copy_regions_to_wa),
     "whatsapp-link-generator/index.html: carries a verb but isn't in assets/verbs/pages.json"),
    ("a page outside the manifest with a verb (hand copy)", (OTHER, lambda t: t.replace("</main>", '<span class="o-v-vs o-v-image"></span>\n</main>', 1)),
     "about/index.html: carries a verb but isn't in assets/verbs/pages.json"),
    ("the wrong verb for the page", (MERGE, lambda t: t.replace(svg_of("merge"), svg_of("split"), 1)),
     "carries the split verb, but assets/verbs/pages.json gives it merge"),
    ("a manifest page with no idle upload zone (WhatsApp)", ("manifest", lambda t: t.replace('"es/merge-pdf/index.html": "merge"', '"es/merge-pdf/index.html": "merge",\n    "whatsapp-link-generator/index.html": "generate"', 1)),
     "is listed in assets/verbs/pages.json but lacks its verb"),
]


def apply(d, change):
    rel, fn = change
    if rel == "css":
        edit(d, sync_verbs.CSS_SOURCE, fn)
    elif rel == "manifest":
        edit(d, sync_verbs.MANIFEST, fn)
    else:
        edit(d, rel, fn)


def main():
    failed = 0
    for label, change, want in CASES:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            build(d)
            if change:
                apply(d, change)
            code, out = run(d, "--check")
        ok = (code == 0) if want is None else (code == 1 and want in out)
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}: --check {'passed' if code == 0 else 'failed'}"
              + ("" if ok else f" (expected {'a pass' if want is None else repr(want)})\n{out}"))
    extra = 0
    # --write: adopting a page that still has its static icon gives the committed page back; a second run changes nothing.
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        build(d)
        before = read(d / MERGE)
        icon = '<svg class="o-icon" data-lucide="folder-open" aria-hidden="true"></svg>'
        edit(d, MERGE, lambda t: HTML_REGION.sub(lambda m: re.match(r"[ \t]*", m.group(0)).group(0) + icon + "\n", CSS_REGION.sub("", t), count=1))
        code1, out1 = run(d, "--write")
        after = read(d / MERGE)
        same = after == before
        code2, out2 = run(d, "--write")
        code3, out3 = run(d, "--check")
        ok = code1 == 0 and same and icon not in after and code2 == 0 and "0 rewritten" in out2 and code3 == 0
        failed += not ok
        extra += 1
        print(f"  {'PASS' if ok else 'FAIL'}  --write adopts a page from scratch, replacing its static icon (same as committed: {same}),"
              f" and a second --write changes nothing" + ("" if ok else f"\n{out1}\n{out2}\n{out3}"))
    # --write on WhatsApp (no idle upload zone): refuses with a clear problem and writes nothing.
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        build(d)
        apply(d, CASES[-1][1])
        before = read(d / WA)
        code, out = run(d, "--write")
        ok = code == 1 and "has no idle upload zone (label.dropzone.o-when-idle) inside .o-frame-top" in out and read(d / WA) == before
        failed += not ok
        extra += 1
        print(f"  {'PASS' if ok else 'FAIL'}  --write leaves a page without an idle upload zone unchanged and reports it" + ("" if ok else f"\n{out}"))
    total = len(CASES) + extra
    print(f"{total - failed} of {total} sync_verbs tests passed." if not failed else f"{failed} test(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
