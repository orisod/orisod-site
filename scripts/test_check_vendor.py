#!/usr/bin/env python3
"""Negative tests for check_vendor.py's tarball-member, vendor-path, stylesheet-path, flag-folder, wa.me, share-link (both share pages), on-demand script, used_by and inlined_by rules, and the rule that only the Contact pages send data out (their form, to FORM_ENDPOINTS).

Builds a tiny site in a temporary folder (one page, one vendored "font" taken from
a release tarball, its LICENSE, two circle-flags images and theirs, a
WhatsApp link generator page, a shared stylesheet in assets/css, and a Merge PDF page
and its /es/ twin that load a vendored "PDF.js" on demand, and two vendored "icons" that the
nav template and an icon page name for sync_nav.py and sync_icons.py to inline), checks that check_vendor.py passes on it, then
breaks it one way at a time and checks that check_vendor.py fails with the
expected message. Run after changing either rule:

  python scripts/test_check_vendor.py   (CI: check-vendor)
"""
import copy
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

CHECK = Path(__file__).resolve().parent / "check_vendor.py"
URL = "https://example.org/releases/demo-fonts-1.0.tar.gz"
FOLDER = "assets/vendor/demo-font/1.0/"
FONT = b"not really a font, only bytes to hash"
LICENSE = b"Demo license text\n"
FLAGS = "assets/vendor/circle-flags/9.9/"
FLAG_SVG = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
PDFJS = "assets/vendor/pdfjs/9.9/"
PDFJS_JS = b"window.pdfjsLib = {};"
PDFJS_WORKER_JS = b"self.onmessage = null;"
PDFLIB = "assets/vendor/pdf-lib/9.9/"
PDFLIB_JS = b"window.PDFLib = {};"
ICONS = "assets/vendor/demo-icons/9.9/"
ICON_SVG = b"<svg xmlns='http://www.w3.org/2000/svg'><path d='M0 0'/></svg>"
GENERATORS = ["scripts/sync_nav.py", "scripts/sync_icons.py"]


