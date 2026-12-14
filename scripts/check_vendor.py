#!/usr/bin/env python3
"""Fail if a page depends on an outside script host, or a self-hosted library isn't the reviewed copy.

The tools' libraries are moving from the CDNs (cdnjs, jsDelivr, cdn.sheetjs.com)
to self-hosted copies in assets/vendor/<name>/<version>/, so no page needs a
third-party server to work. Each vendored file is byte-identical to its source,
and assets/vendor/manifest.json records its source URL, sha256, size and license.
See "Self-hosted libraries" in CLAUDE.md for how to add or update one.

Rules, for every page (every .html outside the folders below, including 404.html):
- no <script src> on another host (https://..., or //host/...), unless the exact
  URL is in REMAINING_CDN
- no <link> stylesheet, preload, preconnect, icon or other resource on another
  host (only rel="canonical" and rel="alternate" may point elsewhere), and no
  @import or url(http...) in an inline <style>
- no address on another host in any inline <script> (JSON-LD aside) or in the
  site's own JS files (assets/**/*.js outside assets/vendor): not a CDN (CDN_HOSTS),
  not an absolute URL given to workerSrc, workerPath, corePath, langPath,
  importScripts(), fetch(), import() or new Worker(), and no other outside URL
  either, except the few in NOT_LOADED that nothing loads (an XML namespace, a
  link the visitor can click, a comment in GoatCounter's count.js)
- no page sends data to another host: every <form action> and formaction stays on
  this site, and no inline script or site JS sends data out (a fetch() with a method
  other than GET, sendBeacon, XMLHttpRequest, WebSocket, EventSource), except
  GoatCounter's pinned count.js and the two Contact pages (FORM_ENDPOINTS): each
  has exactly one <form action="https://formspree.io/f/..." method="post"> to its
  endpoint, and its one fetch() posts that form to the form's own action
  (fetch(form.action, ...)), so the address is written once, in the HTML
- a page that starts Tesseract must load the vendored tesseract.min.js and give
  Tesseract.createWorker() workerPath, corePath and langPath, each once, as a full
  same-origin URL (`${location.origin}/assets/vendor/tesseract/<version>/...`,
  because its worker starts from a blob: address): workerPath the worker.min.js
  next to that tesseract.min.js, corePath a folder there holding the three LSTM
  core builds, and langPath a folder there holding <lang>.traineddata.gz for the
  page's language, all files in the manifest. Without them, Tesseract downloads
  its worker, engine and language data from jsDelivr by itself
- a page that loads the vendored PDF.js (/assets/vendor/pdfjs/<version>/pdf.min.js)
  must set pdfjsLib.GlobalWorkerOptions.workerSrc to the worker in the same folder,
  or PDF.js guesses the worker's address from its own; and any workerSrc that
  isn't an outside URL (those are covered above) must be a file in the manifest
- every /assets/vendor/ script a page loads is a file listed in the manifest, and
  no vendor script is in <head> (libraries load after the content, before the
  tool's own script)
- a script loaded on demand (lazily, like Merge PDF's PDF.js and pdf-lib, which load
  when the first PDF is added) comes only from a <script> element an inline script or the
  site's own JS creates as `x = document.createElement("script")` and points at a
  vendored script with `x.src = "/assets/vendor/..."` or `x.src = NAME`, NAME being a
  const declared once as that string; the file must be a library .js file in the
  manifest (so its sha256 is checked like a tag's). Anything else fails: a CDN or any
  other path, a template literal or a built-up string, setAttribute("src"), code
  written into the element, or a created script element the check can't follow.
  The one other way is the Orisod loader block (Merge PDF since 2026-11-15, copied
  from assets/js/orisod-loader.js by sync_loader.py): the block must equal that source,
  which may create one <script> and set only script.src = lib.src, and the page declares
  what it may load once, as const ORISOD_LIBS = {...}; in plain JSON (no variables,
  template literals or concatenation) that nothing but the block reads. Every src and
  pdfjsWorker there must be a library .js file in the manifest, a pdfjsWorker only on
  the vendored PDF.js, and every orisodLoad() call must name a declared library as a
  string. The declared files count as the page's on-demand loads and PDF.js workers.
  Lazily loaded scripts count as the page's loads for the rules below (PDF.js's
  workerSrc, the same libraries on the EN and ES pages), and a page loads each
  vendored script once: never with a tag and on demand, or twice either way
- every /assets/vendor/ file path written in an inline script or the site's own JS
  (what fetch(), workerSrc and the like are given, directly or through a constant)
  is a library file in the manifest, not a license or notice and not a missing
  file: a font PowerPoint to PDF fetches only when needed is checked like a script;
  a folder path (ending in "/" or with no file extension) must be the folder of a
  manifest file
- a script that names the circle-flags folder (images a page picks at runtime by
  country code) declares const FLAG_DIR = "/assets/vendor/circle-flags/<version>/"
  and const FLAG_CODES = "<code> <code> ...", and every <FLAG_DIR><code>.svg is a
  library file in the manifest, so no flag the page can ask for is missing
- every /assets/vendor/ path in a stylesheet (an inline <style>, or the shared
  assets/css/*.css that sync_styles.py copies into pages), such as an @font-face
  src, is a library file in the manifest; those files may not @import or load
  url(http...) from another host either
- an English page and its /es/ twin load the same vendor and CDN scripts, in the
  same order
- every library's used_by in the manifest lists exactly the pages that load one
  of its files, in both directions: a page that loads it (a <script src>, a path
  in an inline script such as a fetch(), workerSrc or Tesseract path, or a
  <link> or inline <style> reference) must be listed, and every listed page must
  load it. A page is named by its folder without the es/ prefix (merge-pdf for
  merge-pdf/index.html and es/merge-pdf/index.html; a file at the root by its
  name without .html), so EN and ES share one entry. <a href> links (About's
  open-source links) aren't loads. A library no page loads and nothing inlines
  (used_by empty) fails too
- a library whose files are written into pages instead of loaded (Lucide's icons)
  names its generators in "inlined_by" (only names in INLINE_GENERATORS, which
  says where each one reads the icon names) and has "used_by": []. Every file of
  it must be an icon one of those generators inlines, every listed generator must
  inline at least one, every icon name a generator uses must be a file of it, and
  no page may load one of its files
And for assets/vendor:
- the manifest is valid and complete: name, version, SPDX license, files and a
  license file for every library, each path inside assets/vendor/<name>/<version>/,
  each source an https URL (only a notice file may instead be marked
  "written_by": "Orisod", for a notice Orisod wrote; never a script)
- every file's sha256 and size match the manifest, every file on disk is in the
  manifest (and nothing in the manifest is missing), and every library has its
  LICENSE file (plus any notice_files, e.g. the licenses of code it bundles)
- a file taken from a release tarball (Liberation Sans' fonts, license and
  notices) names that tarball as its source and its path inside it as "member"
  (same file name, no ".." or leading "/"), and the library has a release_archive
  with that https URL, the tarball's sha256 and size, and where the checksum came
  from; a release_archive no file uses fails too
- source_archives (the release source of LGPL code a library bundles, like
  heic2any's libheif and libde265) sit in a source/ folder next to the library,
  are .tar.gz/.tar.xz/.zip files with their https source URL, sha256, size, SPDX
  license and what they're the source "of", and are never loaded as a script
- .gitattributes keeps assets/vendor byte-for-byte (assets/vendor/** -text)
- a page's <a href> into assets/vendor (like About's open-source links) points to
  the manifest, a source archive, or a license/notice file whose name ends in
  .txt: GitHub Pages sends a file with no extension as application/octet-stream,
  so the link would download it instead of showing the text

Links (<a href>), the GoatCounter endpoint (data-goatcounter) and the Stripe
donation links on /support aren't resources the page loads, so they're allowed.
Files inside assets/vendor are exempt from these address rules: Tesseract, for
one, carries its own default jsDelivr addresses, which the OCR pages override.

REMAINING_CDN listed every CDN URL still in use while the libraries moved, with
exactly how many times it appeared; it shrank with each library and has been
empty since Tesseract moved (2026-10-28), so any CDN address now fails.

Usage: python scripts/check_vendor.py [--root DIR]   (CI: check-vendor)
       python scripts/check_vendor.py --allowlist    (print REMAINING_CDN as JSON, for test_vendor_smoke.js)
"""
import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from fnmatch import fnmatch
from pathlib import Path

