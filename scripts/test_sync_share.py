#!/usr/bin/env python3
"""Prove that scripts/sync_share.py --check passes on the real site and fails on each kind of broken copy.

Each case copies the share source (assets/share/), the manifest pages and one page without the button into a
temporary folder, breaks one thing and runs sync_share.py --check --root on it. It also proves that --write is
idempotent, that it adopts a manifest page from scratch with the same result as the committed page, and that the
no-JavaScript links equal what the script's encodeURIComponent builds (with Node, when Node is installed).

    python scripts/test_sync_share.py
"""
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "sync_share.py"
sys.path.insert(0, str(ROOT / "scripts"))
import sync_share  # noqa: E402

OTHER = "compress-image/index.html"  # a page without the button
MERGE, WA, HEBREW_ES = "merge-pdf/index.html", "whatsapp-link-generator/index.html", "es/hebrew-calendar-generator/index.html"
HTML_REGION = re.compile(r"<!-- share-tool: start\..*?<!-- share-tool: end -->\n", re.S)
ALL_REGIONS = re.compile(r"(?:/\* share-tool\.css: start\..*?/\* share-tool\.css: end \*/\n"
                         r"|<!-- share-tool(?:\.js)?: start\..*?<!-- share-tool(?:\.js)?: end -->\n\n?)", re.S)


def build(d):
    shutil.copytree(ROOT / sync_share.SOURCE_DIR, d / sync_share.SOURCE_DIR)
    for rel in json.loads((ROOT / sync_share.MANIFEST).read_text(encoding="utf-8"))["pages"] + [OTHER]:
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


def copy_regions_to_other(d):
    t = read(d / MERGE)
    regions = ALL_REGIONS.findall(t)
    edit(d, OTHER, lambda o: o.replace("/* site-nav.css: start", regions[0] + "/* site-nav.css: start", 1)
         .replace("</main>", regions[1] + "</main>", 1).replace("<!-- site-nav.js: start", regions[2] + "<!-- site-nav.js: start", 1))


CASES = [
    ("the site as committed", None, None),
    ("a manifest page without the button", (MERGE, lambda t: ALL_REGIONS.sub("", t)), "merge-pdf/index.html: is listed in assets/share/pages.json but lacks the share button"),
    ("a region edited by hand", (WA, lambda t: t.replace(">Share on X<", ">Post on X<", 1)), "out of date: whatsapp-link-generator/index.html"),
    ("a stale share link (another H1)", (MERGE, lambda t: t.replace("<h1>Merge PDF</h1>", "<h1>Merge PDFs</h1>", 1)), "out of date: merge-pdf/index.html"),
    ("a page outside the manifest with the regions", ("other", copy_regions_to_other), "compress-image/index.html: carries the share button but isn't in assets/share/pages.json"),
    ("a page outside the manifest with a hand copy", (OTHER, lambda t: t.replace("</main>", '<div class="share-tool" id="shareTool"></div>\n</main>', 1)), "compress-image/index.html: carries a hand-copied share button"),
    ("two buttons on one page", (HEBREW_ES, lambda t: t.replace(HTML_REGION.search(t).group(0), HTML_REGION.search(t).group(0) * 2, 1)), "has 2 share-tool html start marker(s)"),
    ("a second button outside the regions", (WA, lambda t: t.replace("</main>", '<div id="shareTool"></div>\n</main>', 1)), "has a second share button outside its regions"),
    ("the button after Help and details", (MERGE, lambda t: (lambda b: t.replace(b, "", 1).replace("</main>", b + "</main>", 1))(HTML_REGION.search(t).group(0))), "has its share-tool region after \"Help and details\""),
    ("the script region not before site-nav.js", (WA, lambda t: t.replace("<!-- share-tool.js: end -->\n", "<!-- share-tool.js: end -->\n<script></script>\n", 1)), "doesn't have its share-tool.js region right before the site-nav.js region"),
    ("strings with different keys in en and es", ("strings", lambda t: t.replace('"copy_fail"', '"copy_failed"', 1)), "must hold only en and es, with the same keys"),
    ("a manifest page that doesn't exist", ("manifest", lambda t: t.replace('"merge-pdf/index.html"', '"merge-pdfs/index.html"', 1)), "lists merge-pdfs/index.html, which doesn't exist"),
]


def apply(d, change):
    rel, fn = change
    if rel == "other":
        fn(d)
    elif rel == "strings":
        edit(d, sync_share.STRINGS, fn)
    elif rel == "manifest":
        edit(d, sync_share.MANIFEST, fn)
    else:
        edit(d, rel, fn)


def check_encoding():
    """share_links() against Node's encodeURIComponent, for a title with characters that need care."""
    node = shutil.which("node")
    if not node:
        return True, "skipped (no Node)"
    title, url = "Fusionar PDF: año & \"más\" (100%) ¿sí? #1 ☕", "https://orisod.com/es/merge-pdf/"
    js = ("const enc=encodeURIComponent,t=process.argv[1],u=process.argv[2];console.log(JSON.stringify(["
          "'https://wa.me/?text='+enc(t+' '+u),'https://t.me/share/url?url='+enc(u)+'&text='+enc(t),"
          "'https://www.facebook.com/sharer/sharer.php?u='+enc(u),'https://x.com/intent/tweet?text='+enc(t)+'&url='+enc(u),"
          "'https://www.linkedin.com/sharing/share-offsite/?url='+enc(u),'https://www.reddit.com/submit?url='+enc(u)+'&title='+enc(t),"
          "'mailto:?subject='+enc(t)+'&body='+enc(t+' '+u)]))")
    out = subprocess.run([node, "-e", js, title, url], capture_output=True, text=True, encoding="utf-8").stdout
    want = json.loads(out)
    got = [sync_share.share_links(url, title)[s] for s in sync_share.SERVICES]
    return got == want, "" if got == want else f"\n  python: {got}\n  node:   {want}"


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
    # --write: idempotent, and adopting a page from scratch gives the committed page back.
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        build(d)
        before = read(d / MERGE)
        edit(d, MERGE, lambda t: ALL_REGIONS.sub("", t))
        code1, out1 = run(d, "--write")
        same = read(d / MERGE) == before
        code2, out2 = run(d, "--write")
        code3, out3 = run(d, "--check")
        ok = code1 == 0 and same and code2 == 0 and "0 rewritten" in out2 and code3 == 0
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  --write adopts a page from scratch (same as committed: {same}) and a second --write changes nothing"
              + ("" if ok else f"\n{out1}\n{out2}\n{out3}"))
    ok, note = check_encoding()
    failed += not ok
    print(f"  {'PASS' if ok else 'FAIL'}  the no-JavaScript links equal encodeURIComponent's {note}")
    total = len(CASES) + 2
    print(f"{total - failed} of {total} sync_share tests passed." if not failed else f"{failed} test(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