def entry(name, data):
    return {"path": FOLDER + name, "source": URL, "member": "demo-fonts-1.0/" + name,
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


MANIFEST = {"about": "test", "libraries": [{
    "name": "demo-font", "version": "1.0", "license": "OFL-1.1", "used_by": ["index"],
    "release_archive": {"url": URL, "sha256": "0" * 64, "bytes": 1, "checksum_from": "a test"},
    "files": [entry("Demo-Regular.ttf", FONT)],
    "license_file": entry("LICENSE", LICENSE),
}, {
    "name": "circle-flags", "version": "9.9", "license": "MIT", "used_by": ["whatsapp-link-generator"],
    "files": [{"path": FLAGS + c + ".svg", "source": "https://example.org/flags/" + c + ".svg",
               "sha256": hashlib.sha256(FLAG_SVG).hexdigest(), "bytes": len(FLAG_SVG)} for c in ("ar", "mx")],
    "license_file": {"path": FLAGS + "LICENSE", "source": "https://example.org/LICENSE",
                     "sha256": hashlib.sha256(LICENSE).hexdigest(), "bytes": len(LICENSE)},
}, {
    "name": "pdfjs", "version": "9.9", "license": "Apache-2.0", "used_by": ["merge-pdf", "pdf-block"],
    "files": [{"path": PDFJS + n, "source": "https://example.org/pdfjs/" + n, "sha256": hashlib.sha256(b).hexdigest(), "bytes": len(b)}
              for n, b in (("pdf.min.js", PDFJS_JS), ("pdf.worker.min.js", PDFJS_WORKER_JS))],
    "license_file": {"path": PDFJS + "LICENSE", "source": "https://example.org/LICENSE",
                     "sha256": hashlib.sha256(LICENSE).hexdigest(), "bytes": len(LICENSE)},
}, {
    "name": "pdf-lib", "version": "9.9", "license": "MIT", "used_by": ["merge-pdf", "pdf-block"],
    "files": [{"path": PDFLIB + "pdf-lib.min.js", "source": "https://example.org/pdf-lib.min.js",
               "sha256": hashlib.sha256(PDFLIB_JS).hexdigest(), "bytes": len(PDFLIB_JS)}],
    "license_file": {"path": PDFLIB + "LICENSE", "source": "https://example.org/LICENSE",
                     "sha256": hashlib.sha256(LICENSE).hexdigest(), "bytes": len(LICENSE)},
}, {
    "name": "demo-icons", "version": "9.9", "license": "ISC", "used_by": [], "inlined_by": list(GENERATORS),
    "files": [{"path": ICONS + "icons/" + n + ".svg", "source": "https://example.org/icons/" + n + ".svg",
               "sha256": hashlib.sha256(ICON_SVG).hexdigest(), "bytes": len(ICON_SVG)} for n in ("alpha", "beta")],
    "license_file": {"path": ICONS + "LICENSE", "source": "https://example.org/LICENSE",
                     "sha256": hashlib.sha256(LICENSE).hexdigest(), "bytes": len(LICENSE)},
}]}
ICON_LIB = 4  # the demo-icons entry, for broken(..., lib=ICON_LIB)
# The nav template: {{icon:NAME}} in a section; the comment above the first section names a placeholder
# icon, as the real template does, which sync_nav.py never inlines and the check must ignore.
NAV_TEMPLATE = """<!-- Template. {{icon:name}} is an icon. -->
<!-- @header -->
<header><a href="/">{{icon:alpha nav-icon}}</a></header>
"""
ICON_PAGE = """<!doctype html><html><head><title>i</title></head><body><main><svg class="o-icon" data-lucide="beta"></svg></main></body></html>
"""
# The frame's settings (sync_frame.py), written only by the cases that use them.
FRAME_SETTINGS = '{"guide_icon": "beta", "idle_upload_icon": "beta"}'
# The footer template (sync_footer.py), written only by the cases that use it; the same shape as the nav's.
FOOTER_TEMPLATE = """<!-- Template. {{icon:name}} is an icon. -->
<!-- @footer -->
<footer><ul><li>{{icon:beta o-footer-icon}}<span>No ads</span></li></ul></footer>
"""
PAGE = """<!doctype html><html><head><title>t</title><style>@font-face{font-family:"Demo";src:url("/assets/vendor/demo-font/1.0/Demo-Regular.ttf")}</style></head><body><main>t</main>
<script>
const FONT_FILES = ["/assets/vendor/demo-font/1.0/Demo-Regular.ttf"];
fetch(FONT_FILES[0]);
fetch(`${location.origin}/assets/vendor/demo-font/1.0/Demo-Regular.ttf`);
</script></body></html>
"""
WA_PAGE = """<!doctype html><html><head><title>w</title></head><body><main>w
<!-- share-tool: start. Generated by scripts/sync_share.py from assets/share/share-tool.html and assets/share/strings.json; edit those, not this region. -->
<!-- share-tool: end -->
</main>
<script>
const FLAG_DIR = "/assets/vendor/circle-flags/9.9/";
const FLAG_CODES = "ar mx";
img.src = FLAG_DIR + code + ".svg";
link.href = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
const SHARE = "https://t.me/share/url?url=" + enc(u) + "&text=" + enc(t);
</script></body></html>
"""


# A second page with the "Share this tool" button: its share links are allowed, a WhatsApp chat link isn't.
RBP_PAGE = """<!doctype html><html><head><title>r</title></head><body><main>r
<!-- share-tool: start. Generated by scripts/sync_share.py from assets/share/share-tool.html and assets/share/strings.json; edit those, not this region. -->
<!-- share-tool: end -->
</main>
<script>
const SHARE = ["https://wa.me/?text=" + enc(t), "https://t.me/share/url?url=" + enc(u), "https://www.reddit.com/submit?url=" + enc(u)];
</script></body></html>
"""


# Merge PDF loads PDF.js and pdf-lib when the first PDF is added: <script>s it creates, pointed at the vendored
# files through consts.
LAZY_PAGE = """<!doctype html><html><head><title>m</title></head><body><main>m</main>
<script>
const PDFJS_SRC = "/assets/vendor/pdfjs/9.9/pdf.min.js";
const PDFLIB_SRC = "/assets/vendor/pdf-lib/9.9/pdf-lib.min.js";
let script = null;
function loadPdfLib() {
  const lib = document.createElement('script');
  lib.src = PDFLIB_SRC;
  document.body.appendChild(lib);
}
function load() {
  script = document.createElement('script');
  script.src = PDFJS_SRC;
  script.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdfjs/9.9/pdf.worker.min.js"; };
  document.body.appendChild(script);
  const img = document.createElement('img');
  img.src = thumbUrl;
}
</script></body></html>
"""


# A page pair that loads PDF.js and pdf-lib through the Orisod loader block (the real source, copied as
# sync_loader.py does) and declares them in ORISOD_LIBS, as Merge PDF does since 2026-11-15.
LOADER_JS = (Path(__file__).resolve().parent.parent / "assets/js/orisod-loader.js").read_text(encoding="utf-8").replace(chr(13) + chr(10), chr(10))
LOADER_START = ("// Orisod loader: start. Generated from assets/js/orisod-loader.js by scripts/sync_loader.py; "
                "edit that file, not this block.")
LIBS = ('const ORISOD_LIBS = {\n'
        '  "pdfjs": {"src": "/assets/vendor/pdfjs/9.9/pdf.min.js", "global": "pdfjsLib", '
        '"pdfjsWorker": "/assets/vendor/pdfjs/9.9/pdf.worker.min.js", "timeoutMs": 60000, "blocks": false},\n'
        '  "pdflib": {"src": "/assets/vendor/pdf-lib/9.9/pdf-lib.min.js", "global": "PDFLib", "timeoutMs": 60000, "blocks": true}\n'
        '};\n')
BLOCK_PAGE = ("<!doctype html><html><head><title>b</title></head><body><main>b</main>\n<script>\n"
              + LOADER_START + "\n" + LOADER_JS + "// Orisod loader: end\n" + LIBS
              + 'async function go() {\n  const worker = await orisodLoad("pdfjs");\n  const lib = await orisodLoad("pdflib");\n'
              + '  if (!orisodLoaded("pdfjs")) return;\n}\n</script></body></html>\n')


# The Contact pages post one form to their Formspree endpoint (FORM_ENDPOINTS), written once, in the HTML; the script
# posts it with fetch(form.action, ...).
FORMSPREE = "https://formspree.io/f/xjyrgvgr"
CONTACT_PAGE = ("<!doctype html><html><head><title>c</title></head><body><main>\n"
                f'<form id="contactForm" action="{FORMSPREE}" method="post"><input name="message"><button>Send</button></form>\n'
                "</main>\n<script>\nconst form = document.getElementById('contactForm');\n"
                "form.addEventListener('submit', async (e) => {\n  e.preventDefault();\n"
                "  const res = await fetch(form.action, { method: 'POST', body: new FormData(form), headers: { Accept: 'application/json' } });\n"
                "});\n</script></body></html>\n")


def contact_both(old, new):
    """The same change on the EN and ES Contact pages."""
    page = CONTACT_PAGE.replace(old, new)
    assert page != CONTACT_PAGE, old
    return {"contact_page": page, "contact_es": page}


def block_both(old, new):
    """The same change on the EN and ES block pages (so the EN/ES rule doesn't hide the one under test)."""
    page = BLOCK_PAGE.replace(old, new)
    assert page != BLOCK_PAGE, old
    return {"block_page": page, "block_es": page}


# The shared stylesheet (assets/css/orisod.css in the real site) points at the vendored font too.
SITE_CSS = "@font-face{font-family:Demo;src:url(/assets/vendor/demo-font/1.0/Demo-Regular.ttf) format(\"truetype\")}" + chr(10)


def build(root, manifest=MANIFEST, page=PAGE, site_js=None, wa_page=WA_PAGE, rbp_page=RBP_PAGE, site_css=SITE_CSS, lazy_page=LAZY_PAGE, lazy_es=None,
          pdflib_js=PDFLIB_JS, block_page=BLOCK_PAGE, block_es=None, loader_js=LOADER_JS, more_pages=None,
          nav_template=NAV_TEMPLATE, icon_page=ICON_PAGE, footer_template=None, frame_settings=None, contact_page=CONTACT_PAGE, contact_es=None):
    for folder, html in (("contact", contact_page), ("es/contact", CONTACT_PAGE if contact_es is None else contact_es)):
        (root / folder).mkdir(parents=True)
        (root / folder / "index.html").write_text(html, encoding="utf-8")
    (root / FOLDER).mkdir(parents=True)
    (root / FOLDER / "Demo-Regular.ttf").write_bytes(FONT)
    (root / FOLDER / "LICENSE").write_bytes(LICENSE)
    (root / FLAGS).mkdir(parents=True)
    for c in ("ar", "mx"):
        (root / FLAGS / (c + ".svg")).write_bytes(FLAG_SVG)
    (root / FLAGS / "LICENSE").write_bytes(LICENSE)
    (root / "whatsapp-link-generator").mkdir()
    (root / "whatsapp-link-generator/index.html").write_text(wa_page, encoding="utf-8")
    (root / "remove-blank-pages").mkdir()
    (root / "remove-blank-pages/index.html").write_text(rbp_page, encoding="utf-8")
    (root / PDFJS).mkdir(parents=True)
    (root / PDFJS / "pdf.min.js").write_bytes(PDFJS_JS)
    (root / PDFJS / "pdf.worker.min.js").write_bytes(PDFJS_WORKER_JS)
    (root / PDFJS / "LICENSE").write_bytes(LICENSE)
    (root / PDFLIB).mkdir(parents=True)
    (root / PDFLIB / "pdf-lib.min.js").write_bytes(pdflib_js)
    (root / PDFLIB / "LICENSE").write_bytes(LICENSE)
    (root / ICONS / "icons").mkdir(parents=True)
    for n in ("alpha", "beta"):
        (root / ICONS / "icons" / (n + ".svg")).write_bytes(ICON_SVG)
    (root / ICONS / "LICENSE").write_bytes(LICENSE)
    (root / "assets/nav").mkdir(parents=True)
    (root / "assets/nav/site-nav.html").write_text(nav_template, encoding="utf-8")
    if footer_template is not None:
        (root / "assets/footer").mkdir(parents=True)
        (root / "assets/footer/site-footer.html").write_text(footer_template, encoding="utf-8")
    if frame_settings is not None:
        (root / "assets/frame").mkdir(parents=True)
        (root / "assets/frame/frame.json").write_text(frame_settings, encoding="utf-8")
    (root / "icons-demo").mkdir()
    (root / "icons-demo/index.html").write_text(icon_page, encoding="utf-8")
    for folder, html in (("merge-pdf", lazy_page), ("es/merge-pdf", LAZY_PAGE if lazy_es is None else lazy_es)):
        (root / folder).mkdir(parents=True)
        (root / folder / "index.html").write_text(html, encoding="utf-8")
    for folder, html in (("pdf-block", block_page), ("es/pdf-block", BLOCK_PAGE if block_es is None else block_es)):
        (root / folder).mkdir(parents=True)
        (root / folder / "index.html").write_text(html, encoding="utf-8")
    (root / "assets/js").mkdir(parents=True)
    (root / "assets/js/orisod-loader.js").write_text(loader_js, encoding="utf-8")
    (root / "assets/vendor/manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (root / ".gitattributes").write_text("assets/vendor/** -text\n", encoding="utf-8")
    (root / "index.html").write_text(page, encoding="utf-8")
    (root / "assets/css").mkdir(parents=True)
    (root / "assets/css/site.css").write_text(site_css, encoding="utf-8")
    if site_js is not None:
        (root / "assets/js/site.js").write_text(site_js, encoding="utf-8")
    for rel, html in (more_pages or {}).items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(html, encoding="utf-8")


def run(**kw):
    with tempfile.TemporaryDirectory() as d:
        build(Path(d), **kw)
        r = subprocess.run([sys.executable, str(CHECK), "--root", d], capture_output=True, text=True, encoding="utf-8")
        return r.returncode, r.stdout + r.stderr


def broken(change, lib=0):
    m = copy.deepcopy(MANIFEST)
    change(m["libraries"][lib])
    return m


FONT_FETCH = 'fetch("/assets/vendor/demo-font/1.0/Demo-Regular.ttf");'


CASES = [
    # (label, kwargs, expected text in the failure; None means it must pass)
    ("the valid demo site", {}, None),
    ("a member file without a release_archive", {"manifest": broken(lambda lib: lib.pop("release_archive"))},
     "needs a release_archive"),
    ("a member whose source isn't the tarball", {"manifest": broken(lambda lib: lib["files"][0].update(source="https://example.org/other.tar.gz"))},
     "its source must be the release_archive url"),
    ("a member path with ..", {"manifest": broken(lambda lib: lib["files"][0].update(member="../Demo-Regular.ttf"))},
     "same file name, at a relative path inside the tarball"),
    ("a member with another file name", {"manifest": broken(lambda lib: lib["files"][0].update(member="demo-fonts-1.0/Other.ttf"))},
     "same file name, at a relative path inside the tarball"),
    ("a release_archive without checksum_from", {"manifest": broken(lambda lib: lib["release_archive"].pop("checksum_from"))},
     "release_archive needs"),
    ("a release_archive no file uses", {"manifest": broken(lambda lib: [e.pop("member") for e in lib["files"] + [lib["license_file"]]])},
     "no file names a member of it"),
    ("a page fetching a vendor file not in the manifest", {"page": PAGE.replace("fetch(FONT_FILES[0]);", 'fetch("/assets/vendor/demo-font/1.0/Missing.ttf");')},
     "names /assets/vendor/demo-font/1.0/Missing.ttf, which isn't a library file"),
    ("a page naming a vendor file through a constant", {"page": PAGE.replace("Demo-Regular.ttf\"]", "Demo-Bold.ttf\"]")},
     "names /assets/vendor/demo-font/1.0/Demo-Bold.ttf"),
    ("a page fetching the license file", {"page": PAGE.replace("fetch(FONT_FILES[0]);", "fetch('/assets/vendor/demo-font/1.0/LICENSE.txt');")},
     "names /assets/vendor/demo-font/1.0/LICENSE.txt"),
    ("a template-literal fetch of a missing file", {"page": PAGE.replace("1.0/Demo-Regular.ttf`", "1.0/Gone.ttf`")},
     "names /assets/vendor/demo-font/1.0/Gone.ttf"),
    ("the site's own JS naming a missing vendor file", {"site_js": 'fetch("/assets/vendor/demo-font/2.0/Demo-Regular.ttf");\n'},
     "assets/js/site.js: a script names /assets/vendor/demo-font/2.0/Demo-Regular.ttf"),
    ("an inline <style> pointing at a vendor file not in the manifest", {"page": PAGE.replace("1.0/Demo-Regular.ttf\")}", "1.0/Demo-Bold.woff2\")}")},
     "index.html: a stylesheet points at /assets/vendor/demo-font/1.0/Demo-Bold.woff2, which isn't a library file"),
    ("an inline <style> pointing at the license file", {"page": PAGE.replace("1.0/Demo-Regular.ttf\")}", "1.0/LICENSE\")}")},
     "index.html: a stylesheet points at /assets/vendor/demo-font/1.0/LICENSE"),
    ("the shared stylesheet pointing at a missing vendor file", {"site_css": SITE_CSS.replace("demo-font/1.0/", "demo-font/2.0/")},
     "assets/css/site.css: a stylesheet points at /assets/vendor/demo-font/2.0/Demo-Regular.ttf"),
    ("the shared stylesheet importing from another host", {"site_css": "@import url(https://fonts.example.org/demo.css);" + chr(10) + SITE_CSS},
     "assets/css/site.css: imports or loads something from another host"),
    ("FLAG_CODES naming a flag that isn't vendored", {"wa_page": WA_PAGE.replace('"ar mx"', '"ar mx br"')},
     "FLAG_CODES names flags that aren't library files in assets/vendor/manifest.json under /assets/vendor/circle-flags/9.9/: br"),
    ("FLAG_DIR pointing at another version", {"wa_page": WA_PAGE.replace("circle-flags/9.9/", "circle-flags/9.8/")},
     "a script names the folder /assets/vendor/circle-flags/9.8/, which holds no library file"),
    ("a page using the flag folder without FLAG_CODES", {"wa_page": WA_PAGE.replace('const FLAG_CODES = "ar mx";', "")},
     "doesn't declare const FLAG_DIR"),
    ("FLAG_CODES with an upper-case code", {"wa_page": WA_PAGE.replace('"ar mx"', '"ar MX"')},
     "FLAG_CODES must be distinct two-letter lowercase codes"),
    ("a wa.me link on a page that isn't the WhatsApp tool", {"page": PAGE.replace("</script>", "location.href = 'https://wa.me/123';\n</script>")},
     "index.html: inline script refers to https://wa.me/123 on another host"),
    ("a share link on a page that isn't the WhatsApp tool", {"page": PAGE.replace("</script>", "a.href = 'https://t.me/share/url?url=x';\n</script>")},
     "index.html: inline script refers to https://t.me/share/url?url=x on another host"),
    ("a WhatsApp chat link on a page that only shares", {"rbp_page": RBP_PAGE.replace("https://wa.me/?text=", "https://wa.me/447400123456?text=")},
     "remove-blank-pages/index.html: inline script refers to https://wa.me/447400123456?text= on another host"),
    ("share links on a page without the generated share button", {"rbp_page": RBP_PAGE.replace("<!-- share-tool: start.", "<!-- share tool start.")},
     "remove-blank-pages/index.html: inline script refers to https://wa.me/?text="),
    ("another address on a share host, on the second share page", {"rbp_page": RBP_PAGE.replace("reddit.com/submit?url=", "reddit.com/r/all?url=")},
     "remove-blank-pages/index.html: inline script refers to https://www.reddit.com/r/all?url= on another host"),
    # used_by: exactly the pages that load one of the library's files, named by folder, EN and ES sharing one entry.
    ("used_by missing a page that fetches the library", {"wa_page": WA_PAGE.replace("</script>", FONT_FETCH + "\n</script>")},
     'whatsapp-link-generator/index.html: loads demo-font@1.0, but its used_by in assets/vendor/manifest.json doesn\'t list "whatsapp-link-generator"'),
    ("used_by missing a page that loads it with a <script src>",
     {"rbp_page": RBP_PAGE.replace("</main>", '</main>\n<script src="/assets/vendor/demo-font/1.0/Demo-Regular.ttf"></script>')},
     'remove-blank-pages/index.html: loads demo-font@1.0, but its used_by'),
    ("used_by missing a page that loads it with a <link>",
     {"rbp_page": RBP_PAGE.replace("<title>r</title>", '<title>r</title><link rel="preload" href="/assets/vendor/demo-font/1.0/Demo-Regular.ttf" as="font">')},
     'remove-blank-pages/index.html: loads demo-font@1.0, but its used_by'),
    ("used_by missing a page only the ES twin of which loads it",
     {"more_pages": {"es/remove-blank-pages/index.html": RBP_PAGE.replace("</script>", FONT_FETCH + "\n</script>")}},
     'es/remove-blank-pages/index.html: loads demo-font@1.0, but its used_by in assets/vendor/manifest.json doesn\'t list "remove-blank-pages"'),
    ("an ES twin loading a listed library", {"more_pages": {"es/index.html": PAGE}}, None),
    ("used_by listing a page that doesn't load it", {"manifest": broken(lambda lib: lib["used_by"].append("remove-blank-pages"))},
     'library demo-font@1.0: used_by lists "remove-blank-pages", but no page loads a file of it'),
    ("used_by naming a page by its path, not its folder", {"manifest": broken(lambda lib: lib.update(used_by=["/whatsapp-link-generator/"]), lib=1)},
     'library circle-flags@9.9: used_by lists "/whatsapp-link-generator/", but no page loads a file of it'),
    ("a page loading a library without used_by", {"manifest": broken(lambda lib: lib.pop("used_by"))},
     "library demo-font@1.0: needs a used_by list"),
    ("used_by listing a page twice", {"manifest": broken(lambda lib: lib["used_by"].append("index"))},
     'library demo-font@1.0: used_by lists "index" 2 times'),
    ("a library with an empty used_by and no inlined_by that no page loads",
     {"manifest": broken(lambda lib: lib.pop("inlined_by"), lib=ICON_LIB)},
     "library demo-icons@9.9: used_by is empty and no page loads it"),
    # inlined_by: a library its generators write into pages (Lucide's icons): used_by [], every icon inlined, none loaded.
    ("inlined: an icon its generator no longer inlines", {"icon_page": ICON_PAGE.replace("beta", "alpha")},
     'library demo-icons@9.9: the icon "beta" (assets/vendor/demo-icons/9.9/icons/beta.svg) isn\'t inlined by any of '
     "scripts/sync_nav.py, scripts/sync_icons.py"),
    ("inlined: a listed generator that inlines none of its icons",
     {"nav_template": NAV_TEMPLATE.replace("{{icon:alpha nav-icon}}", "Home"), "icon_page": ICON_PAGE.replace("</main>", '<svg data-lucide="alpha"></svg></main>')},
     "library demo-icons@9.9: inlined_by lists scripts/sync_nav.py, but it inlines none of its icons"),
    ("inlined: an unknown generator", {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_widgets.py"), lib=ICON_LIB)},
     'library demo-icons@9.9: inlined_by lists "scripts/sync_widgets.py", which isn\'t a known generator'),
    # The footer generator (sync_footer.py) reads {{icon:NAME}} in assets/footer/site-footer.html, after its header comment.
    ("inlined: the footer generator inlining an icon (its header comment ignored)",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_footer.py"), lib=ICON_LIB), "footer_template": FOOTER_TEMPLATE}, None),
    ("inlined: the footer generator listed but inlining none of its icons",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_footer.py"), lib=ICON_LIB),
      "footer_template": FOOTER_TEMPLATE.replace("{{icon:beta o-footer-icon}}", "")},
     "library demo-icons@9.9: inlined_by lists scripts/sync_footer.py, but it inlines none of its icons"),
    ("inlined: the footer template naming an icon that isn't vendored",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_footer.py"), lib=ICON_LIB),
      "footer_template": FOOTER_TEMPLATE.replace("{{icon:beta o-footer-icon}}", "{{icon:beta o-footer-icon}}{{icon:gamma o-footer-icon}}")},
     'assets/footer/site-footer.html: scripts/sync_footer.py inlines the icon "gamma", but demo-icons@9.9 has no'),
    ("inlined: an icon only the footer inlines, without the footer in inlined_by",
     {"icon_page": ICON_PAGE.replace("beta", "alpha"), "footer_template": FOOTER_TEMPLATE},
     'library demo-icons@9.9: the icon "beta" (assets/vendor/demo-icons/9.9/icons/beta.svg) isn\'t inlined by any of '
     "scripts/sync_nav.py, scripts/sync_icons.py"),
    ("inlined: an icon only the footer inlines, with the footer in inlined_by",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_footer.py"), lib=ICON_LIB),
      "icon_page": ICON_PAGE.replace("beta", "alpha"), "footer_template": FOOTER_TEMPLATE}, None),
    # The frame generator (sync_frame.py) names its icons in assets/frame/frame.json: the guide icon and the idle upload icon.
    ("inlined: the frame generator naming an icon only it inlines, with the frame in inlined_by",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_frame.py"), lib=ICON_LIB),
      "icon_page": ICON_PAGE.replace("beta", "alpha"), "frame_settings": FRAME_SETTINGS}, None),
    ("inlined: an icon only the frame names, without the frame in inlined_by",
     {"icon_page": ICON_PAGE.replace("beta", "alpha"), "frame_settings": FRAME_SETTINGS},
     'library demo-icons@9.9: the icon "beta" (assets/vendor/demo-icons/9.9/icons/beta.svg) isn\'t inlined by any of '
     "scripts/sync_nav.py, scripts/sync_icons.py"),
    ("inlined: frame.json naming an icon that isn't vendored",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_frame.py"), lib=ICON_LIB),
      "frame_settings": FRAME_SETTINGS.replace('"beta"', '"gamma"')},
     'assets/frame/frame.json: scripts/sync_frame.py inlines the icon "gamma", but demo-icons@9.9 has no'),
    ("inlined: the frame generator listed but naming none of its icons",
     {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_frame.py"), lib=ICON_LIB),
      "frame_settings": '{"guide_icon": "delta", "idle_upload_icon": "delta"}'},
     "library demo-icons@9.9: inlined_by lists scripts/sync_frame.py, but it inlines none of its icons"),
    ("inlined: used_by naming a page", {"manifest": broken(lambda lib: lib.update(used_by=["icons-demo"]), lib=ICON_LIB)},
     'library demo-icons@9.9: is inlined by scripts/sync_nav.py, scripts/sync_icons.py, never loaded, so it needs "used_by": []'),
    ("inlined: no used_by at all", {"manifest": broken(lambda lib: lib.pop("used_by"), lib=ICON_LIB)},
     'library demo-icons@9.9: is inlined by scripts/sync_nav.py, scripts/sync_icons.py, never loaded, so it needs "used_by": [] (it has null)'),
    ("inlined: an empty inlined_by", {"manifest": broken(lambda lib: lib.update(inlined_by=[]), lib=ICON_LIB)},
     "library demo-icons@9.9: inlined_by must be a non-empty list of generator names"),
    ("inlined: inlined_by as a string", {"manifest": broken(lambda lib: lib.update(inlined_by="scripts/sync_nav.py"), lib=ICON_LIB)},
     "library demo-icons@9.9: inlined_by must be a non-empty list of generator names"),
    ("inlined: a generator listed twice", {"manifest": broken(lambda lib: lib["inlined_by"].append("scripts/sync_nav.py"), lib=ICON_LIB)},
     'library demo-icons@9.9: inlined_by lists "scripts/sync_nav.py" 2 times'),
    ("inlined: a page loading one of its files",
     {"more_pages": {"loads-icon/index.html": '<!doctype html><html><head><title>l</title></head><body><main>l</main>\n'
                     '<script>fetch("/assets/vendor/demo-icons/9.9/icons/alpha.svg");</script></body></html>\n'}},
     "loads-icon/index.html: loads /assets/vendor/demo-icons/9.9/icons/alpha.svg, a file of demo-icons@9.9, "
     "which is inlined by scripts/sync_nav.py, scripts/sync_icons.py and never loaded"),
    ("inlined: a page naming an icon that isn't vendored", {"icon_page": ICON_PAGE.replace("</main>", '<svg data-lucide="gamma"></svg></main>')},
     'icons-demo/index.html: scripts/sync_icons.py inlines the icon "gamma", but demo-icons@9.9 has no assets/vendor/demo-icons/9.9/icons/gamma.svg'),
    ("inlined: the nav template naming an icon that isn't vendored", {"nav_template": NAV_TEMPLATE.replace("{{icon:alpha nav-icon}}", "{{icon:alpha nav-icon}}{{icon:gamma}}")},
     'assets/nav/site-nav.html: scripts/sync_nav.py inlines the icon "gamma", but demo-icons@9.9 has no'),
    ("inlined: a file that isn't an icon", {"manifest": broken(lambda lib: lib["files"][1].update(path=ICONS + "beta.svg"), lib=ICON_LIB)},
     "library demo-icons@9.9: assets/vendor/demo-icons/9.9/beta.svg isn't an icons/<name>.svg file"),
    ("inlined: one generator alone inlining every icon", {"manifest": broken(lambda lib: lib.update(inlined_by=["scripts/sync_icons.py"]), lib=ICON_LIB),
                                                         "icon_page": ICON_PAGE.replace("</main>", '<svg data-lucide="alpha"></svg></main>')}, None),
    ("another address on a share host", {"wa_page": WA_PAGE.replace("t.me/share/url?url=", "t.me/joinchat?url=")},
     "inline script refers to https://t.me/joinchat?url= on another host"),
    # On-demand (lazy) scripts: only a vendored library file, through a string or a const declared once.
    ("a lazy script written as a string", {"lazy_page": LAZY_PAGE.replace("script.src = PDFJS_SRC;", 'script.src = "/assets/vendor/pdfjs/9.9/pdf.min.js";'),
                                            "lazy_es": LAZY_PAGE.replace("script.src = PDFJS_SRC;", 'script.src = "/assets/vendor/pdfjs/9.9/pdf.min.js";')}, None),
    ("a lazy script from a CDN", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdfjs/9.9/pdf.min.js"', '"https://cdn.jsdelivr.net/npm/pdfjs-dist@9.9/pdf.min.js"')},
     "merge-pdf/index.html: a script loads https://cdn.jsdelivr.net/npm/pdfjs-dist@9.9/pdf.min.js on demand; only library scripts"),
    ("a lazy script from another host", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdfjs/9.9/pdf.min.js"', '"https://example.org/pdf.min.js"')},
     "merge-pdf/index.html: a script loads https://example.org/pdf.min.js on demand"),
    ("a lazy script from the site but outside assets/vendor", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdfjs/9.9/pdf.min.js"', '"/assets/js/pdf.min.js"')},
     "merge-pdf/index.html: a script loads /assets/js/pdf.min.js on demand"),
    ("a lazy script that isn't in the manifest", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdfjs/9.9/pdf.min.js"', '"/assets/vendor/pdfjs/9.8/pdf.min.js"')},
     "merge-pdf/index.html: a script loads /assets/vendor/pdfjs/9.8/pdf.min.js on demand"),
    ("a lazy load of a license file", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdfjs/9.9/pdf.min.js"', '"/assets/vendor/pdfjs/9.9/LICENSE"')},
     "merge-pdf/index.html: a script loads /assets/vendor/pdfjs/9.9/LICENSE on demand"),
    ("a lazy script built from a template literal", {"lazy_page": LAZY_PAGE.replace("script.src = PDFJS_SRC;", "script.src = `/assets/vendor/pdfjs/${v}/pdf.min.js`;")},
     "script.src is set to `/assets/vendor/pdfjs/${v}/pdf.min.js`; a <script> a page creates must load a vendored file"),
    ("a lazy script built by concatenation", {"lazy_page": LAZY_PAGE.replace("script.src = PDFJS_SRC;", 'script.src = DIR + "pdf.min.js";')},
     'script.src is set to DIR + "pdf.min.js"'),
    ("a lazy script through a let", {"lazy_page": LAZY_PAGE.replace("const PDFJS_SRC =", "let PDFJS_SRC =")},
     "script.src is set to PDFJS_SRC, which must be a const declared once as a vendored file path"),
    ("a lazy script whose const is reassigned", {"lazy_page": LAZY_PAGE.replace("function load() {", 'function load() {\n  PDFJS_SRC = "https://example.org/x.js";')},
     "script.src is set to PDFJS_SRC, which must be a const declared once"),
    ("a lazy script's src set with setAttribute", {"lazy_page": LAZY_PAGE.replace("script.src = PDFJS_SRC;", "script.setAttribute('src', PDFJS_SRC);")},
     "sets the src of the <script> it creates (script) with setAttribute"),
    ("a created script with code written into it", {"lazy_page": LAZY_PAGE.replace("script.src = PDFJS_SRC;", "script.src = PDFJS_SRC;\n  script.textContent = code;")},
     "writes code into it"),
    ("a created script that isn't assigned to a variable", {"lazy_page": LAZY_PAGE.replace("document.body.appendChild(script);", "document.body.appendChild(document.createElement('script'));")},
     "creates a <script> element that isn't assigned to a variable"),
    ("a lazy PDF.js without its workerSrc", {"lazy_page": LAZY_PAGE.replace('pdfjsLib.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdfjs/9.9/pdf.worker.min.js";', "")},
     "merge-pdf/index.html: loads /assets/vendor/pdfjs/9.9/pdf.min.js but doesn't set pdfjsLib.GlobalWorkerOptions.workerSrc"),
    ("a lazy PDF.js with a worker that isn't vendored", {"lazy_page": LAZY_PAGE.replace("9.9/pdf.worker.min.js", "9.8/pdf.worker.min.js")},
     "workerSrc is /assets/vendor/pdfjs/9.8/pdf.worker.min.js, which isn't a library file"),
    ("EN loading PDF.js on demand and ES not at all", {"lazy_es": LAZY_PAGE.replace("script.src = PDFJS_SRC;", "").replace("script = document.createElement('script');", "")},
     "es/merge-pdf/index.html: loads ['/assets/vendor/pdf-lib/9.9/pdf-lib.min.js'], but merge-pdf/index.html loads"),
    # pdf-lib on demand (Merge PDF, with PDF.js): the same rules, its bytes checked, loaded once, on EN and ES alike.
    ("pdf-lib on demand from a CDN", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/9.9/pdf-lib.min.js"')},
     "merge-pdf/index.html: inline script refers to the CDN address https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/9.9/pdf-lib.min.js"),
    ("pdf-lib on demand at a version that isn't vendored", {"lazy_page": LAZY_PAGE.replace("pdf-lib/9.9/pdf-lib.min.js", "pdf-lib/9.8/pdf-lib.min.js")},
     "merge-pdf/index.html: a script loads /assets/vendor/pdf-lib/9.8/pdf-lib.min.js on demand"),
    ("pdf-lib on demand from the site but outside assets/vendor", {"lazy_page": LAZY_PAGE.replace('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"/merge-pdf/pdf-lib.min.js"')},
     "merge-pdf/index.html: a script loads /merge-pdf/pdf-lib.min.js on demand"),
    ("pdf-lib on demand whose file isn't the reviewed copy", {"pdflib_js": b"window.PDFLib = {}; fetch('/x');"},
     "assets/vendor/pdf-lib/9.9/pdf-lib.min.js isn't the reviewed copy"),
    ("pdf-lib on demand through a template literal", {"lazy_page": LAZY_PAGE.replace("lib.src = PDFLIB_SRC;", "lib.src = `${DIR}/pdf-lib.min.js`;")},
     "merge-pdf/index.html: lib.src is set to `${DIR}/pdf-lib.min.js`"),
    ("pdf-lib with a <script> tag and on demand", {"lazy_page": LAZY_PAGE.replace("<main>m</main>", '<main>m</main>\n<script src="/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"></script>'),
                                                   "lazy_es": LAZY_PAGE.replace("<main>m</main>", '<main>m</main>\n<script src="/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"></script>')},
     "merge-pdf/index.html: loads /assets/vendor/pdf-lib/9.9/pdf-lib.min.js more than once"),
    ("pdf-lib loaded on demand twice", {"lazy_page": LAZY_PAGE.replace("lib.src = PDFLIB_SRC;", "lib.src = PDFLIB_SRC;\n  lib.src = PDFLIB_SRC;"),
                                        "lazy_es": LAZY_PAGE.replace("lib.src = PDFLIB_SRC;", "lib.src = PDFLIB_SRC;\n  lib.src = PDFLIB_SRC;")},
     "merge-pdf/index.html: loads /assets/vendor/pdf-lib/9.9/pdf-lib.min.js more than once"),
    ("EN loading pdf-lib on demand and ES not at all", {"lazy_es": LAZY_PAGE.replace("lib.src = PDFLIB_SRC;", "").replace("const lib = document.createElement('script');", "")},
     "es/merge-pdf/index.html: loads ['/assets/vendor/pdfjs/9.9/pdf.min.js'], but merge-pdf/index.html loads"),
    ("the site's own JS loading a script that isn't vendored", {"site_js": "const s = document.createElement('script');\ns.src = '/assets/js/extra.js';\n"},
     "assets/js/site.js: a script loads /assets/js/extra.js on demand"),
    # The Orisod loader block: it may load only what the page declares in ORISOD_LIBS, plain JSON whose every path
    # is a vendored library script in the manifest; the block must equal its source; loads count for the
    # workerSrc, twice and EN/ES rules like any other.
    ("loader: a CDN src", block_both('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/9.9/pdf-lib.min.js"'),
     "pdf-block/index.html: ORISOD_LIBS.pdflib.src is https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/9.9/pdf-lib.min.js; the Orisod loader may only load"),
    ("loader: a src on the site but outside assets/vendor", block_both('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"/assets/js/pdf-lib.min.js"'),
     "pdf-block/index.html: ORISOD_LIBS.pdflib.src is /assets/js/pdf-lib.min.js; the Orisod loader may only load"),
    ("loader: a src at a version not in the manifest", block_both("pdf-lib/9.9/pdf-lib.min.js", "pdf-lib/9.8/pdf-lib.min.js"),
     "pdf-block/index.html: ORISOD_LIBS.pdflib.src is /assets/vendor/pdf-lib/9.8/pdf-lib.min.js"),
    ("loader: a src that's a license file", block_both('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"/assets/vendor/pdf-lib/9.9/LICENSE"'),
     "pdf-block/index.html: ORISOD_LIBS.pdflib.src is /assets/vendor/pdf-lib/9.9/LICENSE"),
    ("loader: a src whose bytes aren't the manifest's", {"pdflib_js": b"window.PDFLib = {evil: true};"},
     "assets/vendor/pdf-lib/9.9/pdf-lib.min.js isn't the reviewed copy (sha256"),
    ("loader: a PDF.js worker that isn't vendored", block_both("pdfjs/9.9/pdf.worker.min.js", "pdfjs/9.8/pdf.worker.min.js"),
     "pdf-block/index.html: ORISOD_LIBS.pdfjs.pdfjsWorker is /assets/vendor/pdfjs/9.8/pdf.worker.min.js"),
    ("loader: PDF.js without its pdfjsWorker", block_both('"pdfjsWorker": "/assets/vendor/pdfjs/9.9/pdf.worker.min.js", ', ""),
     "pdf-block/index.html: loads /assets/vendor/pdfjs/9.9/pdf.min.js but doesn't set pdfjsLib.GlobalWorkerOptions.workerSrc"),
    ("loader: a pdfjsWorker on a library that isn't PDF.js", block_both('"global": "PDFLib", ', '"global": "PDFLib", "pdfjsWorker": "/assets/vendor/pdfjs/9.9/pdf.worker.min.js", '),
     "pdf-block/index.html: ORISOD_LIBS.pdflib has a pdfjsWorker but its src isn't the vendored PDF.js"),
    ("loader: a path built from user input", block_both('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', '"/assets/vendor/pdf-lib/" + input.value'),
     "pdf-block/index.html: ORISOD_LIBS must be one plain JSON object"),
    ("loader: a path in a template literal", block_both('"/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"', "`/assets/vendor/pdf-lib/${v}/pdf-lib.min.js`"),
     "pdf-block/index.html: ORISOD_LIBS must be one plain JSON object"),
    ("loader: ORISOD_LIBS changed later from user input", block_both("async function go() {", "ORISOD_LIBS.pdflib.src = location.hash.slice(1);\nasync function go() {"),
     "pdf-block/index.html: ORISOD_LIBS is used outside its declaration"),
    ("loader: orisodLoad() given user input", block_both('orisodLoad("pdflib")', "orisodLoad(input.value)"),
     "pdf-block/index.html: orisodLoad(input.value) must name a library declared in ORISOD_LIBS"),
    ("loader: orisodLoad() naming an undeclared library", block_both('orisodLoad("pdflib")', 'orisodLoad("jspdf")'),
     "pdf-block/index.html: orisodLoad(\"jspdf\") must name a library declared in ORISOD_LIBS"),
    ("loader: ORISOD_LIBS declared with let", block_both("const ORISOD_LIBS = {", "let ORISOD_LIBS = {"),
     "pdf-block/index.html: the Orisod loader needs exactly one const ORISOD_LIBS"),
    ("loader: ORISOD_LIBS declared twice", block_both("async function go() {", LIBS + "async function go() {"),
     "pdf-block/index.html: the Orisod loader needs exactly one const ORISOD_LIBS = {...}; declaration (found 2)"),
    ("loader: a library declared twice under one name", block_both('  "pdflib": {', '  "pdfjs": {"src": "/assets/vendor/pdf-lib/9.9/pdf-lib.min.js", "global": "PDFLib", "timeoutMs": 1, "blocks": true},\n  "pdflib": {'),
     "duplicate key 'pdfjs'"),
    ("loader: an unknown field", block_both('"timeoutMs": 60000, "blocks": true}', '"timeoutMs": 60000, "blocks": true, "url": "https://example.org/x.js"}'),
     "pdf-block/index.html: ORISOD_LIBS.pdflib must have src, global, timeoutMs and blocks"),
    ("loader: blocks that isn't true or false", block_both('"blocks": true}', '"blocks": "yes"}'),
     "pdf-block/index.html: ORISOD_LIBS.pdflib must have src, global, timeoutMs and blocks"),
    ("loader: a block edited in the page", block_both("script.src = lib.src;", "script.src = lib.src || '/assets/js/x.js';"),
     "pdf-block/index.html: its Orisod loader block differs from assets/js/orisod-loader.js"),
    ("loader: orisodLoad() used without the block", block_both(LOADER_START + "\n" + LOADER_JS + "// Orisod loader: end\n", ""),
     "pdf-block/index.html: uses orisodLoad() or ORISOD_LIBS without exactly one Orisod loader block"),
    ("loader: the source loading something it wasn't given", {"loader_js": LOADER_JS.replace("script.src = lib.src;", "script.src = '/assets/js/x.js';"),
                                                               **block_both("script.src = lib.src;", "script.src = '/assets/js/x.js';")},
     "assets/js/orisod-loader.js: the loader must create one <script>"),
    ("loader: a tag plus the block for the same script", block_both("<main>b</main>", '<main>b</main>\n<script src="/assets/vendor/pdf-lib/9.9/pdf-lib.min.js"></script>'),
     "pdf-block/index.html: loads /assets/vendor/pdf-lib/9.9/pdf-lib.min.js more than once"),
    ("loader: one script declared under two names", block_both('"timeoutMs": 60000, "blocks": true}\n', '"timeoutMs": 60000, "blocks": true},\n  "pdflib2": {"src": "/assets/vendor/pdf-lib/9.9/pdf-lib.min.js", "global": "PDFLib", "timeoutMs": 60000, "blocks": true}\n'),
     "pdf-block/index.html: loads /assets/vendor/pdf-lib/9.9/pdf-lib.min.js more than once"),
    ("loader: EN declaring pdf-lib and ES not", {"block_es": BLOCK_PAGE.replace(',\n  "pdflib": {"src": "/assets/vendor/pdf-lib/9.9/pdf-lib.min.js", "global": "PDFLib", "timeoutMs": 60000, "blocks": true}', "")
                                                 .replace('  const lib = await orisodLoad("pdflib");\n', "")},
     "es/pdf-block/index.html: loads ['/assets/vendor/pdfjs/9.9/pdf.min.js'], but pdf-block/index.html loads"),
    # Sending data out: forms and scripts (FORM_ENDPOINTS, added with the Contact pages).
    ("form: a page posting a form to another host", {"page": PAGE.replace("<main>t</main>", '<main><form action="https://example.org/collect" method="post"></form></main>')},
     'index.html: <form action="https://example.org/collect"> sends to another host'),
    ("form: another page posting to the Contact form's endpoint", {"page": PAGE.replace("<main>t</main>", f'<main><form action="{FORMSPREE}" method="post"></form></main>')},
     f'index.html: <form action="{FORMSPREE}"> sends to another host'),
    ("form: a protocol-relative action on another host", {"page": PAGE.replace("<main>t</main>", '<main><form action="//example.org/x"></form></main>')},
     'index.html: <form action="//example.org/x"> sends to another host'),
    ("form: a button's formaction on another host", {"page": PAGE.replace("<main>t</main>", '<main><form action="/tools/"><button formaction="https://example.org/x">Go</button></form></main>')},
     'index.html: formaction="https://example.org/x" sends to another host'),
    ("form: the Contact page posting to another Formspree form", contact_both(FORMSPREE, "https://formspree.io/f/other123"),
     'contact/index.html: <form action="https://formspree.io/f/other123"> sends to another host'),
    ("form: the Contact form sent with GET", contact_both('method="post"', 'method="get"'),
     f'contact/index.html: the form posting to {FORMSPREE} must have method="post"'),
    ("form: a Contact page without its form", contact_both(f'<form id="contactForm" action="{FORMSPREE}" method="post">', '<form id="contactForm" action="/contact/">'),
     f'contact/index.html: must have exactly one <form action="{FORMSPREE}" method="post"> (found 0)'),
    ("form: the Contact page with two forms to the endpoint", contact_both("</main>", f'<form action="{FORMSPREE}" method="post"></form></main>'),
     "(found 2)"),
    ("send: a page posting with fetch()", {"page": PAGE.replace("fetch(FONT_FILES[0]);", 'fetch("/collect", { method: "POST", body: "x" });')},
     'index.html: a script sends data out (method: "POST")'),
    ("send: a page using sendBeacon", {"page": PAGE.replace("fetch(FONT_FILES[0]);", 'fetch(FONT_FILES[0]);\nnavigator.sendBeacon("/collect", "x");')},
     "index.html: a script sends data out (navigator.sendBeacon)"),
    ("send: the site's own JS using XMLHttpRequest", {"site_js": "const x = new XMLHttpRequest();\n"},
     "assets/js/site.js: a script sends data out (XMLHttpRequest)"),
    ("send: a page opening a WebSocket", {"page": PAGE.replace("fetch(FONT_FILES[0]);", 'fetch(FONT_FILES[0]);\nconst ws = new WebSocket("/live");')},
     "index.html: a script sends data out (new WebSocket)"),
    ("send: another page posting a form from a script", {"page": PAGE.replace("fetch(FONT_FILES[0]);", "fetch(FONT_FILES[0]);\nfetch(form.action, { body: new FormData(form) });")},
     "index.html: fetch(form.action, ...) posts a form from a script; only the Contact pages may"),
    ("send: the Contact page posting to an address in its script", contact_both("fetch(form.action,", "fetch('/collect',"),
     "contact/index.html: the Contact page's one fetch() must post its form to the form's own action"),
    ("send: the Contact page with a second fetch()", contact_both("});\n</script>", "});\nfetch('/other', { method: 'GET' });\n</script>"),
     "contact/index.html: the Contact page's one fetch() must post its form to the form's own action"),
    ("send: the Contact page using sendBeacon", contact_both("});\n</script>", "});\nnavigator.sendBeacon(form.action, new FormData(form));\n</script>"),
     "contact/index.html: a script sends data out (navigator.sendBeacon); the Contact page may only post its form with fetch()"),
    ("send: the Contact page writing the endpoint in its script", contact_both("fetch(form.action,", f"fetch('{FORMSPREE}',"),
     f"contact/index.html: inline script loads {FORMSPREE} from another host"),
]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    failed = 0
    for label, kw, want in CASES:
        code, out = run(**kw)
        ok = code == 0 if want is None else (code == 1 and want in out)
        failed += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}: check_vendor {'passed' if code == 0 else 'failed'}"
              + ("" if ok else f" (expected {'a pass' if want is None else repr(want)})\n{out}"))
    print(f"{len(CASES) - failed} of {len(CASES)} check_vendor rule tests passed." if not failed else f"{failed} test(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