EXCLUDE_TOP_LEVEL = {".git", ".github", ".claude", "assets", "docs", "scripts", "node_modules", "prototypes", "audit", "claude"}
VENDOR = "assets/vendor"
MANIFEST = f"{VENDOR}/manifest.json"
GITATTRIBUTES_RULE = "assets/vendor/** -text"

# Every CDN URL still in use, and how many times it appears (script tags plus
# strings in inline scripts). Empty since every library moved to assets/vendor:
# don't add an entry, self-host the library instead.
REMAINING_CDN = {}

# Outside addresses an inline script or the site's own JS may mention, because
# nothing loads them: (file pattern, URL prefix). Anything else on another host fails.
# The "Share this tool" button: the share addresses its links open (never fetched by the page) are allowed only on a
# page that carries the generated button (scripts/sync_share.py's region, SHARE_MARKER) and in its script's source.
SHARE_MARKER = "<!-- share-tool: start. Generated by scripts/sync_share.py"
SHARE_SOURCE = "assets/share/share-tool.js"
SHARE_ADDRESSES = (
    "https://wa.me/?text=",
    "https://t.me/share/url",
    "https://www.facebook.com/sharer/sharer.php",
    "https://x.com/intent/tweet",
    "https://www.linkedin.com/sharing/share-offsite/",
    "https://www.reddit.com/submit",
)
NOT_LOADED = (
    ("*", "http://www.w3.org/"),  # XML namespace names (SVG's), which browsers never fetch
    ("image-metadata-viewer/index.html", "https://www.google.com/maps?q="),  # the "Open in Google Maps" link
    ("es/image-metadata-viewer/index.html", "https://www.google.com/maps?q="),
    ("whatsapp-link-generator/index.html", "https://wa.me/"),  # the chat link the visitor opens (never fetched by the page)
    ("es/whatsapp-link-generator/index.html", "https://wa.me/"),
    ("assets/goatcounter/count.js", "https://www.goatcounter.com"),  # comments in the pinned count.js
    ("assets/goatcounter/count.js", "https://opensource.org/licenses/ISC"),
    ("assets/goatcounter/count.js", "https://github.com/arp242/goatcounter"),
)
SITE_HOSTS = {"orisod.com", "www.orisod.com"}

# The one outside address a page may send data to: the Contact form's Formspree endpoint (the owner's form; its ID is
# public by design), only on the two Contact pages, as their <form action> and as the target of the one fetch() that
# posts that form (fetch(<form>.action, ...)). See .claude/docs/contact.md.
FORM_ENDPOINT = "https://formspree.io/f/xjyrgvgr"
FORM_ENDPOINTS = {"contact/index.html": FORM_ENDPOINT, "es/contact/index.html": FORM_ENDPOINT}
FORM_TAG = re.compile(r"<form\b[^>]*>", re.I)
ACTION_ATTR = re.compile(r"""\saction\s*=\s*["']([^"']*)["']""", re.I)
METHOD_ATTR = re.compile(r"""\smethod\s*=\s*["']([^"']*)["']""", re.I)
FORMACTION_ATTR = re.compile(r"""\sformaction\s*=\s*["']([^"']*)["']""", re.I)
# Ways a script sends data out: a fetch() with a method other than GET, sendBeacon, XMLHttpRequest, a WebSocket or an
# EventSource. Only GoatCounter's pinned count.js (sendBeacon to the endpoint the snippet names) and the Contact pages'
# form post may use one.
SENDS = re.compile(r"""\bnavigator\.sendBeacon\b|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|"""
                   r"""\bmethod\s*:\s*["'`](?!GET["'`])[A-Za-z]+["'`]""", re.I)
SENDS_EXEMPT = {"assets/goatcounter/count.js"}
FETCH_CALL = re.compile(r"\bfetch\s*\(\s*([^,)]*)")
FORM_FETCH_TARGET = re.compile(r"^[A-Za-z_$][\w$]*\.action$")

CDN_HOSTS = re.compile(
    r"(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|fastly\.jsdelivr\.net|cdn\.sheetjs\.com|unpkg\.com|esm\.sh|"
    r"cdn\.skypack\.dev|ajax\.googleapis\.com|code\.jquery\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|"
    r"stackpath\.bootstrapcdn\.com|maxcdn\.bootstrapcdn\.com|cdn\.rawgit\.com|rawcdn\.githack\.com|"
    r"raw\.githubusercontent\.com|tessdata\.projectnaptha\.com)", re.I)
URL = re.compile(r"(?:https?:)?//[A-Za-z0-9.-]+\.[A-Za-z]{2,}[^\s\"'`<>)\\]*")
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)
SRC = re.compile(r"""\bsrc\s*=\s*["']([^"']+)["']""", re.I)
LINK = re.compile(r"<link\b[^>]*>", re.I)
STYLE = re.compile(r"<style\b[^>]*>(.*?)</style>", re.S | re.I)
STYLE_EXTERNAL = re.compile(r"@import|url\(\s*[\"']?(?:https?:)?//", re.I)
LOADER = re.compile(
    r"""(?:\b(?:workerSrc|workerPath|corePath|langPath)\s*[:=]\s*|\b(?:importScripts|fetch|import)\s*\(\s*|"""
    r"""\bnew\s+Worker\s*\(\s*)["'`]((?:https?:)?//[^"'`]+)""")
