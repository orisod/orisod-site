#!/usr/bin/env python3
"""Prove that scripts/sync_frame.py --check passes on the real site and fails on each kind of broken copy.

Each case copies what the generator reads (assets/frame/, the frame pages, /tools and /es/tools, the gears, the vendored
Lucide icons and the guide posts) plus About (a page that is never framed: it isn't a tool) into a temporary folder,
breaks one thing and runs sync_frame.py --check --root on it. It also proves that --write is idempotent, that it
adopts a pilot page from its hand copy (the page as it was before the generator) with the same bytes as the committed
page, that a tool without a guide gets a row without the guide line, and that each tile is byte for byte the tile
scripts/sync_related_cards.py writes, so the two scripts never fight over the same bytes.

    python scripts/test_sync_frame.py
"""
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "sync_frame.py"
sys.path.insert(0, str(ROOT / "scripts"))
import sync_frame  # noqa: E402
import sync_related_cards  # noqa: E402

OTHER = "about/index.html"  # never framed: not a tool
MERGE, MERGE_ES = "merge-pdf/index.html", "es/merge-pdf/index.html"
WA, WA_ES = "whatsapp-link-generator/index.html", "es/whatsapp-link-generator/index.html"
ROW = re.compile(r"<!-- frame-row: start\..*?<!-- frame-row: end -->\n", re.S)
JS = re.compile(r"<!-- frame\.js: start\..*?<!-- frame\.js: end -->\n", re.S)
NL = "\n"


def manifest():
    return json.loads((ROOT / sync_frame.MANIFEST).read_text(encoding="utf-8"))["pages"]


def build(d):
    for folder in (sync_frame.SOURCE_DIR, "assets/cards"):
        shutil.copytree(ROOT / folder, d / folder)
    shutil.copytree(ROOT / "assets/vendor/lucide", d / "assets/vendor/lucide")
    (d / "assets/vendor/manifest.json").write_bytes((ROOT / "assets/vendor/manifest.json").read_bytes())
    tools = json.loads((ROOT / sync_frame.TOOLS).read_text(encoding="utf-8"))["tools"]
    guides = [f"{p}blog/{t['guide']}/index.html" for t in tools.values() if t.get("guide") for p in ("", "es/")]
    for rel in manifest() + [OTHER, "tools/index.html", "es/tools/index.html"] + guides:
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, d / rel)


def read(p):
    return p.read_text(encoding="utf-8").replace("\r\n", "\n")


def edit(d, rel, change):
    t = read(d / rel)
    new = change(t)
    assert new != t, f"test setup: the change did nothing to {rel}"
    (d / rel).write_text(new, encoding="utf-8", newline="\n")


def edit_json(d, rel, change):
    data = json.loads(read(d / rel))
    change(data)
    (d / rel).write_text(json.dumps(data, ensure_ascii=False, indent=2) + NL, encoding="utf-8", newline="\n")


def run(d, *args):
    p = subprocess.run([sys.executable, str(SCRIPT), "--root", str(d), *args], capture_output=True, text=True, encoding="utf-8")
    return p.returncode, p.stdout + p.stderr


def regions_to_other(d):
    """Copy Merge PDF's two regions into About (a page outside the manifest)."""
    m = read(d / MERGE)
    row, js = ROW.search(m).group(0), JS.search(m).group(0)
    edit(d, OTHER, lambda t: t.replace("</main>", row + "</main>", 1).replace("</body>", js + "</body>", 1))


def tools(change):
    return lambda d: edit_json(d, sync_frame.TOOLS, lambda data: change(data["tools"]))


def drop_tool(slug):
    """Take a tool out of the data altogether (its tools.json entry and both pages in pages.json); its pages stay."""
    def apply(d):
        tools(lambda t: t.pop(slug))(d)
        pages(lambda p: [p.remove(x) for x in (f"{slug}/index.html", f"es/{slug}/index.html")])(d)
    return apply


def pages(change):
    return lambda d: edit_json(d, sync_frame.MANIFEST, lambda data: change(data["pages"]))


