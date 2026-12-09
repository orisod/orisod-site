"""Prove that check_site_map.py and sync_site_map.py fail on every kind of problem they're meant to catch
(CI: check-site-map).

Builds a copy of the site in a temporary folder (the real /tools pages, the footer strings and the two site map
pages; every other page folder of the checkout as a stub), checks that it passes, then breaks it one way at a time
and checks that each copy fails with the expected message. It also checks that sync_site_map.py --write rewrites
only the region and keeps each page's line endings, that a second --write changes nothing, that --check fails on an
out-of-date page and that a planned page is listed once it exists, in that language only (shown with FAQ, its
Spanish page taken out of the copy); FAQ and Contact, built since 2026-12-09, must stay linked.

    python scripts/test_check_site_map.py
"""
import contextlib
import io
import re
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_site_map as csm  # noqa: E402
import sync_site_map as ssm  # noqa: E402
from sync_nav import NOT_PAGES  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
EN, ES = ssm.PAGES["en"], ssm.PAGES["es"]
REAL = ("tools/index.html", "es/tools/index.html", ssm.FOOTER_STRINGS, EN, ES)
STUB = "<!DOCTYPE html>\n<html><body><main><h1>Stub</h1></main></body></html>\n"


def build(d):
    for rel in REAL:
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, d / rel)
    (d / "index.html").write_text(STUB, encoding="utf-8")
    for base, prefix in ((ROOT, ""), (ROOT / "es", "es/")):
        for sub in base.iterdir():
            rel = f"{prefix}{sub.name}/index.html"
            if sub.is_dir() and sub.name not in NOT_PAGES and (sub / "index.html").is_file() and not (d / rel).exists():
                (d / rel).parent.mkdir(parents=True, exist_ok=True)
                (d / rel).write_text(STUB, encoding="utf-8")


def edit(d, rel, old, new, count=1):
    """Replace text in a copied page, written with that page's own line endings (a CRLF or an LF checkout)."""
    p = d / rel
    t = p.read_bytes().decode("utf-8")
    nl = "\r\n" if "\r\n" in t else "\n"
    old, new = old.replace("\n", nl), new.replace("\n", nl)
    n = t.count(old)
    assert n >= count, f"test setup: {old!r} found {n} times in {rel}"
    p.write_bytes(t.replace(old, new, count).encode("utf-8"))


def li(href, name):
    return f'  <li><a href="{href}">{name}</a></li>'


def quiet(fn, *args):
    with contextlib.redirect_stdout(io.StringIO()):
        return fn(*args)