WORKER_SRC = re.compile(r"""\bworkerSrc\s*[:=]\s*["'`]([^"'`]*)["'`]""")
PDFJS_SCRIPT = re.compile(r"^/assets/vendor/pdfjs/([^/]+)/pdf\.min\.js$")
TESSERACT_SCRIPT = re.compile(r"^(/assets/vendor/tesseract/[^/]+)/tesseract\.min\.js$")
TESSERACT_KEYS = ("workerPath", "corePath", "langPath")
TESSERACT_KEY = re.compile(r"\b(workerPath|corePath|langPath)\s*:")
TESSERACT_PATH = re.compile(r"\b(workerPath|corePath|langPath)\s*:\s*`\$\{location\.origin\}(/assets/vendor/[^`$]*)`")
TESSERACT_LANG = re.compile(r"""Tesseract\.createWorker\(\s*(?:["'](\w+(?:\+\w+)*)["']|(\w+))""")
TESSERACT_CORE_BUILDS = ("relaxedsimd-lstm", "simd-lstm", "lstm")  # the LSTM-only builds its worker picks from
SHA256 = re.compile(r"^[0-9a-f]{64}$")
WRITTEN_BY_NOT_ALLOWED = re.compile(r"\.(?:m?js|cjs|wasm|html?|css|json)$", re.I)
ARCHIVE = re.compile(r"\.(?:tar\.gz|tar\.xz|zip)$")
# A /assets/vendor/ path in a script string ("..." '...' `...`, optionally after ${location.origin} or the site's URL).
VENDOR_PATH = re.compile(r"""["'`](?:\$\{location\.origin\}|https://(?:www\.)?orisod\.com)?(/assets/vendor/[^"'`$?#\s]*)""")
# A /assets/vendor/ path in a stylesheet: url(...), quoted or not, optionally after the site's URL.
CSS_VENDOR_PATH = re.compile(r"""url\(\s*["']?(?:https://(?:www\.)?orisod\.com)?(/assets/vendor/[^"')?#\s]*)""", re.I)
VENDOR_REF = re.compile(r"^(?:https://(?:www\.)?orisod\.com)?(/assets/vendor/[^\"'#?\s]*)")
VENDOR_LINK = re.compile(r"""<a\b[^>]*\bhref\s*=\s*["'](?:https://(?:www\.)?orisod\.com)?(/assets/vendor/[^"'#?]*)["']""", re.I)
# The circle-flags folder and the codes a page may append to it (img.src = FLAG_DIR + code + ".svg").
FLAG_FOLDER_USE = re.compile(r"/assets/vendor/circle-flags/")
FLAG_DIR = re.compile(r"""\bconst FLAG_DIR = ["'](/assets/vendor/circle-flags/[^"'/]+/)["']""")
FLAG_CODES = re.compile(r"""\bconst FLAG_CODES = ["']([^"']*)["']""")
SPDX = re.compile(r"^[A-Za-z0-9.+-]+(?: (?:OR|AND|WITH) [A-Za-z0-9.+-]+)*$")
# A <script> element made by a script (a lazy load), and the variable it's assigned to.
CREATE_SCRIPT = re.compile(r"""\bcreateElement\(\s*["'`]script["'`]\s*\)""", re.I)
CREATE_SCRIPT_VAR = re.compile(r"""\b([A-Za-z_$][\w$]*)\s*=\s*document\.createElement\(\s*["']script["']\s*\)""")
QUOTED = r"""(?:"([^"\\]*)"|'([^'\\]*)')"""


def external(url):
    return url.startswith(("http://", "https://", "//"))


def on_other_host(url):
    host = re.split(r"[/?#:]", re.sub(r"^(?:https?:)?//", "", url), maxsplit=1)[0].lower()
    return host not in SITE_HOSTS


def not_loaded(rel, url, text=""):
    """An outside address nothing loads: NOT_LOADED, or a share address on a page carrying the generated share button
    (text is the page) or in the button's script source."""
    if (rel == SHARE_SOURCE or SHARE_MARKER in text) and url.startswith(SHARE_ADDRESSES):
        return True
    return any(fnmatch(rel, where) and url.startswith(prefix) for where, prefix in NOT_LOADED)


def same_site(url):
    return not external(url) or not on_other_host(url)


def check_form_targets(rel, text, problems):
    """No page submits a form to another host, except the Contact pages to their Formspree endpoint."""
    allowed = FORM_ENDPOINTS.get(rel)
    posts = 0
    for fm in FORM_TAG.finditer(text):
        action = ACTION_ATTR.search(fm.group(0))
        url = action.group(1).strip() if action else ""
        if same_site(url):
            continue
        if url == allowed:
            method = METHOD_ATTR.search(fm.group(0))
            if not method or method.group(1).strip().lower() != "post":
                problems.append(f"{rel}: the form posting to {url} must have method=\"post\"")
            posts += 1
        else:
            problems.append(f"{rel}: <form action=\"{url}\"> sends to another host; only the Contact pages may post, and only to "
                            f"FORM_ENDPOINTS in scripts/check_vendor.py")
    for am in FORMACTION_ATTR.finditer(text):
        url = am.group(1).strip()
        if not same_site(url):
            problems.append(f"{rel}: formaction=\"{url}\" sends to another host")
    if allowed and posts != 1:
        problems.append(f"{rel}: must have exactly one <form action=\"{allowed}\" method=\"post\"> (found {posts}); "
                        f"FORM_ENDPOINTS allows it for this page only")


def check_sends(rel, body, problems):
    """A script may only send data out in the Contact pages' form post: fetch(<form>.action, {method: "POST", ...})."""
    if rel in SENDS_EXEMPT:
        return
    body = no_comments(body)  # whole-line // comments may name fetch() in prose
    sends = [m.group(0) for m in SENDS.finditer(body)]
    form_fetches = [m.group(1).strip() for m in FETCH_CALL.finditer(body) if FORM_FETCH_TARGET.match(m.group(1).strip())]
    if rel not in FORM_ENDPOINTS:
        for s in sends:
            problems.append(f"{rel}: a script sends data out ({s}); only the Contact pages' form post may "
                            f"(FORM_ENDPOINTS in scripts/check_vendor.py)")
        for t in form_fetches:
            problems.append(f"{rel}: fetch({t}, ...) posts a form from a script; only the Contact pages may")
        return
    for s in sends:
        if not s.lower().startswith("method"):
            problems.append(f"{rel}: a script sends data out ({s}); the Contact page may only post its form with fetch()")
    targets = [m.group(1).strip() for m in FETCH_CALL.finditer(body)]
    if sends and (len(targets) != 1 or not FORM_FETCH_TARGET.match(targets[0])):
        problems.append(f"{rel}: the Contact page's one fetch() must post its form to the form's own action "
                        f"(fetch(form.action, ...)), found {', '.join('fetch(' + t + ')' for t in targets) or 'none'}")


def check_tesseract(rel, body, loads, vendor_files, problems):
    """A page that starts Tesseract must point its worker, engine and language data at its vendored copy."""
    folders = [m.group(1) for m in (TESSERACT_SCRIPT.match(u) for u in loads) if m]
    if len(folders) != 1:
        problems.append(f"{rel}: starts Tesseract but doesn't load one /assets/vendor/tesseract/<version>/tesseract.min.js")
        return
    folder = folders[0]
    paths = {}
    for m in TESSERACT_PATH.finditer(body):
        paths.setdefault(m.group(1), []).append(m.group(2).rstrip("/"))
    named = Counter(m.group(1) for m in TESSERACT_KEY.finditer(body))
    for key in TESSERACT_KEYS:
        if named[key] != 1 or len(paths.get(key, [])) != 1:
            problems.append(f"{rel}: Tesseract.createWorker() must set {key} once, to `${{location.origin}}{folder}/...` "
                            f"(a full URL on this site, since its worker starts from a blob: address); "
                            f"otherwise Tesseract downloads it from jsDelivr")
    if any(len(paths.get(key, [])) != 1 for key in TESSERACT_KEYS):
        return
    worker, core, lang = (paths[key][0] for key in TESSERACT_KEYS)
    if worker != f"{folder}/worker.min.js" or worker not in vendor_files:
        problems.append(f"{rel}: workerPath is {worker}, not {folder}/worker.min.js from {MANIFEST}")
    for build in TESSERACT_CORE_BUILDS:
        want = f"{core}/tesseract-core-{build}.wasm.js"
        if not core.startswith(folder + "/") or want not in vendor_files:
            problems.append(f"{rel}: corePath is {core}, which doesn't hold {want.rsplit('/', 1)[1]} next to {folder}/tesseract.min.js in {MANIFEST}")
    m = TESSERACT_LANG.search(body)
    codes = m and m.group(1)
    if m and not codes:
        const = re.search(rf"""\b(?:const|let|var)\s+{re.escape(m.group(2))}\s*=\s*["'](\w+(?:\+\w+)*)["']""", body)
        codes = const and const.group(1)
    if not codes:
        problems.append(f"{rel}: can't tell which language Tesseract.createWorker() loads (give it a string, or a const set to one)")
        return
    for code in codes.split("+"):
        want = f"{lang}/{code}.traineddata.gz"
        if not lang.startswith(folder + "/") or want not in vendor_files:
            problems.append(f"{rel}: langPath is {lang}, which doesn't hold {code}.traineddata.gz next to {folder}/tesseract.min.js in {MANIFEST}")