CASES = [
    ("the real pages", None, None),
    # The regions on a page.
    ("a manifest page without its regions", (MERGE, lambda t: JS.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame.js: end", 1)[0], ROW.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame-row: end", 1)[0], t, count=1), count=1)),
     "merge-pdf/index.html: is listed in assets/frame/pages.json but lacks the frame's regions"),
    ("a page with only its row region", (WA_ES, lambda t: JS.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame.js: end", 1)[0], t, count=1)),
     "has only the frame row region; it needs both (row and js)"),
    ("a hand edit inside the row (a step)", (MERGE_ES, lambda t: t.replace("<li>Añade dos o más archivos PDF.</li>", "<li>Añade los PDF.</li>", 1)),
     "merge-pdf/index.html: has a frame row region that differs from what assets/frame/ gives"),
    ("a hand edit inside the row (a tile's link)", (WA, lambda t: t.replace('class="o-tile o-cd" href="/exif-remover/"', 'class="o-tile o-cd" href="/resize-image/"', 1)),
     "whatsapp-link-generator/index.html: has a frame row region that differs"),
    ("a hand edit inside the frame script", (MERGE, lambda t: t.replace("// Orisod frame: end", "// Orisod frame: end (edited)", 1)),
     "merge-pdf/index.html: has a frame js region that differs from what assets/frame/ gives"),
    ("two row start markers", (WA, lambda t: t.replace(sync_frame.ROW_START, sync_frame.ROW_START + NL + sync_frame.ROW_START, 1)),
     "has 2 frame row start marker(s) and 1 end marker(s)"),
    ("the row moved after the share button", (MERGE, lambda t: (lambda r: t.replace(r, "", 1).replace("<!-- share-tool: end -->\n", "<!-- share-tool: end -->\n" + r, 1))(ROW.search(t).group(0))),
     "has its frame-row region after the share button"),
    ("the frame script moved into <main>", (WA_ES, lambda t: (lambda j: t.replace(j, "", 1).replace("</main>", j + "</main>", 1))(JS.search(t).group(0))),
     "has its frame.js region before </main>"),
    ("a second, hand-copied frame script", (MERGE, lambda t: t.replace("</body>", "<script>\n// Orisod frame: start\n</script>\n</body>", 1)),
     "has a second frame script outside its region"),
    # The manifest and the pages.
    ("a frame page not in the manifest", ("data", drop_tool("whatsapp-link-generator")),
     "es/whatsapp-link-generator/index.html: carries the frame's generated regions but isn't in assets/frame/pages.json"),
    ("a frame page without regions and not in the manifest", ("data", lambda d: (drop_tool("whatsapp-link-generator")(d), edit(d, WA_ES, lambda t: JS.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame.js: end", 1)[0], ROW.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame-row: end", 1)[0], t, count=1), count=1)))),
     "es/whatsapp-link-generator/index.html: is in the page frame (<body class=\"o-frame\">) but isn't in assets/frame/pages.json"),
    ("a page outside the manifest with the regions", ("data", regions_to_other),
     "about/index.html: carries the frame's generated regions but isn't in assets/frame/pages.json"),
    ("a manifest page that isn't in the frame", (MERGE_ES, lambda t: re.sub(r'(?m)^<body class="o-frame">', "<body>", t, count=1)),
     "es/merge-pdf/index.html: is listed in assets/frame/pages.json but isn't in the page frame"),
    ("a manifest page with no tools.json entry", ("data", tools(lambda t: t.pop("whatsapp-link-generator"))),
     "assets/frame/pages.json lists whatsapp-link-generator/index.html, which has no entry in assets/frame/tools.json"),
    ("a tools.json entry whose page is missing", ("data", lambda d: (d / MERGE_ES).unlink()),
     "assets/frame/tools.json (merge-pdf): its page es/merge-pdf/index.html doesn't exist"),
    ("a manifest page that doesn't exist", ("data", pages(lambda p: p.append("es/no-such-tool/index.html"))),
     "assets/frame/pages.json lists es/no-such-tool/index.html, which doesn't exist"),
    ("a tools.json entry whose page isn't in the manifest", ("data", pages(lambda p: p.remove(MERGE))),
     "assets/frame/tools.json (merge-pdf): its page merge-pdf/index.html isn't in assets/frame/pages.json"),
    # The data.
    ("steps that differ in number between EN and ES", ("data", tools(lambda t: t["merge-pdf"]["steps"]["es"].pop())),
     "assets/frame/tools.json (merge-pdf): has 3 steps in en and 2 in es; both languages need the same steps"),
    ("an empty step", ("data", tools(lambda t: t["whatsapp-link-generator"]["steps"]["en"].__setitem__(1, " "))),
     "assets/frame/tools.json (whatsapp-link-generator): needs steps in en and es, each a list of non-empty strings"),
    ("three Related tools", ("data", tools(lambda t: t["merge-pdf"]["related"].pop())),
     "assets/frame/tools.json (merge-pdf): needs exactly 4 different Related tools"),
    ("the same Related tool twice", ("data", tools(lambda t: t["merge-pdf"]["related"].__setitem__(3, "split-pdf"))),
     "assets/frame/tools.json (merge-pdf): needs exactly 4 different Related tools"),
    ("a Related tool that isn't on /tools", ("data", tools(lambda t: t["merge-pdf"]["related"].__setitem__(0, "no-such-tool"))),
     "assets/frame/tools.json (merge-pdf): its Related tool no-such-tool isn't a card on tools/index.html"),
    ("a tool listing itself", ("data", tools(lambda t: t["merge-pdf"]["related"].__setitem__(0, "merge-pdf"))),
     "assets/frame/tools.json (merge-pdf): lists itself as a Related tool"),
    ("a guide post that doesn't exist", ("data", tools(lambda t: t["merge-pdf"].__setitem__("guide", "no-such-post"))),
     "assets/frame/tools.json (merge-pdf): its guide blog/no-such-post/index.html doesn't exist or has no <h1>"),
    ("no guide key at all", ("data", tools(lambda t: t["merge-pdf"].pop("guide"))),
     "assets/frame/tools.json (merge-pdf): needs \"guide\": a post folder under blog/, or null"),
    ("strings with different keys in EN and ES", ("data", lambda d: edit_json(d, sync_frame.STRINGS, lambda s: s["es"].pop("start_over"))),
     "assets/frame/strings.json must hold en and es, each with exactly these keys"),
    ("a frame script source without its first line", ("data", lambda d: edit(d, sync_frame.JS_SOURCE, lambda t: t.split(NL, 1)[1])),
     "assets/frame/frame.js must run from \"// Orisod frame: start\""),
    ("a source change without --write (a label)", ("data", lambda d: edit_json(d, sync_frame.STRINGS, lambda s: s["en"].__setitem__("how_title", "How to use it"))),
     "has a frame row region that differs from what assets/frame/ gives"),
]