CASES = [
    ("a /tools card removed from the site map", lambda d: edit(d, EN, li("/crop-image/", "Crop Image") + "\n", ""),
     "the /tools card /crop-image/ is missing from the site map"),
    ("a tool listed under another category", lambda d: (edit(d, EN, li("/crop-image/", "Crop Image") + "\n", ""),
                                                         edit(d, EN, li("/merge-pdf/", "Merge PDF"), li("/merge-pdf/", "Merge PDF") + "\n" + li("/crop-image/", "Crop Image"))),
     "the /tools card /crop-image/ is under the pdf heading, not image"),
    ("two tools out of /tools order", lambda d: (edit(d, EN, li("/crop-image/", "Crop Image") + "\n", ""),
                                                  edit(d, EN, li("/collage-maker/", "Collage Maker"), li("/crop-image/", "Crop Image") + "\n" + li("/collage-maker/", "Collage Maker"))),
     "the image tools aren't in /tools order"),
    ("a tool listed twice", lambda d: edit(d, EN, li("/crop-image/", "Crop Image"), li("/crop-image/", "Crop Image") + "\n" + li("/crop-image/", "Crop Image")),
     "links /crop-image/ more than once"),
    ("the unlisted Hebrew calendar generator linked", lambda d: edit(d, EN, li("/about/", "About"), li("/about/", "About") + "\n" + li("/hebrew-calendar-generator/", "Hebrew calendar")),
     "links /hebrew-calendar-generator/, which isn't a /tools card or a page the site map lists"),
    ("the site map linking itself", lambda d: edit(d, EN, li("/blog/", "Blog"), li("/blog/", "Blog") + "\n" + li("/site-map/", "Site map")),
     "links /site-map/, which isn't a /tools card"),
    ("a blog post linked", lambda d: edit(d, EN, li("/blog/", "Blog"), li("/blog/", "Blog") + "\n" + li("/blog/what-is-exif-data/", "EXIF")),
     "links /blog/what-is-exif-data/, which isn't a /tools card"),
    ("an outside link", lambda d: edit(d, EN, li("/blog/", "Blog"), li("/blog/", "Blog") + "\n" + li("https://example.com/", "Example")),
     "links https://example.com/, which isn't an existing page"),
    ("a Spanish site map linking an English page", lambda d: edit(d, ES, '<a href="/es/about/">', '<a href="/about/">'),
     "links /about/, a page in the other language"),
    ("a listed page missing from the site map", lambda d: edit(d, EN, li("/privacy/", "Privacy") + "\n", ""),
     "doesn't link /privacy/"),
    ("FAQ (built) no longer linked", lambda d: edit(d, EN, li("/faq/", "FAQ") + "\n", ""),
     "doesn't link /faq/ (it exists now, so the site map must list it"),
    ("Contact (built) no longer linked", lambda d: edit(d, ES, li("/es/contact/", "Contacto") + "\n", ""),
     "doesn't link /es/contact/ (it exists now"),
    ("a new tool on /tools, the site map not synced", lambda d: edit(d, "tools/index.html", '  <a class="card tool-card" href="/crop-image/">',
                                                                    '  <a class="card tool-card" href="/zz-new-tool/">\n      <div class="name tool-card-title">ZZ New Tool</div>\n    </a>\n\n  <a class="card tool-card" href="/crop-image/">'),
     "the generated site map is out of date"),
    ("a tool on the English /tools only", lambda d: edit(d, "es/tools/index.html", '<a class="card tool-card" href="/es/crop-image/">', '<a class="card tool-card" href="/es/crop-image-x/">'),
     "the English and Spanish /tools list different tools: /crop-image-x/, /crop-image/"),
    ("a page folder neither listed nor excluded", lambda d: (d / "new-page").mkdir() or (d / "new-page/index.html").write_text(STUB, encoding="utf-8"),
     "new-page/ is a page folder the site map neither lists nor excludes"),
    ("a Spanish page folder neither listed nor excluded", lambda d: (d / "es/new-page").mkdir() or (d / "es/new-page/index.html").write_text(STUB, encoding="utf-8"),
     "es/new-page/ is a page folder the site map neither lists nor excludes"),
    ("a count in the intro", lambda d: edit(d, EN, "The tools and pages on Orisod, in one place.", "The 77 tools and pages on Orisod, in one place."),
     "the visible text holds a number (77)"),
    ("a count in a heading", lambda d: edit(d, ES, "<h3>Utilidades</h3>", "<h3>Utilidades (19)</h3>"),
     "the heading \"Utilidades (19)\" isn't one of the footer's category names"),
    ("a count after the list", lambda d: edit(d, EN, "<!-- site-map: end -->\n", "<!-- site-map: end -->\n<p>Last checked: 2026</p>\n"),
     "the visible text holds a number (2026)"),
    ("a <nav> landmark inside <main>", lambda d: edit(d, EN, '<div class="site-map">', '<nav aria-label="Site map"><div class="site-map">'),
     "<main> holds a <nav> landmark"),
    ("JSON-LD on the page", lambda d: edit(d, EN, "</head>", '<script type="application/ld+json">{}</script>\n</head>'),
     "has JSON-LD"),
    ("a breadcrumb trail", lambda d: edit(d, ES, "<h1>", '<nav class="breadcrumbs" aria-label="Ruta de navegación"><ol></ol></nav>\n<h1>'),
     "has a breadcrumb trail"),
    ("the region's end marker missing", lambda d: edit(d, EN, ssm.REGION_END, ""),
     "needs exactly one start and one end marker"),
    ("the region outside <main>", lambda d: edit(d, ES, ssm.REGION_START, "</main><main>" + ssm.REGION_START),
     "the site-map region must be inside <main>"),
    ("a site map page missing", lambda d: (d / ES).unlink(), "es/site-map/index.html doesn't exist"),
    ("a listed page that doesn't exist", lambda d: (d / "about/index.html").unlink(), "about/index.html doesn't exist, but the site map must list it"),
]