# Generators that write a vendored library's files into pages instead of letting pages load them (a
# manifest "inlined_by" entry): {generator: a function giving {icon name: the file that names it}}.
# A new generator goes here, with how to read the names it inlines.
NAV_TEMPLATE = "assets/nav/site-nav.html"
FOOTER_TEMPLATE = "assets/footer/site-footer.html"
NAV_ICON = re.compile(r"\{\{icon:([a-z0-9-]+)(?: [a-z-]+)?\}\}")
NAV_SECTION = re.compile(r"^<!-- @[a-z-]+ -->$", re.M)
CONTENT_ICON = re.compile(r'<svg\b[^>]*\bdata-lucide="([^"]*)"')
ICON_FILE = re.compile(r"^icons/([^/]+)\.svg$")


def template_icons(root, template):
    """The {{icon:NAME}} names in a template's @sections (sync_nav.py and sync_footer.py ignore the comment above the first)."""
    f = root / template
    if not f.is_file():
        return {}
    text = f.read_text(encoding="utf-8")
    first = NAV_SECTION.search(text)
    return {m.group(1): template for m in NAV_ICON.finditer(text[first.start():] if first else "")}


def nav_icons(root):
    """The icons sync_nav.py writes into the site menu: {{icon:NAME}} in assets/nav/site-nav.html."""
    return template_icons(root, NAV_TEMPLATE)


def footer_icons(root):
    """The icons sync_footer.py writes into the footer: {{icon:NAME}} in assets/footer/site-footer.html."""
    return template_icons(root, FOOTER_TEMPLATE)


def content_icons(root):
    """The data-lucide="NAME" names on the pages sync_icons.py rewrites."""
    found = {}
    for rel in pages(root):
        for m in CONTENT_ICON.finditer((root / rel).read_text(encoding="utf-8")):
            found.setdefault(m.group(1), rel)
    return found


FRAME_SETTINGS = "assets/frame/frame.json"