def special_cases():
    """(label, ok, detail) for what isn't a single --check run."""
    out = []
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        build(d)
        # --write on the real pages changes nothing (idempotent).
        before = {rel: (d / rel).read_bytes() for rel in manifest()}
        code, text = run(d, "--write")
        same = all((d / rel).read_bytes() == b for rel, b in before.items())
        out.append(("--write on the real pages changes nothing", code == 0 and same, text[-400:]))
        # Adoption: each pilot as it was before the generator (its hand copy, no markers) gives back the committed page.
        for rel in manifest():
            committed = (d / rel).read_bytes()
            t = committed.decode("utf-8")
            for start, end in ((sync_frame.ROW_START, sync_frame.ROW_END), (sync_frame.JS_START, sync_frame.JS_END)):
                nl = "\r\n" if "\r\n" in t else "\n"
                t = t.replace(start + nl, "", 1).replace(end + nl, "", 1)
            (d / rel).write_bytes(t.encode("utf-8"))
        code, text = run(d, "--write")
        adopted = all((d / rel).read_bytes() == before[rel] for rel in manifest())
        out.append(("--write adopts each pilot's hand copy and gives back the committed page, byte for byte", code == 0 and adopted, text[-400:]))
        # A stale region (a hand edit) is put back by --write.
        edit(d, MERGE, lambda t: t.replace("<li>Add two or more PDF files.</li>", "<li>Add PDFs.</li>", 1))
        code, text = run(d, "--write")
        restored = read(d / MERGE) == before[MERGE].decode("utf-8").replace("\r\n", "\n")
        out.append(("--write puts a hand-edited region back", code == 0 and restored, text[-400:]))
        # A tool without a guide: the row has no guide line, and --check passes on it.
        edit_json(d, sync_frame.TOOLS, lambda data: data["tools"]["merge-pdf"].__setitem__("guide", None))
        code, text = run(d, "--write")
        code2, text2 = run(d, "--check")
        row = ROW.search(read(d / MERGE)).group(0)
        row_es = ROW.search(read(d / MERGE_ES)).group(0)
        ok = code == 0 and code2 == 0 and "o-guide" not in row and "o-guide" not in row_es and "</ol>\n    </section>" in row
        out.append(("a tool without a guide gets a row without the guide line (EN and ES), and --check passes", ok, (text + text2)[-400:]))
        # The guide line comes back with the guide.
        edit_json(d, sync_frame.TOOLS, lambda data: data["tools"]["merge-pdf"].__setitem__("guide", "merge-multiple-pdfs"))
        code, text = run(d, "--write")
        out.append(("the guide line comes back with the guide", code == 0 and read(d / MERGE) == before[MERGE].decode("utf-8").replace("\r\n", "\n"), text[-400:]))
        # A manifest page with neither regions nor a recognizable hand copy is refused, and left alone.
        bare = re.sub(r'<div class="how-grid o-row">', '<div class="how-grid o-row x">', read(d / WA), count=1)
        bare = ROW.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame-row: end", 1)[0], bare, count=1)
        bare = JS.sub(lambda m: m.group(0).split(NL, 1)[1].rsplit("<!-- frame.js: end", 1)[0], bare, count=1)
        (d / WA).write_text(bare, encoding="utf-8", newline="\n")
        code, text = run(d, "--write")
        out.append(("--write refuses a page with no regions and no hand copy it recognizes, and leaves it alone",
                    code == 1 and "hand-copied row(s)" in text and read(d / WA) == bare, text[-400:]))
    # Each tile is the one sync_related_cards.py writes (same bytes), so neither script rewrites the other's work.
    source = sync_frame.Source(ROOT)
    for rel in manifest():
        row = source.row(rel)
        lang = sync_frame.lang_of(rel)
        cards = sync_related_cards.catalog(lang)
        tiles = []
        for slug in source.tools[sync_frame.slug_of(rel)]["related"]:
            link = sync_frame.href(lang, slug)
            tiles.append("      " + sync_related_cards.tile_html(link, cards[link], "      ", NL))
        out.append((f"{rel}: the four tiles are exactly the tiles sync_related_cards.py writes", all(t in row for t in tiles), ""))
    # The guide line's link text is the guide's H1, as sync_guide_links.py wants it.
    import sync_guide_links  # noqa: E402
    for rel in manifest():
        row = source.row(rel)
        m = sync_guide_links.GUIDE_LINK.search(row)
        if source.tools[sync_frame.slug_of(rel)]["guide"] is None:
            # A tool without a guide ("guide": null, frame.md "Guide line") has no guide line at all.
            out.append((f"{rel}: no guide, so no guide line", not m and "o-guide" not in row, m.group(0) if m else ""))
            continue
        ok = bool(m) and m.group(2) == sync_guide_links.guide_h1(m.group(1))
        out.append((f"{rel}: the guide link text is the guide's H1 (sync_guide_links.py)", ok, m.group(0) if m else "no guide link"))
    return out


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    failed = total = 0
    for label, change, want in CASES:
        total += 1
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            build(d)
            if change:
                rel, fn = change
                if rel == "data":
                    fn(d)
                else:
                    edit(d, rel, fn)
            code, out = run(d, "--check")
        ok = (code == 0) if want is None else (code == 1 and want in out)
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}: sync_frame --check {'passed' if code == 0 else 'failed'}"
              + ("" if ok else f" (expected {'a pass' if want is None else repr(want)})\n{out}"))
    for label, ok, detail in special_cases():
        total += 1
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}" + ("" if ok else f"\n{detail}"))
    print(f"{total - failed} of {total} sync_frame tests passed." if not failed else f"{failed} test(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