def problems_of(d):
    return quiet(csm.check, d)


def main():
    failures, passed = [], 0

    def ok(name, cond, detail=""):
        nonlocal passed
        if cond:
            passed += 1
            print(f"  PASS  {name}")
        else:
            failures.append(name)
            print(f"  FAIL  {name}{': ' + detail if detail else ''}")

    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp) / "site"
        d.mkdir()
        build(d)
        got = problems_of(d)
        ok("the real site map pages, /tools and footer strings pass", not got, "; ".join(got))
        ok("the tool names with digits (Base64) pass the no-count rule", "Base64" in (d / EN).read_text(encoding="utf-8") and not got)

    for name, breaker, want in CASES:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp) / "site"
            d.mkdir()
            build(d)
            breaker(d)
            got = problems_of(d)
            ok(f"{name}: check_site_map failed", any(want in p for p in got),
               f"expected a problem containing {want!r}, got {got}")

    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp) / "site"
        d.mkdir()
        build(d)
        # --write: only the region changes, CRLF kept, a second run changes nothing
        page = d / EN
        before = page.read_bytes().decode("utf-8").replace("\r\n", "\n")
        crlf = before.replace("\n", "\r\n")
        stale = re.sub(re.escape(li("/crop-image/", "Crop Image")) + "\n", "", before).replace("\n", "\r\n")
        page.write_bytes(stale.encode("utf-8"))
        code = quiet(ssm.main, ["--check", "--root", str(d)])
        ok("sync_site_map.py --check exits 1 on an out-of-date page", code == 1, f"exit {code}")
        code = quiet(ssm.main, ["--root", str(d)])
        ok("sync_site_map.py dry run writes nothing", code == 0 and page.read_bytes().decode("utf-8") == stale)
        code = quiet(ssm.main, ["--write", "--root", str(d)])
        after = page.read_bytes().decode("utf-8")
        ok("--write puts the region back, byte for byte, with the page's CRLF line endings", code == 0 and after == crlf,
           f"exit {code}")
        quiet(ssm.main, ["--write", "--root", str(d)])
        ok("a second --write changes nothing", page.read_bytes().decode("utf-8") == crlf)
        lf_page = d / ES
        lf_before = lf_page.read_bytes().decode("utf-8").replace("\r\n", "\n")
        lf_page.write_bytes(lf_before.encode("utf-8"))
        quiet(ssm.main, ["--write", "--root", str(d)])
        ok("--write keeps an LF page LF", lf_page.read_bytes().decode("utf-8") == lf_before)

        outside = before.split(ssm.REGION_START)[0]
        # FAQ in English only (the copy's Spanish FAQ taken out): listed on the English site map, not the Spanish one
        shutil.rmtree(d / "es/faq")
        code = quiet(ssm.main, ["--write", "--root", str(d)])
        en, es = (d / EN).read_text(encoding="utf-8"), (d / ES).read_text(encoding="utf-8")
        ok("FAQ in English only: --write links it under Resources on the English site map only",
           code == 0 and li("/faq/", "FAQ") in en.replace("\r\n", "\n")
           and "/faq/" not in es.split(ssm.REGION_START)[1].split(ssm.REGION_END)[0])
        ok("--write leaves everything outside the region as it was",
           en.replace("\r\n", "\n").split(ssm.REGION_START)[0] == outside)
        got = problems_of(d)
        ok("the site map with FAQ linked passes", not got, "; ".join(got))

        edit(d, EN, ssm.REGION_END, "")
        broken = (d / EN).read_bytes()
        code = quiet(ssm.main, ["--write", "--root", str(d)])
        ok("--write refuses a broken page and writes nothing (exit 1)", code == 1 and (d / EN).read_bytes() == broken, f"exit {code}")

    total = passed + len(failures)
    if failures:
        print(f"{len(failures)} of {total} site map checks FAILED: {', '.join(failures)}")
        return 1
    print(f"{passed} of {total} site map checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