def frame_icons(root):
    """The icons sync_frame.py names in assets/frame/frame.json: the guide line's icon and the idle upload icon."""
    try:
        settings = json.loads((root / FRAME_SETTINGS).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {settings[k]: FRAME_SETTINGS for k in ("guide_icon", "idle_upload_icon") if isinstance(settings.get(k), str)}


INLINE_GENERATORS = {
    "scripts/sync_nav.py": nav_icons,
    "scripts/sync_icons.py": content_icons,
    "scripts/sync_footer.py": footer_icons,
    "scripts/sync_frame.py": frame_icons,
}


def check_inlined(root, lib, where, page_loads, problems):
    """A library its generators write into pages: inlined_by valid, used_by empty, every file inlined, none loaded."""
    label = f"{lib['name']}@{lib['version']}"
    gens = lib["inlined_by"]
    if not isinstance(gens, list) or not gens or not all(isinstance(g, str) for g in gens):
        problems.append(f"{where}: inlined_by must be a non-empty list of generator names ({', '.join(INLINE_GENERATORS)})")
        gens = []
    for g, n in Counter(gens).items():
        if n > 1:
            problems.append(f"{where}: inlined_by lists \"{g}\" {n} times")
    for g in gens:
        if g not in INLINE_GENERATORS:
            problems.append(f"{where}: inlined_by lists \"{g}\", which isn't a known generator "
                            f"({', '.join(INLINE_GENERATORS)}; add a new one to INLINE_GENERATORS in check_vendor.py)")
    if lib.get("used_by") != []:
        problems.append(f"{where}: is inlined by {', '.join(gens) or 'its generators'}, never loaded, "
                        f"so it needs \"used_by\": [] (it has {json.dumps(lib.get('used_by'))})")
    for rel, path in page_loads:
        problems.append(f"{rel}: loads {path}, a file of {label}, which is inlined by {', '.join(gens) or 'its generators'} "
                        f"and never loaded; write the icon with its generator instead")
    folder = f"{VENDOR}/{lib['name']}/{lib['version']}/"
    icons = {}  # icon name -> manifest path
    for f in lib.get("files") or []:
        path = f.get("path", "") if isinstance(f, dict) else ""
        m = ICON_FILE.match(path[len(folder):]) if path.startswith(folder) else None
        if m:
            icons[m.group(1)] = path
        else:
            problems.append(f"{where}: {path} isn't an icons/<name>.svg file, so no generator in inlined_by can inline it")
    inlined = set()
    for g in gens:
        if g not in INLINE_GENERATORS:
            continue
        names = INLINE_GENERATORS[g](root)
        for icon, src in sorted(names.items()):
            if icon not in icons:
                problems.append(f"{src}: {g} inlines the icon \"{icon}\", but {label} has no {folder}icons/{icon}.svg in {MANIFEST}")
        mine = set(names) & set(icons)
        if not mine:
            problems.append(f"{where}: inlined_by lists {g}, but it inlines none of its icons; remove it from inlined_by")
        inlined |= mine
    for icon in sorted(set(icons) - inlined):
        if gens and all(g in INLINE_GENERATORS for g in gens):
            problems.append(f"{where}: the icon \"{icon}\" ({icons[icon]}) isn't inlined by any of "
                            f"{', '.join(gens)}; use it or remove it from the manifest and assets/vendor")
    names = [g.split('/')[-1] for g in gens]
    joined = ", ".join(names[:-1]) + " and " + names[-1] if len(names) > 1 else "".join(names)
    return f"{len(icons)} {label} icons inlined by {joined}"


def page_name(rel):
    """How used_by names a page: its folder without the es/ prefix (a root file: its name without .html)."""
    name = rel[3:] if rel.startswith("es/") else rel
    if name.endswith("/index.html"):
        return name[: -len("/index.html")]
    return name[:-5] if name.endswith(".html") else name


def check_used_by(root, uses, problems):
    """used_by must list exactly the pages that load a file of the library (uses: {path: {page: rel}})."""
    try:
        libs = json.loads((root / MANIFEST).read_text(encoding="utf-8"))["libraries"]
    except (OSError, ValueError, KeyError, TypeError):
        return []  # check_manifest already reported it
    folders = {}
    for lib in libs:
        if isinstance(lib, dict) and lib.get("name") and lib.get("version"):
            folders[f"/{VENDOR}/{lib['name']}/{lib['version']}/"] = lib
    loaded = {}  # folder -> {page name: a page file that loads it, the EN one when both do}
    inlined = []  # what each inlined library's check found, for the OK line
    for path, by in uses.items():
        folder = next((f for f in folders if path.startswith(f) or path.rstrip("/") + "/" == f), None)
        if folder:
            for name, rel in by.items():
                seen = loaded.setdefault(folder, {})
                if name not in seen or seen[name].startswith("es/"):
                    seen[name] = rel
    for folder, lib in folders.items():
        where = f"{MANIFEST}: library {lib['name']}@{lib['version']}"
        if "inlined_by" in lib:
            inlined.append(check_inlined(root, lib, where, sorted((rel, path) for path, by in uses.items() if path.startswith(folder)
                                                   for rel in by.values()), problems))
            continue
        used_by = lib.get("used_by")
        if not isinstance(used_by, list) or not all(isinstance(s, str) for s in used_by):
            problems.append(f"{where}: needs a used_by list naming every page that loads it (its folder, like \"merge-pdf\")")
            used_by = []
        for s, n in Counter(used_by).items():
            if n > 1:
                problems.append(f"{where}: used_by lists \"{s}\" {n} times")
        pages_loading = loaded.get(folder, {})
        for name, rel in sorted(pages_loading.items()):
            if name not in used_by:
                problems.append(f"{rel}: loads {lib['name']}@{lib['version']}, but its used_by in {MANIFEST} doesn't list "
                                f"\"{name}\"; add it")
        for s in sorted(set(used_by) - set(pages_loading)):
            problems.append(f"{where}: used_by lists \"{s}\", but no page loads a file of it "
                            f"(neither {s}/index.html nor es/{s}/index.html); remove it, or name the page by its folder")
        if isinstance(lib.get("used_by"), list) and not used_by and not pages_loading:
            problems.append(f"{where}: used_by is empty and no page loads it; list the pages that load it, "
                            f"name the generators that inline it in inlined_by, or remove the library")
    return inlined


def pages(root):
    for f in sorted(root.rglob("*.html")):
        rel = f.relative_to(root)
        if rel.parts[0] not in EXCLUDE_TOP_LEVEL:
            yield rel.as_posix()


def check_manifest(root, problems):
    """Check assets/vendor against the manifest; return the set of listed library files and
    {path: kind} for every file listed (kind: True for a license, "notice", "archive" or False)."""
    listed, scripts, kinds = Counter(), set(), {}
    try:
        manifest = json.loads((root / MANIFEST).read_text(encoding="utf-8"))
        libs = manifest["libraries"]
    except (OSError, ValueError, KeyError, TypeError) as e:
        problems.append(f"{MANIFEST}: can't read the manifest ({e})")
        return scripts, kinds
    for i, lib in enumerate(libs):
        name, version = lib.get("name"), lib.get("version")
        where = f"{MANIFEST}: library {name or i}@{version}"
        if not name or not version or not re.fullmatch(r"[A-Za-z0-9._-]+", f"{name}{version}"):
            problems.append(f"{where}: needs a plain name and version")
            continue
        if not SPDX.match(str(lib.get("license", ""))):
            problems.append(f"{where}: needs an SPDX license identifier (e.g. MIT, Apache-2.0)")
        folder = f"{VENDOR}/{name}/{version}/"
        entries = [(e, False) for e in lib.get("files") or []]
        if not entries:
            problems.append(f"{where}: lists no files")
        if not isinstance(lib.get("license_file"), dict):
            problems.append(f"{where}: needs a license_file (the library's LICENSE, shipped next to it)")
        else:
            entries.append((lib["license_file"], True))
        notices = lib.get("notice_files", [])
        if not isinstance(notices, list) or not all(isinstance(e, dict) for e in notices):
            problems.append(f"{where}: notice_files must be a list of files like license_file")
        else:
            entries += [(e, "notice") for e in notices]
        release = lib.get("release_archive")
        if release is not None and not (isinstance(release, dict) and str(release.get("url", "")).startswith("https://")
                                        and ARCHIVE.search(str(release.get("url", ""))) and SHA256.match(str(release.get("sha256", "")))
                                        and isinstance(release.get("bytes"), int) and str(release.get("checksum_from", "")).strip()):
            problems.append(f"{where}: release_archive needs its https .tar.gz/.tar.xz/.zip url, sha256, bytes and checksum_from "
                            f"(where the published checksum it was verified against came from)")
            release = None
        archives = lib.get("source_archives", [])
        if not isinstance(archives, list) or not all(isinstance(e, dict) for e in archives):
            problems.append(f"{where}: source_archives must be a list of files like license_file")
        else:
            entries += [(e, "archive") for e in archives]
        members = 0
        for entry, is_license in entries:
            path = str(entry.get("path", ""))
            if "member" in entry:
                # A file extracted from a release tarball, unmodified: the tarball is its source.
                members += 1
                member = str(entry["member"])
                if release is None:
                    problems.append(f"{where}: {path} names a member of a tarball, so the library needs a release_archive")
                elif entry.get("source") != release.get("url"):
                    problems.append(f"{where}: {path} is a member of a tarball, so its source must be the release_archive url")
                if not member or member.startswith("/") or ".." in member.split("/") or member.split("/")[-1] != path.split("/")[-1]:
                    problems.append(f"{where}: {path} has member {member or '(empty)'}; it must be the same file name, "
                                    f"at a relative path inside the tarball")
            listed[path] += 1
            kinds[path] = is_license
            if not path.startswith(folder) or ".." in path:
                problems.append(f"{where}: {path or '(no path)'} must be inside {folder}")
                continue
            if is_license == "archive":
                # The release source of code a library bundles, hosted for its license (LGPL); never loaded.
                if not path.startswith(folder + "source/") or not ARCHIVE.search(path):
                    problems.append(f"{where}: source archive {path} must be a .tar.gz, .tar.xz or .zip in {folder}source/")
                if not SPDX.match(str(entry.get("license", ""))) or not str(entry.get("of", "")).strip():
                    problems.append(f"{where}: source archive {path} needs its SPDX license and what it's the source \"of\"")
            if is_license == "notice" and "source" not in entry and entry.get("written_by") == "Orisod":
                # A notice Orisod wrote (e.g. which versions a library bundles): text, never code.
                if WRITTEN_BY_NOT_ALLOWED.search(path):
                    problems.append(f"{where}: {path} is code, so it must be an upstream file with its https source URL")
            elif not str(entry.get("source", "")).startswith("https://"):
                problems.append(f"{where}: {path} needs its https source URL"
                                + (" (or, for a notice Orisod wrote, \"written_by\": \"Orisod\")" if is_license == "notice" else ""))
            if not SHA256.match(str(entry.get("sha256", ""))) or not isinstance(entry.get("bytes"), int):
                problems.append(f"{where}: {path} needs its sha256 (64 lowercase hex) and bytes")
            f = root / path
            if not f.is_file():
                problems.append(f"{where}: {path} is in the manifest but missing" + (" (every library needs its LICENSE)" if is_license is True else ""))
                continue
            data = f.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            if digest != entry.get("sha256") or len(data) != entry.get("bytes"):
                problems.append(f"{where}: {path} isn't the reviewed copy (sha256 {digest}, {len(data)} bytes; "
                                f"manifest says {entry.get('sha256')}, {entry.get('bytes')} bytes)")
            if not is_license:
                scripts.add("/" + path)
        if lib.get("release_archive") is not None and not members:
            problems.append(f"{where}: has a release_archive but no file names a member of it")
    on_disk = {p.relative_to(root).as_posix() for p in (root / VENDOR).rglob("*") if p.is_file()} - {MANIFEST}
    for path in sorted(on_disk - set(listed)):
        problems.append(f"{path}: file in {VENDOR} that isn't in the manifest")
    for path, n in sorted(listed.items()):
        if n > 1:
            problems.append(f"{MANIFEST}: {path} is listed {n} times")
    attrs = root / ".gitattributes"
    if GITATTRIBUTES_RULE not in (attrs.read_text(encoding="utf-8").splitlines() if attrs.is_file() else []):
        problems.append(f".gitattributes: needs the line '{GITATTRIBUTES_RULE}' so line endings never change a vendored file")
    return scripts, kinds


def check_vendor_link(rel, href, kinds, problems):
    """An <a href> into assets/vendor must open something readable (or be a source archive)."""
    path = href.lstrip("/")
    if path == MANIFEST:
        return
    kind = kinds.get(path)
    if kind is None:
        problems.append(f"{rel}: links to {href}, which isn't a file in {MANIFEST}")
    elif kind is False:
        problems.append(f"{rel}: links to the library file {href}; link its license, notice or source instead")
    elif kind != "archive" and not path.endswith(".txt"):
        problems.append(f"{rel}: links to {href}, which has no .txt extension, so GitHub Pages sends it as "
                        f"application/octet-stream and the link downloads it; give the file a .txt name in {MANIFEST}")


def check_vendor_path(rel, path, vendor_files, problems):
    """A /assets/vendor/ file path in a script (for fetch() and the like) must be a library file in the manifest."""
    if "." not in path.rsplit("/", 1)[-1]:
        # A folder (Tesseract's corePath and langPath, checked in check_tesseract; the circle-flags folder,
        # checked in check_flags): it must hold at least one library file in the manifest.
        folder = path.rstrip("/") + "/"
        if not any(f.startswith(folder) for f in vendor_files):
            problems.append(f"{rel}: a script names the folder {path}, which holds no library file in {MANIFEST}")
        return
    if path not in vendor_files:
        problems.append(f"{rel}: a script names {path}, which isn't a library file in {MANIFEST}; "
                        f"fetch() and other loaders may only get vendored files listed there")


def check_css_vendor_paths(rel, css, vendor_files, problems):
    """Every /assets/vendor/ file a stylesheet points at must be a library file in the manifest. Returns the count."""
    found = 0
    for cm in CSS_VENDOR_PATH.finditer(css):
        found += 1
        if cm.group(1) not in vendor_files:
            problems.append(f"{rel}: a stylesheet points at {cm.group(1)}, which isn't a library file in {MANIFEST}")
    return found


def check_lazy_scripts(rel, body, vendor_files, problems):
    """Every <script> element a script creates must get its src from a vendored library script, written as a
    string or a const declared once as one. Returns the paths it loads, in order."""
    created = CREATE_SCRIPT_VAR.findall(body)
    if len(created) != len(CREATE_SCRIPT.findall(body)):
        problems.append(f"{rel}: a script creates a <script> element that isn't assigned to a variable "
                        f"(x = document.createElement(\"script\")), so what it loads can't be checked")
    found = []
    for var in dict.fromkeys(created):
        v = re.escape(var)
        if re.search(rf"""\b{v}\s*\.\s*setAttribute\s*\(\s*["'`]src""", body) or \
                re.search(rf"\b{v}\s*\.\s*(?:text|textContent|innerText|innerHTML)\s*=", body):
            problems.append(f"{rel}: a script sets the src of the <script> it creates ({var}) with setAttribute, or writes "
                            f"code into it; only {var}.src = a vendored file is allowed")
        srcs = re.findall(rf"\b{v}\s*\.\s*src\s*=\s*([^;\n]+)", body)
        if not srcs:
            problems.append(f"{rel}: a script creates a <script> element ({var}) without pointing its src at a vendored file")
        for rhs in (s.strip() for s in srcs):
            m = re.fullmatch(QUOTED, rhs)
            if m:
                path = m.group(1) if m.group(1) is not None else m.group(2)
            elif re.fullmatch(r"[A-Za-z_$][\w$]*", rhs):
                decl = re.findall(rf"\bconst\s+{re.escape(rhs)}\s*=\s*{QUOTED}\s*;", body)
                if len(decl) != 1 or re.search(rf"\b(?:let|var)\s+{re.escape(rhs)}\b", body) or \
                        len(re.findall(rf"(?<![\w$.])\b{re.escape(rhs)}\s*=(?!=)", body)) != 1:
                    problems.append(f"{rel}: {var}.src is set to {rhs}, which must be a const declared once as a vendored file path")
                    continue
                path = decl[0][0] or decl[0][1]
            else:
                problems.append(f"{rel}: {var}.src is set to {rhs}; a <script> a page creates must load a vendored file, "
                                f"written as a string or a const holding one")
                continue
            if not path.startswith("/assets/vendor/") or not path.endswith(".js") or path not in vendor_files:
                problems.append(f"{rel}: a script loads {path or '(empty)'} on demand; only library scripts in {MANIFEST} "
                                f"may be loaded that way")
                continue
            found.append(path)
    return found


LOADER_SOURCE = "assets/js/orisod-loader.js"
LOADER_START = "// Orisod loader: start"
LOADER_END = "// Orisod loader: end"
LIBS_DECL = re.compile(r"\bconst ORISOD_LIBS = ")
LIBS_NAME = re.compile(r"(?<![\w$.])ORISOD_LIBS\b")
LIB_FIELDS = {"src": str, "global": str, "timeoutMs": int, "blocks": bool, "pdfjsWorker": str}
LIB_REQUIRED = ("src", "global", "timeoutMs", "blocks")
LOAD_CALL = re.compile(r"(?<![\w$.])orisodLoad(?:ed)?\s*\(\s*([^)]*?)\s*\)")
COMMENT_LINE = re.compile(r"^[ \t]*//.*$", re.M)


def no_comments(js):
    """The script with its whole-line // comments blanked (the loader's documentation names example paths)."""
    return COMMENT_LINE.sub("", js)


def check_loader_source(rel, js, problems):
    """The loader source creates exactly one <script> and points it only at the page's declared lib.src."""
    code = no_comments(js)
    created = CREATE_SCRIPT_VAR.findall(code)
    srcs = re.findall(r"\b([A-Za-z_$][\w$]*)\s*\.\s*src\s*=\s*([^;\n]+)", code)
    if created != ["script"] or len(CREATE_SCRIPT.findall(code)) != 1 or [(v, s.strip()) for v, s in srcs] != [("script", "lib.src")] or \
            re.search(r"""\.\s*setAttribute\s*\(\s*["'`]src|\.\s*(?:text|textContent|innerText|innerHTML)\s*=""", code):
        problems.append(f"{rel}: the loader must create one <script> (script = document.createElement(\"script\")) and set only "
                        f"script.src = lib.src, the path a page declares in ORISOD_LIBS")
    return code


def check_loader_block(rel, body, source, vendor_files, problems):
    """A page's Orisod loader block and its ORISOD_LIBS declaration.

    Returns (body, srcs, workers): the script with the block blanked (it equals the source, checked once by
    check_loader_source), the library scripts the block can load and the PDF.js workers it can start."""
    has_block = LOADER_START in body or LOADER_END in body
    uses = bool(LIBS_NAME.search(body) or LOAD_CALL.search(body))
    if not has_block and not uses:
        return body, [], []
    srcs, workers = [], []
    s, e = body.find(LOADER_START), body.find(LOADER_END)
    if s < 0 or e < s or body.count(LOADER_START) != 1 or body.count(LOADER_END) != 1:
        problems.append(f"{rel}: uses orisodLoad() or ORISOD_LIBS without exactly one Orisod loader block "
                        f"({LOADER_START} ... {LOADER_END}); add it with scripts/sync_loader.py --write --add")
        return body, srcs, workers
    inner_start = body.find("\n", s) + 1
    inner = body[inner_start:body.rfind("\n", 0, e) + 1].replace("\r\n", "\n")
    if source is None:
        problems.append(f"{rel}: has an Orisod loader block but {LOADER_SOURCE} is missing")
    elif inner != source:
        problems.append(f"{rel}: its Orisod loader block differs from {LOADER_SOURCE}; edit the source and run "
                        f"python scripts/sync_loader.py --write")
    rest = body[:s] + body[e + len(LOADER_END):]
    decls = list(LIBS_DECL.finditer(rest))
    if len(decls) != 1 or re.search(r"\b(?:let|var)\s+ORISOD_LIBS\b", rest):
        problems.append(f"{rel}: the Orisod loader needs exactly one const ORISOD_LIBS = {{...}}; declaration (found {len(decls)})")
        return rest, srcs, workers
    d = decls[0]

    def no_duplicates(pairs):
        keys = [k for k, _ in pairs]
        if len(keys) != len(set(keys)):
            raise ValueError(f"duplicate key {sorted(k for k in keys if keys.count(k) > 1)[0]!r}")
        return dict(pairs)
    try:
        libs, end = json.JSONDecoder(object_pairs_hook=no_duplicates).raw_decode(rest, d.end())
        if not re.match(r"\s*;", rest[end:]):
            raise ValueError("it must end with ; right after the object")
    except ValueError as err:
        problems.append(f"{rel}: ORISOD_LIBS must be one plain JSON object of string paths, numbers and true/false "
                        f"(no variables, template literals or concatenation) followed by ;: {err}")
        return rest, srcs, workers
    others = [m.start() for m in LIBS_NAME.finditer(rest) if m.start() != d.start() + len("const ")]
    if others:
        problems.append(f"{rel}: ORISOD_LIBS is used outside its declaration; only the Orisod loader block may read it")
    if not isinstance(libs, dict) or not libs:
        problems.append(f"{rel}: ORISOD_LIBS must be an object with at least one library")
        return rest, srcs, workers
    for name, lib in libs.items():
        where = f"ORISOD_LIBS.{name}"
        if not isinstance(lib, dict) or set(lib) - set(LIB_FIELDS) or any(k not in lib for k in LIB_REQUIRED) or \
                any(not isinstance(v, LIB_FIELDS[k]) or (LIB_FIELDS[k] is int and isinstance(v, bool)) for k, v in lib.items()):
            problems.append(f"{rel}: {where} must have src, global, timeoutMs and blocks (and, for PDF.js, pdfjsWorker), "
                            f"as strings, a number and true/false, and nothing else")
            continue
        if not re.fullmatch(r"[A-Za-z_$][\w$]*", lib["global"]) or lib["timeoutMs"] <= 0:
            problems.append(f"{rel}: {where} needs a global that's a plain name and a timeoutMs above 0")
        for key in ("src", "pdfjsWorker"):
            path = lib.get(key)
            if path is None:
                continue
            if not path.startswith("/assets/vendor/") or not path.endswith(".js") or path not in vendor_files:
                problems.append(f"{rel}: {where}.{key} is {path or '(empty)'}; the Orisod loader may only load library "
                                f"scripts in {MANIFEST}")
                continue
            (srcs if key == "src" else workers).append(path)
        if "pdfjsWorker" in lib and not PDFJS_SCRIPT.match(lib["src"]):
            problems.append(f"{rel}: {where} has a pdfjsWorker but its src isn't the vendored PDF.js")
    for m in LOAD_CALL.finditer(no_comments(rest)):
        arg = m.group(1)
        q = re.fullmatch(QUOTED, arg)
        name = (q.group(1) if q.group(1) is not None else q.group(2)) if q else None
        if name not in libs:
            problems.append(f"{rel}: orisodLoad({arg}) must name a library declared in ORISOD_LIBS, as a string")
    return rest, srcs, workers


def check_flags(rel, body, vendor_files, problems):
    """A script picking circle-flags by code must name the folder and every code, each a flag in the manifest."""
    dirs, codes = FLAG_DIR.findall(body), FLAG_CODES.findall(body)
    if len(dirs) != 1 or len(codes) != 1:
        problems.append(f"{rel}: a script uses the circle-flags folder but doesn't declare const FLAG_DIR = "
                        f"\"/assets/vendor/circle-flags/<version>/\" and const FLAG_CODES = \"<code> ...\" once each")
        return
    names = codes[0].split()
    if not names or len(set(names)) != len(names) or not all(re.fullmatch(r"[a-z]{2}", c) for c in names):
        problems.append(f"{rel}: FLAG_CODES must be distinct two-letter lowercase codes separated by spaces")
    missing = [c for c in names if f"{dirs[0]}{c}.svg" not in vendor_files]
    if missing:
        problems.append(f"{rel}: FLAG_CODES names flags that aren't library files in {MANIFEST} under {dirs[0]}: "
                        + " ".join(missing[:20]) + (" ..." if len(missing) > 20 else ""))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent), help="site folder to check")
    ap.add_argument("--allowlist", action="store_true", help="print the remaining CDN URLs as JSON and exit")
    args = ap.parse_args()
    if args.allowlist:
        print(json.dumps(REMAINING_CDN, indent=2))
        return 0
    root = Path(args.root)
    sys.stdout.reconfigure(encoding="utf-8")
    problems = []
    vendor_scripts, vendor_kinds = check_manifest(root, problems)
    vendor_links = 0
    loader_file = root / LOADER_SOURCE
    loader_source = loader_file.read_bytes().decode("utf-8").replace("\r\n", "\n") if loader_file.is_file() else None
    if loader_source is not None and not loader_source.endswith("\n"):
        loader_source += "\n"

    cdn_uses = Counter()
    uses = {}  # vendor path -> {used_by page name: page file}, for check_used_by
    loads = {}  # page -> list of vendor/CDN script srcs, in order
    worker_srcs = {}  # page -> every workerSrc string its inline scripts set
    vendor_refs = 0
    lazy_refs = 0
    vendor_paths = 0
    css_paths = 0
    for rel in pages(root):
        text = (root / rel).read_text(encoding="utf-8")
        head_end = text.find("</head>")
        check_form_targets(rel, text, problems)
        loads[rel] = []
        worker_srcs[rel] = []
        def note_use(path, rel=rel):
            by = uses.setdefault(path, {})
            if page_name(rel) not in by or by[page_name(rel)].startswith("es/"):
                by[page_name(rel)] = rel  # name the EN page in a failure when it loads it too
        for m in SCRIPT.finditer(text):
            attrs, body = m.group(1), m.group(2)
            src = SRC.search(attrs)
            if src:
                url = src.group(1)
                if url.startswith("/assets/vendor/"):
                    vendor_refs += 1
                    loads[rel].append(url)
                    note_use(url)
                    if url not in vendor_scripts:
                        problems.append(f"{rel}: loads {url}, which isn't a library file in {MANIFEST}")
                    if 0 <= m.start() < head_end:
                        problems.append(f"{rel}: {url} is in <head>; load it right before the tool's own script instead")
                elif external(url):
                    loads[rel].append(url)
                    if url in REMAINING_CDN:
                        cdn_uses[url] += 1
                    else:
                        problems.append(f"{rel}: <script src=\"{url}\"> loads a script from another host; self-host it in {VENDOR}")
            if "application/ld+json" in attrs.lower() or not body.strip():
                continue
            check_sends(rel, body, problems)
            # The Orisod loader block (checked to equal its source) is blanked: what it can load is the page's
            # ORISOD_LIBS, which count as the page's on-demand loads and PDF.js workers.
            body, block_srcs, block_workers = check_loader_block(rel, body, loader_source, vendor_scripts, problems)
            lazy_refs += len(block_srcs)
            loads[rel] += block_srcs
            worker_srcs[rel] += block_workers
            seen = set()
            for lm in LOADER.finditer(body):
                url = lm.group(1)
                seen.add(lm.start(1))
                if url in REMAINING_CDN:
                    cdn_uses[url] += 1
                else:
                    problems.append(f"{rel}: inline script loads {url} from another host; point it at {VENDOR}")
            for um in URL.finditer(body):
                if um.start() in seen:
                    continue
                url = um.group(0)
                if CDN_HOSTS.search(url):
                    if url in REMAINING_CDN:
                        cdn_uses[url] += 1
                    else:
                        problems.append(f"{rel}: inline script refers to the CDN address {url}; self-host it in {VENDOR}")
                elif on_other_host(url) and not not_loaded(rel, url, text):
                    problems.append(f"{rel}: inline script refers to {url} on another host; pages only load files from "
                                    f"this site (if nothing loads that address, like a link, add it to NOT_LOADED)")
            for vm in VENDOR_PATH.finditer(body):
                vendor_paths += 1
                note_use(vm.group(1))
                check_vendor_path(rel, vm.group(1), vendor_scripts, problems)
            if CREATE_SCRIPT.search(body):
                lazy = check_lazy_scripts(rel, body, vendor_scripts, problems)
                lazy_refs += len(lazy)
                loads[rel] += lazy
            if "Tesseract.createWorker(" in body:
                check_tesseract(rel, body, loads[rel], vendor_scripts, problems)
            if FLAG_FOLDER_USE.search(body):
                check_flags(rel, body, vendor_scripts, problems)
            for wm in WORKER_SRC.finditer(body):
                worker = wm.group(1)
                worker_srcs[rel].append(worker)
                if not external(worker) and worker not in vendor_scripts:
                    problems.append(f"{rel}: workerSrc is {worker or '(empty)'}, which isn't a library file in {MANIFEST}")
        twice = sorted(u for u, n in Counter(loads[rel]).items() if n > 1)
        if twice:
            problems.append(f"{rel}: loads {', '.join(twice)} more than once (with a <script> tag and on demand, or twice); "
                            f"load each library one way")
        for url in loads[rel]:
            pm = PDFJS_SCRIPT.match(url)
            want = f"/assets/vendor/pdfjs/{pm.group(1)}/pdf.worker.min.js" if pm else None
            if want and want not in worker_srcs[rel]:
                problems.append(f"{rel}: loads {url} but doesn't set pdfjsLib.GlobalWorkerOptions.workerSrc = \"{want}\"; "
                                f"without it PDF.js guesses the worker's address from its own")
        for lm in LINK.finditer(text):
            tag = lm.group(0)
            href = re.search(r"""\bhref\s*=\s*["']([^"']+)["']""", tag, re.I)
            rel_attr = re.search(r"""\brel\s*=\s*["']([^"']+)["']""", tag, re.I)
            kinds = set((rel_attr.group(1) if rel_attr else "").lower().split())
            if href and VENDOR_REF.match(href.group(1)):
                note_use(VENDOR_REF.match(href.group(1)).group(1))
            if href and external(href.group(1)) and not kinds <= {"canonical", "alternate"}:
                problems.append(f"{rel}: <link rel=\"{' '.join(sorted(kinds))}\"> loads {href.group(1)} from another host")
        for sm in STYLE.finditer(text):
            for vm in VENDOR_PATH.finditer(sm.group(1)):
                note_use(vm.group(1))
            if STYLE_EXTERNAL.search(sm.group(1)):
                problems.append(f"{rel}: an inline <style> imports or loads something from another host")
            css_paths += check_css_vendor_paths(rel, sm.group(1), vendor_scripts, problems)
        for am in VENDOR_LINK.finditer(text):
            vendor_links += 1
            check_vendor_link(rel, am.group(1), vendor_kinds, problems)

    css_dir = root / "assets" / "css"
    for f in sorted(css_dir.glob("*.css")) if css_dir.is_dir() else []:
        rel = f.relative_to(root).as_posix()
        css = f.read_text(encoding="utf-8")
        if STYLE_EXTERNAL.search(css):
            problems.append(f"{rel}: imports or loads something from another host")
        css_paths += check_css_vendor_paths(rel, css, vendor_scripts, problems)

    for f in sorted((root / "assets").rglob("*.js")):
        rel = f.relative_to(root).as_posix()
        if rel.startswith(VENDOR + "/"):
            continue
        js = f.read_text(encoding="utf-8")
        check_sends(rel, js, problems)
        loader = rel == LOADER_SOURCE
        if loader:
            js = check_loader_source(rel, js, problems)
        for vm in VENDOR_PATH.finditer(js):
            vendor_paths += 1
            check_vendor_path(rel, vm.group(1), vendor_scripts, problems)
        if CREATE_SCRIPT.search(js) and not loader:
            lazy_refs += len(check_lazy_scripts(rel, js, vendor_scripts, problems))
        for um in URL.finditer(js):
            url = um.group(0)
            if CDN_HOSTS.search(url):
                problems.append(f"{rel}: refers to the CDN address {url}")
            elif on_other_host(url) and not not_loaded(rel, url):
                problems.append(f"{rel}: refers to {url} on another host (if nothing loads that address, add it to NOT_LOADED)")

    for url, allowed in REMAINING_CDN.items():
        used = cdn_uses[url]
        if used > allowed:
            problems.append(f"{url} appears {used} times, but REMAINING_CDN allows {allowed}: a new page depends on a CDN; "
                            f"self-host the library instead")
        elif used < allowed:
            problems.append(f"{url} appears {used} times, not {allowed}: lower its REMAINING_CDN entry in "
                            f"scripts/check_vendor.py" + (" (remove it)" if used == 0 else ""))

    inlined = check_used_by(root, uses, problems)

    for rel, srcs in loads.items():
        if rel.startswith("es/") and rel[3:] in loads and loads[rel[3:]] != srcs:
            problems.append(f"{rel}: loads {srcs}, but {rel[3:]} loads {loads[rel[3:]]}; EN and ES must load the same libraries")

    if problems:
        print("Vendor problems found:")
        for p in problems:
            print(f"  - {p}")
        print(f"\n{len(problems)} problem(s)")
        return 1
    print(f"OK: {len(loads)} pages checked. {vendor_refs} script tags and {lazy_refs} on-demand loads use {len(vendor_scripts)} self-hosted files, "
          f"all matching {MANIFEST}, each library's used_by naming exactly the pages that load it{''.join('; ' + s for s in inlined)}; {vendor_paths} vendor paths in scripts and {css_paths} in stylesheets name files in it; {vendor_links} links to its license, notice and source files open as text or an archive. "
          + (f"{sum(cdn_uses.values())} CDN references remain, all in REMAINING_CDN ({len(REMAINING_CDN)} URLs)."
             if REMAINING_CDN else "No page or site script uses a CDN or any other outside host.")
          + f" No form or script sends data to another host, except the Contact form to its endpoint ({len(FORM_ENDPOINTS)} pages in FORM_ENDPOINTS).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
