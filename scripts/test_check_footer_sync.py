#!/usr/bin/env python3
"""Negative tests for check_footer_sync.py, check_footer_links.py and sync_footer.py (the generated footer).

Builds a small site in a temporary folder from the real assets/footer/ sources, assets/css/orisod.css, the manifest
and the vendored Lucide icons, the two homepages, the 404 page and Calendar generator as they are in this checkout,
and the pages the footer links to (tiny stand-ins, each carrying the generated footer, since every page must). It
checks that both checks pass on it, then breaks it one way per rule and checks that each fails with the expected
message. Then it checks that sync_footer.py --write repairs stale regions without touching a byte outside them (CRLF
kept, text after the end markers included), puts a missing head region back right after the theme script, and leaves
a page without the footer alone; that SWITCH_ENABLED True writes the switch's three scripts (the @head one, the
@prepaint one and the site-footer.js region) and False none, with the switch
hidden in the HTML both ways; and that --add, given the homepages turned back into their old footer
(scripts/fixtures/footer-old.*), gives back exactly the homepages in this checkout, and refuses an old footer, a
tagline or old CSS that isn't a known copy, and an old footer outside <main>. Run after changing any of these scripts:

  python scripts/test_check_footer_sync.py   (CI: check-footer-sync)

Every edit to a page, a source or a fixture uses that file's own line endings, so it passes in a CRLF (Windows)
checkout and an LF one (the CI runner).
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
CHECK = HERE / "check_footer_sync.py"
LINKS = HERE / "check_footer_links.py"
SYNC = HERE / "sync_footer.py"
sys.path.insert(0, str(HERE))
import sync_footer as sf  # noqa: E402

NL = chr(10)
CRLF = chr(13) + NL
SOURCES = (sf.CSS_SOURCE, sf.TEMPLATE, sf.JS_SOURCE, sf.STRINGS, sf.ORISOD_CSS, sf.MANIFEST) + tuple(
    sorted(p.relative_to(REPO).as_posix() for p in (REPO / "assets/vendor/lucide").rglob("*.svg")))
SRC = {s: (REPO / s).read_bytes().decode("utf-8") for s in (sf.CSS_SOURCE, sf.TEMPLATE, sf.JS_SOURCE, sf.STRINGS, sf.ORISOD_CSS)}
# Each source's own line ending (CRLF in a Windows checkout, LF on the CI runner): edits to a source use it.
SNL = {s: sf.newline_of(text) for s, text in SRC.items()}
HOME_PAGES = ("index.html", "es/index.html")
REAL_PAGES = HOME_PAGES + ("404.html", "calendar-generator/index.html")
HOME = {rel: (REPO / rel).read_bytes().decode("utf-8") for rel in REAL_PAGES}
# The pages' own line endings: CRLF in a Windows checkout, LF on the CI runner. Edits use them.
PNL = sf.newline_of(HOME["index.html"])
FIXTURES = HERE / "fixtures"


SOURCE = sf.Source(REPO)
# The theme script every page starts its <head> with; the head region goes right after it.
THEME = "<script>try{if(localStorage.getItem('orisod-theme')==='light')document.documentElement.setAttribute('data-theme','light');}catch(e){}</script>" + NL


def stub(rel, ids=""):
    """A tiny page carrying the generated footer (its four regions filled from the real sources, the head region right
    after a theme script, the script region right after a site-nav.js end marker) and its hreflang links."""
    key, lang = sf.page_key(rel), sf.lang_of(rel)
    alt = "".join(f'<link rel="alternate" hreflang="{x}" href="https://orisod.com{sf.url_of(key, x)}">' for x in ("en", "es"))
    css = sf.CSS_START + NL + SOURCE.region("css", rel) + sf.CSS_END
    html = sf.HTML_START + NL + SOURCE.region("html", rel) + sf.HTML_END
    js = sf.NAV_JS_END + NL + sf.JS_START + NL + SOURCE.region("js", rel) + sf.JS_END
    head = THEME + sf.HEAD_START + NL + SOURCE.region("head", rel) + sf.HEAD_END + NL
    return (f'<!doctype html><html lang="{lang}"><head>{NL}{head}<meta charset="UTF-8"><title>s</title>{alt}<style>{NL}{css}{NL}</style></head><body>'
            f'<main>{ids}</main>{NL}{html}{NL}{js}{NL}</body></html>{NL}')


SECTIONS = '<section id="image"></section><section id="pdf"></section><section id="utility"></section>'
# The pages the footer links to (all of them exist since FAQ was built; check_footer_links.ALLOWLIST is empty).
LINKED = {f"{p}{k}/index.html": stub(f"{p}{k}/index.html", SECTIONS if k == "tools" else "")
          for p in ("", "es/") for k in ("tools", "blog", "faq", "site-map", "about", "contact", "privacy", "support")}
LINKED["es/calendar-generator/index.html"] = stub("es/calendar-generator/index.html")
# A page without the generated footer (its old one): it fails --check, and every command leaves it byte for byte (CRLF).
UNADOPTED = CRLF.join(["<!doctype html><html><head><title>t</title><style>", ".site-footer{margin:0;}", "</style></head><body>",
                       "<main>t", '<footer class="site-footer"><div class="footer-col">old</div></footer>', "</main>",
                       "</body></html>", ""])


def build(root, pages=None, sources=None):
    for s in SOURCES:
        (root / s).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO / s, root / s)
    for rel, text in (sources or {}).items():
        (root / rel).write_bytes(text.encode("utf-8"))
    all_pages = {**HOME, **LINKED}
    for rel, text in (pages or {}).items():
        if text is None:
            all_pages.pop(rel, None)
        else:
            all_pages[rel] = text(all_pages.get(rel, "")) if callable(text) else text
    for rel, text in all_pages.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(text.encode("utf-8"))


def edit(old, new, count=1):
    def f(text):
        assert text.count(old) == count, f"edit: {old[:60]!r} found {text.count(old)} times"
        return text.replace(old, new)
    return f


def run(script, root, *args):
    r = subprocess.run([sys.executable, str(script), "--root", str(root), *args], capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def region(text, kind="html"):
    start, end = {"html": (sf.HTML_START, sf.HTML_END), "css": (sf.CSS_START, sf.CSS_END), "js": (sf.JS_START, sf.JS_END),
                  "head": (sf.HEAD_START, sf.HEAD_END)}[kind]
    return text[text.index(start):text.index(end) + len(end)]


EN = "index.html"
CAL = "calendar-generator/index.html"
EN_REGION = region(HOME[EN])
EN_CURRENT = '<span class="o-footer-lang-current" lang="en" aria-current="true"><span aria-hidden="true">EN</span><span class="o-footer-sr">English</span></span>'

# (name, build kwargs, script, expected substring or None for a pass[, extra arguments for the script])
CASES = [
    ("the real homepages, 404 page and Calendar generator, and the linked pages", {}, CHECK, None),
    ("the links of the real footer", {}, LINKS, None),
    # sync
    ("a footer link edited by hand on a page", {"pages": {EN: edit('>Blog</a></li>', '>Our blog</a></li>')}}, CHECK,
     "out of date: index.html"),
    ("the CSS source edited without syncing", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE] + ".o-footer-new{color:inherit;}" + SNL[sf.CSS_SOURCE]}}, CHECK,
     "out of date: index.html"),
    ("a string changed without syncing", {"sources": {sf.STRINGS: SRC[sf.STRINGS].replace('"No ads"', '"Never any ads"')}}, CHECK,
     "out of date: index.html"),
    # regions
    ("a page with its footer end marker missing", {"pages": {EN: edit(sf.HTML_END, "")}}, CHECK,
     "has 1 site-footer html start marker(s) and 0 end marker(s)"),
    ("a page with only the CSS region", {"pages": {EN: edit(EN_REGION, "")}}, CHECK,
     "has only the css, head, js site-footer region(s)"),
    ("a CSS region outside the <style>", {"pages": {EN: lambda t: t.replace(region(t, "css"), "").replace("</head>", region(t, "css") + PNL + "</head>")}}, CHECK,
     "has its site-footer.css region outside a single <style> element"),
    ("a footer region inside a <script>", {"pages": {EN: edit(EN_REGION, "<script>" + EN_REGION + "</script>")}}, CHECK,
     "has its site-footer region inside a <script> element"),
    # the script region
    ("a page without its script region", {"pages": {EN: lambda t: t.replace(region(t, "js") + PNL, "")}}, CHECK,
     "has only the css, head, html site-footer region(s); a page needs all four (css, head, html, js)"),
    ("a script region that isn't right after the site-nav.js region", {"pages": {EN: edit(sf.NAV_JS_END + PNL + sf.JS_START, sf.NAV_JS_END + PNL + "<script>var x;</script>" + PNL + sf.JS_START)}}, CHECK,
     "doesn't have its site-footer.js region right after the site-nav.js region"),
    ("a script region inside a <script>", {"pages": {EN: lambda t: t.replace(region(t, "js"), "<script>" + region(t, "js") + "</script>")}}, CHECK,
     "has its site-footer.js region inside a <script> element"),
    ("the switch script edited by hand on a page", {"pages": {EN: edit("stripRemember(storage(), hide);", "stripRemember(storage(), !hide);")}}, CHECK,
     "out of date: index.html"),
    ("the pre-paint script edited by hand on a page", {"pages": {EN: edit('i.hidden=true;}s.hidden=false;', 'i.hidden=true;}')}}, CHECK,
     "out of date: index.html"),
    ("the JS source edited without syncing", {"sources": {sf.JS_SOURCE: SRC[sf.JS_SOURCE] + "var orisodFooterExtra = 1;" + SNL[sf.JS_SOURCE]}}, CHECK,
     "out of date: index.html"),
    ("a JS source with a comment after code", {"sources": {sf.JS_SOURCE: SRC[sf.JS_SOURCE] + "var a = 1; // note" + SNL[sf.JS_SOURCE]}}, CHECK,
     "has a comment after code or a /* */ comment"),
    ("a JS source with </script> in it", {"sources": {sf.JS_SOURCE: SRC[sf.JS_SOURCE] + 'var s = "</script>";' + SNL[sf.JS_SOURCE]}}, CHECK,
     "contains </script> or <!--"),
    ("a JS source that spells the storage key differently", {"sources": {sf.JS_SOURCE: SRC[sf.JS_SOURCE].replace('"orisod-footer-strip"', '"orisod-footer-highlights"')}}, CHECK,
     "doesn't use the storage key \"orisod-footer-strip\""),
    ("a template without its prepaint section", {"sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace("<!-- @prepaint -->", "<!-- @pre-paint -->")}}, CHECK,
     "has no @prepaint section"),
    # the head region: the strip collapsed from the first frame
    ("a page without its head region (markers and script gone)", {"pages": {EN: lambda t: t.replace(region(t, "head") + PNL, "")}}, CHECK,
     "out of date: index.html"),
    ("the head script removed by hand, its markers kept", {"pages": {EN: lambda t: t.replace(region(t, "head"), sf.HEAD_START + PNL + sf.HEAD_END)}}, CHECK,
     "out of date: index.html"),
    ("the head script edited by hand", {"pages": {EN: edit('setAttribute("data-o-footer-strip","hidden");}catch(e){}</script>', 'setAttribute("data-o-footer-strip","shown");}catch(e){}</script>')}}, CHECK,
     "out of date: index.html"),
    ("the 404 page without its head region", {"pages": {"404.html": lambda t: t.replace(region(t, "head") + PNL, "")}}, CHECK,
     "out of date: 404.html"),
    ("a head region moved into <body>", {"pages": {EN: lambda t: t.replace(region(t, "head") + PNL, "").replace("<main", region(t, "head") + PNL + "<main", 1)}}, CHECK,
     "doesn't have its site-footer.head region in <head> right after the theme script"),
    ("a head region after the GoatCounter snippet instead of right after the theme script", {"pages": {EN: lambda t: t.replace(region(t, "head") + PNL, "").replace('<meta charset="UTF-8">', region(t, "head") + PNL + '<meta charset="UTF-8">', 1)}}, CHECK,
     "doesn't have its site-footer.head region in <head> right after the theme script"),
    ("a head region inside a <script>", {"pages": {EN: lambda t: t.replace(region(t, "head"), "<script>" + region(t, "head") + "</script>")}}, CHECK,
     "has its site-footer.head region inside a <script> element"),
    ("a page without its head region or a theme script to put it after", {"pages": {EN: lambda t: t.replace(region(t, "head") + PNL, "").replace("'orisod-theme'", "'orisod-colours'", 1)}}, CHECK,
     "has no theme script at the start of <head>, so there is nowhere to put the site-footer.head region"),
    ("a template without its head section", {"sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace("<!-- @head -->", "<!-- @in-head -->")}}, CHECK,
     "has no @head section"),
    # <meta charset> within the first 1024 bytes (browsers look no further)
    ("a <meta charset> pushed past the first 1024 bytes", {"pages": {EN: edit('<meta charset="UTF-8">', "<!-- " + "x" * 400 + ' -->' + PNL + '<meta charset="UTF-8">')}}, CHECK,
     'index.html: has its <meta charset="utf-8"> ending'),
    ("a page without <meta charset>", {"pages": {EN: edit('<meta charset="UTF-8">', "")}}, CHECK,
     'index.html: has no <meta charset="utf-8"> in <head>'),
    ("a <meta charset> only in <body>", {"pages": {EN: lambda t: t.replace('<meta charset="UTF-8">', "", 1).replace("<main", '<meta charset="UTF-8">' + PNL + "<main", 1)}}, CHECK,
     'index.html: has no <meta charset="utf-8"> in <head>'),
    ("the 404 page with its <meta charset> pushed past the first 1024 bytes", {"pages": {"404.html": edit('<meta charset="UTF-8">', "<!-- " + "x" * 400 + ' -->' + PNL + '<meta charset="UTF-8">')}}, CHECK,
     '404.html: has its <meta charset="utf-8"> ending'),
    # every page carries it
    ("a page with its old footer and no generated one", {"pages": {"a-tool/index.html": UNADOPTED}}, CHECK,
     "a-tool/index.html: has no generated footer; every page carries it"),
    ("a homepage with all four regions removed", {"pages": {EN: lambda t: t.replace(region(t, "css") + PNL, "").replace(EN_REGION + PNL, "").replace(region(t, "js") + PNL, "").replace(region(t, "head") + PNL, "")}}, CHECK,
     "index.html: has no generated footer; every page carries it"),
    # one footer, outside <main>, last
    ("an old footer still inside <main>", {"pages": {EN: edit("</main>" + PNL + sf.HTML_START, '<footer class="site-footer">old</footer>' + PNL + "</main>" + PNL + sf.HTML_START)}}, CHECK,
     "still has old footer markup (class site-footer or footer-*)"),
    ("a second footer", {"pages": {EN: edit("</main>" + PNL + sf.HTML_START, "<footer>more</footer>" + PNL + "</main>" + PNL + sf.HTML_START)}}, CHECK,
     "has a <footer> outside the generated region"),
    ("the footer inside <main>", {"pages": {EN: lambda t: t.replace("</main>" + PNL + sf.HTML_START, sf.HTML_START).replace(sf.HTML_END, sf.HTML_END + PNL + "</main>")}}, CHECK,
     "has its footer inside <main>"),
    ("something between </main> and the footer", {"pages": {EN: edit("</main>" + PNL + sf.HTML_START, "</main>" + PNL + "<p>between</p>" + PNL + sf.HTML_START)}}, CHECK,
     "doesn't have its footer region right after </main>"),
    ("an old .footer- selector left in the CSS", {"pages": {EN: edit(sf.CSS_START, ".footer-col a{color:red;}" + PNL + sf.CSS_START)}}, CHECK,
     "has .site-footer or .footer-* selectors in its CSS"),
    ("visible content after the footer", {"pages": {EN: edit(sf.HTML_END, sf.HTML_END + PNL + "<p>after the footer</p>")}}, CHECK,
     "has visible content after its footer"),
    ("a visible element after Calendar generator's hidden dialog", {"pages": {CAL: lambda t: t.replace("</body>", "<p>after</p>" + PNL + "</body>")}}, CHECK,
     "calendar-generator/index.html: has visible content after its footer"),
    # the 404 page: Spanish copy in a <template>, swapped in by its script
    ("the 404 page without the script that swaps its Spanish footer in", {"pages": {"404.html": edit("document.getElementById('siteFooter-es')", "document.getElementById('siteFooter-x')")}}, CHECK,
     "404.html: has a es footer in <template id=\"siteFooter-es\"> but no script before its site-footer.js region that swaps it in"),
    ("the 404 page swapping its Spanish footer in only after the switch script", {"pages": {"404.html": lambda t: edit("document.getElementById('siteFooter-es')", "document.getElementById('siteFooter-x')")(t).replace(sf.JS_END, sf.JS_END + PNL + "<script>document.getElementById('siteFooter-es');</script>")}}, CHECK,
     "but no script before its site-footer.js region that swaps it in"),
    ("the 404 page's Spanish footer edited by hand", {"pages": {"404.html": edit('<a href="/" lang="en" hreflang="en">', '<a href="/blog/" lang="en" hreflang="en">')}}, CHECK,
     "404.html: its es footer has no language link to the en homepage (/)"),
    ("the 404 page's Spanish footer template removed", {"pages": {"404.html": lambda t: t[:t.index('<template id="siteFooter-es">')] + t[t.index("</template>", t.index('<template id="siteFooter-es">')) + len("</template>" + PNL):]}}, CHECK,
     "out of date: 404.html"),
    # language links
    ("a language link that isn't the hreflang counterpart", {"pages": {EN: edit('hreflang="es" href="https://orisod.com/es/"', 'hreflang="es" href="https://orisod.com/es/inicio/"')}}, CHECK,
     "has a language link to /es/, but its hreflang=\"es\" counterpart is /es/inicio/"),
    ("the current language written as a link", {"pages": {EN: edit(EN_CURRENT, '<a href="/" lang="en" hreflang="en">EN</a>')}}, CHECK,
     "has the current language (en) as a link"),
    # sources
    ("strings.json with a key missing in one language", {"sources": {sf.STRINGS: SRC[sf.STRINGS].replace('"tagline": "Herramientas', '"lema": "Herramientas')}}, CHECK,
     "must hold the same keys for en and es"),
    ("a provisional key that doesn't exist", {"sources": {sf.STRINGS: SRC[sf.STRINGS].replace('"provisional": []', '"provisional": ["footer_name"]')}}, CHECK,
     "provisional lists keys that don't exist: footer_name"),
    ("an audit date that isn't YYYY-MM-DD", {"sources": {sf.STRINGS: SRC[sf.STRINGS].replace('"audited": "2026-12-02"', '"audited": "2 December 2026"')}}, CHECK,
     "audited must be a date written as YYYY-MM-DD"),
    ("a footer token that differs from orisod.css", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE].replace("--o-link:#7aa7ff;", "--o-link:#7ab0ff;")}}, CHECK,
     "--o-link is #7ab0ff in dark theme, but assets/css/orisod.css has #7aa7ff"),
    ("orisod.css changing a token the footer copies", {"sources": {sf.ORISOD_CSS: SRC[sf.ORISOD_CSS].replace("--o-muted:#475569;", "--o-muted:#526073;")}}, CHECK,
     "--o-muted is #475569 in light theme, but assets/css/orisod.css has #526073"),
    ("a token used without being carried", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE] + ".o-footer-x{color:var(--o-success);}" + SNL[sf.CSS_SOURCE]}}, CHECK,
     "uses var(--o-success) without defining it in .o-footer"),
    ("a token missing its light value", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE].replace("  --o-text:#0f172a;" + SNL[sf.CSS_SOURCE], "")}}, CHECK,
     "--o-text isn't redefined for light theme"),
    ("a token that isn't in orisod.css", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE].replace("--o-footer-grid:rgba(122,167,255,.07);", "--o-grid:rgba(122,167,255,.07);")}}, CHECK,
     "defines --o-grid, which isn't a token in assets/css/orisod.css"),
    ("a CSS source with </style> in it", {"sources": {sf.CSS_SOURCE: SRC[sf.CSS_SOURCE] + "/* </style> */" + SNL[sf.CSS_SOURCE]}}, CHECK,
     "contains a </style> tag"),
    ("a template naming an icon that isn't vendored", {"sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace("{{icon:laptop o-footer-icon}}", "{{icon:monitor-x o-footer-icon}}")}}, CHECK,
     "uses the icon monitor-x, but assets/vendor/lucide/1.72.0/icons/monitor-x.svg isn't vendored"),
    ("a template without its lang-es section", {"sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace("<!-- @lang-es -->", "<!-- @lang-spanish -->")}}, CHECK,
     "has no @lang-es section"),
    ("a template placeholder with no value", {"sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace("{{tagline}}", "{{slogan}}")}}, CHECK,
     "no value for {{slogan}}"),
    # links
    ("a footer link to a page that doesn't exist (not allowlisted)", {"pages": {"about/index.html": None}}, LINKS,
     "the footer links /about/, but about/index.html doesn't exist"),
    ("a footer link to FAQ once its page is gone (no longer allowlisted)", {"pages": {"es/faq/index.html": None}}, LINKS,
     "the footer links /es/faq/, but es/faq/index.html doesn't exist"),
    ("an allowlisted (--planned) page that exists now", {}, LINKS,
     "ALLOWLIST has /faq/, which exists now", "--planned", "/faq/"),
    ("a footer link to a section that isn't on the page", {"pages": {"tools/index.html": stub("tools/index.html", '<section id="image"></section><section id="utility"></section>')}}, LINKS,
     "the footer links /tools/#pdf, but tools/index.html has no id=\"pdf\""),
    ("an allowlisted (--planned) page the footer no longer links", {"pages": {"faq/index.html": None, "es/faq/index.html": None},
     "sources": {sf.TEMPLATE: SRC[sf.TEMPLATE].replace('        <li><a href="{{faq_url}}">{{resources_faq}}</a></li>' + SNL[sf.TEMPLATE], "")}}, LINKS,
     "ALLOWLIST has /faq/, which the footer no longer links", "--planned", "/faq/", "/es/faq/"),
]


def write_mode_checks(tmp):
    failures, count = 0, 0

    def ok(cond, name):
        nonlocal failures, count
        print(("  PASS  " if cond else "  FAIL  ") + name)
        failures += 0 if cond else 1
        count += 1

    # --write repairs stale regions and touches nothing outside them
    root = tmp / "write"
    root.mkdir()
    home = sf.lf(HOME[EN]).replace(NL, CRLF)  # a CRLF copy, whatever the checkout's line endings
    stale_css = home.replace(region(home, "css"), sf.CSS_START + CRLF + ".stale{}" + CRLF + sf.CSS_END)
    stale = stale_css.replace(region(home), sf.HTML_START + CRLF + "<p>stale</p>" + CRLF + sf.HTML_END)
    build(root, pages={EN: stale})
    code, out = run(SYNC, root, "--write")
    got = (root / EN).read_bytes().decode("utf-8")
    ok(code == 0 and got == home, "--write rewrites stale regions back to the generated ones, byte for byte (CRLF kept)")
    tail = home[home.index(sf.HTML_END):]
    ok(got.endswith(tail), "--write leaves the text after the end markers as it was")
    code, out = run(SYNC, root, "--write")
    n = len(HOME) + len(LINKED)
    ok(code == 0 and f"{n} in sync, 0 rewritten" in out, "a second --write changes nothing")
    build(root, pages={EN: home.replace(region(home, "head") + CRLF, "")})
    code, out = run(SYNC, root, "--write")
    ok(code == 0 and (root / EN).read_bytes().decode("utf-8") == home,
       "--write puts a missing head region back right after the theme script, byte for byte (CRLF kept)")
    code, out = run(SYNC, root, "--write")
    ok(code == 0 and f"{n} in sync, 0 rewritten" in out, "a --write after that changes nothing")
    root_u = tmp / "write-unadopted"
    root_u.mkdir()
    build(root_u, pages={"a-tool/index.html": UNADOPTED})
    code, out = run(SYNC, root_u, "--write")
    ok(code == 1 and (root_u / "a-tool/index.html").read_bytes().decode("utf-8") == UNADOPTED,
       "--write reports a page without the footer and leaves it untouched (only --add adopts it)")

    # SWITCH_ENABLED both ways: the switch is in the HTML with hidden either way; True adds its two scripts
    on, off = sf.Source(root, switch_enabled=True), sf.Source(root, switch_enabled=False)
    hidden_switch = 'role="switch" aria-checked="true" hidden>'
    ok(hidden_switch in on.region("html", EN) and hidden_switch in off.region("html", EN),
       "the switch is written with the hidden attribute whether SWITCH_ENABLED is True or False (no JavaScript: no switch)")
    ok('localStorage.getItem("orisod-footer-strip")' in on.region("html", EN) and on.region("js", EN).startswith("<script>")
       and "stripRemember" in on.region("js", EN),
       "SWITCH_ENABLED True writes the @prepaint script after the footer and site-footer.js in the script region")
    ok("<script" not in off.region("html", EN) and off.region("js", EN) == "" and off.region("head", EN) == "",
       "SWITCH_ENABLED False writes none of the scripts (empty script and head regions), so the switch stays hidden")
    ok(on.region("head", EN) == '<script>try{if(localStorage.getItem("orisod-footer-strip")==="hidden")'
       'document.documentElement.setAttribute("data-o-footer-strip","hidden");}catch(e){}</script>' + NL
       and on.region("head", "404.html") == on.region("head", EN),
       "SWITCH_ENABLED True writes the head script: only the saved choice read (in try/catch), only the marker on <html> set")
    on_404 = on.region("html", "404.html")
    ok(on_404.count("localStorage.getItem") == 1 and on_404.index("</template>") < on_404.index("localStorage.getItem"),
       "the 404 page gets one @prepaint script, after its Spanish <template>")
    ok(sf.SWITCH_ENABLED is True and hidden_switch in HOME[EN] and region(HOME[EN], "js").count("stripRemember") >= 1,
       "the real homepages carry the switch and both scripts (SWITCH_ENABLED is True)")
    code, _ = sf.run(root, write_changes=True, switch_enabled=False)
    plain = (root / EN).read_bytes().decode("utf-8")
    code2, out2 = sf.run(root, check=True)
    code3, _ = sf.run(root, check=True, switch_enabled=False)
    ok(code == 0 and "stripRemember" not in plain and code2 == 1 and any("out of date: index.html" in x for x in out2) and code3 == 0,
       "a site synced with SWITCH_ENABLED False passes a check run that way and is out of date while it is True")

    # --add turns the old homepages back into exactly the adopted ones
    old_css = sf.lf((FIXTURES / "footer-old.css").read_bytes().decode("utf-8"))  # LF, like t below; PNL is applied at the end
    for rel, fixture in (("index.html", "footer-old.en.html.txt"), ("es/index.html", "footer-old.es.html.txt")):
        old_footer = sf.lf((FIXTURES / fixture).read_bytes().decode("utf-8"))
        t = sf.lf(HOME[rel])
        t = t.replace(sf.lf(region(HOME[rel], "css")) + NL, "")
        t = t.replace(sf.lf(region(HOME[rel], "js")) + NL, "")
        t = t.replace(sf.lf(region(HOME[rel], "head")) + NL, "")
        t = t.replace("</main>" + NL + sf.lf(region(HOME[rel])) + NL, old_footer + "</main>" + NL)
        anchor = ".tool-card-desc{font-size:13px;color:var(--muted-text);line-height:1.45;}" + NL
        assert t.count(anchor) == 1
        t = t.replace(anchor, anchor + old_css)
        old_page = t.replace(NL, PNL)
        root = tmp / ("add-" + rel.replace("/", "-"))
        root.mkdir()
        build(root, pages={rel: old_page})
        code, out = run(SYNC, root, "--check")
        ok(code == 1 and f"{rel}: has no generated footer" in out, f"{rel} with its old footer fails --check")
        code, out = run(SYNC, root, "--write", "--add", rel)
        ok(code == 0 and (root / rel).read_bytes().decode("utf-8") == HOME[rel],
           f"--add of {rel} with its old footer gives back exactly the adopted page" + ("" if code == 0 else f" ({out})"))
        if rel == "index.html":
            root2 = tmp / "add-refused"
            root2.mkdir()
            build(root2, pages={rel: old_page.replace("Privacy</a>", "Privacy policy</a>", 1)})
            code, out = run(SYNC, root2, "--write", "--add", rel)
            ok(code == 1 and "has an old footer that isn't a known copy" in out and (root2 / rel).read_bytes().decode("utf-8") == old_page.replace("Privacy</a>", "Privacy policy</a>", 1),
               "--add refuses an old footer that isn't a known copy, and writes nothing")
            build(root2, pages={rel: old_page.replace("margin-top:40px;", "margin-top:48px;", 1)})
            code, out = run(SYNC, root2, "--write", "--add", rel)
            ok(code == 1 and "has old footer CSS that isn't a known copy" in out, "--add refuses old footer CSS that isn't a known copy")
            build(root2, pages={rel: old_page.replace('<div class="footer-brand-desc">Free,', '<div class="footer-brand-desc">Totally free,', 1)})
            code, out = run(SYNC, root2, "--write", "--add", rel)
            ok(code == 1 and "has an old footer whose tagline isn't a known one" in out, "--add refuses an old footer whose tagline isn't a known one")
            no_nav_js = old_page.replace(sf.NAV_JS_END, "<!-- site-nav.js: gone -->", 1)
            build(root2, pages={rel: no_nav_js})
            code, out = run(SYNC, root2, "--write", "--add", rel)
            ok(code == 1 and "has no site-nav.js region, so there is nowhere to put the footer script" in out and (root2 / rel).read_bytes().decode("utf-8") == no_nav_js,
               "--add refuses a page without the site-nav.js region, and writes nothing")
            outside = old_page.replace(old_footer.replace(NL, PNL), "", 1).replace("</main>" + PNL, "</main>" + PNL + old_footer.replace(NL, PNL), 1)
            build(root2, pages={rel: outside})
            code, out = run(SYNC, root2, "--write", "--add", rel)
            ok(code == 1 and "has its old footer outside <main>" in out and (root2 / rel).read_bytes().decode("utf-8") == outside,
               "--add refuses an old footer outside <main>, and writes nothing")
    # charset_margin: the whole tag must end within 1024 bytes, counted as published (LF, UTF-8 bytes)
    tag = '<meta charset="utf-8">'
    head = lambda pad: "<html><head>" + pad + tag + "</head><body></body></html>"  # noqa: E731
    exact = "x" * (sf.CHARSET_LIMIT - len("<html><head>") - len(tag))
    ok(sf.charset_margin(head(exact)) == 0 and sf.charset_margin(head(exact + "x")) == -1,
       "a <meta charset> ending exactly at byte 1024 passes (margin 0); one byte later fails (margin -1)")
    crlf = "<html><head>" + (CRLF * 10) + tag + "</head></html>"
    ok(sf.charset_margin(crlf) == sf.CHARSET_LIMIT - len("<html><head>") - 10 - len(tag),
       "line endings count as LF, as GitHub Pages serves the page")
    ok(sf.charset_margin("<html><head>" + "é" * 10 + tag + "</head></html>") == sf.CHARSET_LIMIT - len("<html><head>") - 20 - len(tag),
       "a non-ASCII character counts as its UTF-8 bytes")
    ok(sf.charset_margin('<html><head><META CHARSET="UTF-8"></head></html>') is not None
       and sf.charset_margin("<html><head></head><body>" + tag + "</body></html>") is None,
       "the tag is matched in any case, and only inside <head>")
    code, out = sf.run(REPO, check=True)
    ok(code == 0 and "<meta charset> ends within the first 1024 bytes, smallest margin" in out[-1],
       "the check prints the smallest margin on the real site")
    return failures, count


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    failures = 0
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for i, (name, kw, script, expect, *args) in enumerate(CASES):
            root = tmp / f"case{i}"
            root.mkdir()
            build(root, **kw)
            code, out = run(script, root, *args)
            good = (code == 0) if expect is None else (code == 1 and expect in out)
            print(("  PASS  " if good else "  FAIL  ") + name + ("" if expect is None else f": {script.name} failed"))
            if not good:
                failures += 1
                print("    expected " + ("a pass" if expect is None else repr(expect)) + f", got exit {code}:")
                print("    " + out.replace(NL, NL + "    "))
        write_failures, write_count = write_mode_checks(tmp)
        failures += write_failures
    total = len(CASES) + write_count
    print(f"{total - failures} of {total} footer checks passed." if not failures else f"{failures} footer test(s) failed.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
