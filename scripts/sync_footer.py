#!/usr/bin/env python3
"""Generate the site footer of every page from one source.

Orisod 2.0 keeps the footer in one place and copies it into every page, so pages stay
self-contained, the same way scripts/sync_nav.py does for the menu. Every page has four marked regions:

  - at the end of its inline <style>:  /* site-footer.css: start. ... */ ... /* site-footer.css: end */
    a copy of assets/footer/site-footer.css (without its comments)
  - in <head>, right after the theme script (the first <script> in <head>):
                                       <!-- site-footer.head: start. ... --> ... <!-- site-footer.head: end -->
    the template's @head script: it sets data-o-footer-strip="hidden" on <html> when the visitor hid the strip, so the
    strip is collapsed from the very first frame (a frame can be drawn after the footer is parsed but before the
    @prepaint script after it has run, which showed the strip open for a frame on slow devices); --write puts the
    region in on a page that carries the footer without it
  - right after its </main>:           <!-- site-footer: start. ... --> ... <!-- site-footer: end -->
    the <footer class="o-footer"> built from assets/footer/site-footer.html and assets/footer/strings.json, its
    three trust-strip icons written inline from the vendored Lucide files, as sync_nav.py writes the nav's, then
    (once, after the footer and after the 404's <template>) the template's @prepaint script
  - right after the site-nav.js region: <!-- site-footer.js: start. ... --> ... <!-- site-footer.js: end -->
    a <script> with assets/footer/site-footer.js (without its whole-line // comments): the "Highlights" switch

The switch is always written with the hidden attribute (no JavaScript: the strip shows and the switch doesn't); the
@head script collapses the strip before the first frame when the visitor hid it (localStorage key
orisod-footer-strip, STRIP_KEY), the @prepaint script shows the switch and syncs its state, and site-footer.js makes
it work. With SWITCH_ENABLED False the footer is written without the three scripts (empty site-footer.head and
site-footer.js regions), so the switch stays hidden and the strip always shows.

    python scripts/sync_footer.py                 # dry run (default): list the pages whose regions are out of date
    python scripts/sync_footer.py --write         # rewrite every out-of-date region
    python scripts/sync_footer.py --check         # exit 1 on any difference or problem (what check_footer_sync.py runs)
    python scripts/sync_footer.py --add PAGE...   # adopt pages: replace their known old footer (with --write)

Only the text between the markers is ever rewritten; everything else on a page stays byte for byte as it is (text
after an end marker included), and a page without the markers is never touched (unless named with --add). Line
endings are compared loosely and written as the page's own.

Every page carries the footer (since the rollout); a page without it fails --check. --add adopts a page that still
has the old footer: it deletes its <footer class="site-footer"> (inside <main>) and its old .site-footer / .footer-*
CSS lines, each only when it is a known copy (OLD_FOOTER_SHA256 with the tagline set aside and checked against
OLD_TAGLINE_SHA256, OLD_CSS_SHA256; see the comment there for the normalization), and refuses anything else; then it
puts the CSS region at the end of the <style> that holds the nav's CSS region, the footer region right after
</main> and the script region right after the site-nav.js region. The 404 page (TRANSLATED_FOOTER_PAGES) also gets the Spanish footer in a <template>, which its script swaps in.

Per page, the script works out: the language (pages under es/), every link in that language (url_of, from
sync_nav.py), and the language links: the current language as plain text with aria-current="true", the other as a
link to the same page in that language (url_of and PAGE_SETTINGS, imported from sync_nav.py, so the footer and the
menu always agree).

--check (and check_footer_sync.py) also fail a page that still has an old footer or a second <footer>, a
footer inside <main> or not right after it, .site-footer / .footer-* selectors, anything visible after the footer, a
language link that isn't the page's hreflang counterpart, the current language written as a link, a script region
that isn't right after the site-nav.js region (on the 404 page it must also come after the swap), a head region
that isn't in <head> right after the theme script (a page missing it is out of date), strings.json with
different keys in en and es, and footer tokens whose values differ from assets/css/orisod.css. --root DIR works on a
copy of the site.
"""

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_nav import (  # noqa: E402
    ICON, ICON_LIBRARY, MANIFEST, PAGE_SETTINGS, PLACEHOLDER, REPO_ROOT, SCRIPT_CLOSE, SCRIPT_OPEN, SECTION,
    STYLE_CLOSE, STYLE_OPEN, inline_svg, lang_of, lf, newline_of, page_key, pages, read, sha, strip_css, strip_js, url_of,
    write,
)
from sync_nav import CSS_END as NAV_CSS_END  # noqa: E402
from sync_nav import JS_END as NAV_JS_END  # noqa: E402

CSS_SOURCE = "assets/footer/site-footer.css"
TEMPLATE = "assets/footer/site-footer.html"
JS_SOURCE = "assets/footer/site-footer.js"
STRINGS = "assets/footer/strings.json"
ORISOD_CSS = "assets/css/orisod.css"
SOURCE_CODE_URL = "https://github.com/orisod/orisod-site"

CSS_START = "/* site-footer.css: start. Generated by scripts/sync_footer.py from assets/footer/site-footer.css; edit that file, not this region. */"
CSS_END = "/* site-footer.css: end */"
HTML_START = ("<!-- site-footer: start. Generated by scripts/sync_footer.py from assets/footer/site-footer.html and "
              "assets/footer/strings.json; edit those, not this region. -->")
HTML_END = "<!-- site-footer: end -->"
JS_START = "<!-- site-footer.js: start. Generated by scripts/sync_footer.py from assets/footer/site-footer.js; edit that file, not this region. -->"
JS_END = "<!-- site-footer.js: end -->"
HEAD_START = ("<!-- site-footer.head: start. Generated by scripts/sync_footer.py from the @head section of assets/footer/site-footer.html; "
              "edit that file, not this region. -->")
HEAD_END = "<!-- site-footer.head: end -->"
REGIONS = (("css", CSS_START, CSS_END), ("head", HEAD_START, HEAD_END), ("html", HTML_START, HTML_END), ("js", JS_START, JS_END))
# A browser reads <meta charset> only within the first 1024 bytes of a page (HTML standard, "prescan"), so the whole
# tag must end within them. Measured on the page as published: line endings as LF, the text as UTF-8.
CHARSET_LIMIT = 1024
CHARSET = re.compile(r'<meta charset="utf-8">', re.I)


def charset_margin(text):
    """Bytes left between the end of the first <meta charset="utf-8"> and byte 1024 (negative when past it), or
    None when the page has none in <head>."""
    t = lf(text)
    m = CHARSET.search(t)
    if not m or not 0 <= m.start() < t.find("</head>"):
        return None
    return CHARSET_LIMIT - len(t[:m.end()].encode("utf-8"))


# The head region goes right after the theme script, the first <script> in every page's <head>.
THEME_SCRIPT = re.compile(r"<head>\s*<script>[^<]*?orisod-theme[^<]*</script>\r?\n")

# Every page carries the generated footer (since the rollout, PR 3 of the footer): a page without it fails --check,
# so a new page must be adopted (--add) or copied from a page that has it.

# The 404 page is one English file that translates itself on /es/ URLs (as with the nav's flyouts): its footer region
# holds the English footer and, in an inert <template>, the Spanish one, which the page's own script swaps in. Its
# language links go to the two homepages, since a missing page has no counterpart.
TRANSLATED_FOOTER_PAGES = {"404.html": "es"}
TEMPLATE_ID = "siteFooter-{lang}"

# The "Highlights" switch. True (PR 4 of the footer): the footer carries the @prepaint script and the site-footer.js
# region, which show the switch and make it work. False writes the footer without both (an empty script region), so
# the switch stays hidden and the strip always shows; the switch itself is written hidden either way.
SWITCH_ENABLED = True
# The one localStorage key the switch uses (named in both privacy pages; scripts/check_storage_keys.py checks it). The
# @prepaint script gets it as {{strip_key}}; site-footer.js must spell it the same way.
STRIP_KEY = "orisod-footer-strip"

# The old footers --add deletes, each only when it is a known copy. HTML: the <footer class="site-footer"> ...
# </footer> line block, with the indentation of its first line dropped and the brand tagline (the one text that
# varies between pages of a language) replaced by @TAGLINE@, by sha256 (LF); the tagline itself must be one of the
# known ones. CSS: every line in a <style> with a .site-footer / .footer-* selector (a rule written over several lines
# counts as one, its lines stripped and joined), plus the 404's comment line between two of them, joined by newlines,
# by sha256. Pages wrote the rules in one run or two, and .site-footer{} on one line or several; the rules are the same.
OLD_FOOTER_SHA256 = {
    "fed8128a745f9599f2d982a7a396e516a6ce2631c6e2758f1eebc3135b1c0ab6": "English (h3 headings)",
    "3b90a38039eb3f0e47d32baa0eb39a11df60244d581f800a9e24b2c61efafad4": "Spanish (h3 headings)",
    "e64319a44882c9ab30b5ff77c89887efe8be26a6dce5d197f5eeda5808dd1bca": "404 page (h2 headings)",
}
OLD_TAGLINE_SHA256 = {
    "4cf70ad63f27d00956be77cf28abf16c6b8463cbba04fd34a1778b96d6fb3ab5": "Free, browser-based image and PDF tools. All image and PDF processing...",
    "b802a49ee042bdf0678d9a2bd67c7bd8d684f8626dd97479fd4a7b08abdd01f3": "Free, browser-based image and PDF tools. 100% local processing...",
    "dffed530cd512fd2d00e722a65a1f11a921d14036f9c7a6c7acde5174e52c65d": "Herramientas gratuitas para imágenes y PDF que funcionan... Todo el procesamiento...",
    "486c8a8b4ec94f0a3d9a98b928e1ca21a73739dd9ccc062ec130378ada17f481": "Herramientas gratuitas para imágenes y PDF que funcionan... Procesamiento 100% local...",
    "d593fe7fe48ab78c4c882e72d859c008153bf2450843b19289c09153839912bd": "Herramientas gratuitas de imagen y PDF en tu navegador...",
    "85c0a2105fa4509b8b0704ba7cf7ed36a5e152f29d7b54b6eb69787863d245c1": "Herramientas gratuitas de imagen y PDF basadas en el navegador...",
}
OLD_CSS_SHA256 = {
    "0b2e8e3d97ee9e659052f1994cbf222ed2704a43aea015661a7236772352d120": "content pages and homepages (h3, margin-top 40px)",
    "33b215ca84f1d7376e8deac896e4604bdcfdb3527bd5aafe629eb5b7c0e72010": "404 page (h2, margin-top 70px, a comment line)",
}
OLD_FOOTER = re.compile(r'^[ \t]*<footer class="site-footer">\n.*?^[ \t]*</footer>\n', re.S | re.M)
OLD_TAGLINE = re.compile(r'(<div class="footer-brand-desc">)(.*?)(</div>)')

OLD_SELECTOR = re.compile(r"\.site-footer\b|\.footer-[a-z]")
OLD_CLASS = re.compile(r'class="(?:[^"]*\s)?(?:site-footer|footer-[a-z][\w-]*)[\s"]')
TOKEN_DECL = re.compile(r"(--o-[a-z0-9-]+)\s*:\s*([^;}]+?)\s*[;}]")
TOKEN_USE = re.compile(r"var\(\s*(--o-[a-z0-9-]+)")
LIGHT_BLOCK = ':root[data-theme="light"] .o-footer{'
ALTERNATE = re.compile(r'<link rel="alternate" hreflang="(en|es)" href="https://orisod\.com(/[^"]*)">')
LANG_LINK = re.compile(r'<a href="([^"]*)" lang="(en|es)" hreflang="(en|es)">')


def first_block(css, selector):
    """The declarations of the first rule written exactly as `selector{...}`, or "" when there is none."""
    i = css.find(selector + "{")
    if i < 0:
        return ""
    j = css.find("}", i)
    return css[i + len(selector) + 1:j]


def tokens(block):
    return {m.group(1): m.group(2).strip() for m in TOKEN_DECL.finditer(block + ";")}


def token_problems(footer_css, orisod_css):
    """Footer token values that differ from orisod.css, tokens it doesn't define, and tokens it uses without defining."""
    problems = []
    o_css = re.sub(r"/\*.*?\*/", "", orisod_css, flags=re.S)
    o_dark = tokens(first_block(o_css, ":root"))
    o_light = {**o_dark, **tokens(first_block(o_css, ':root[data-theme="light"]'))}
    light_start = footer_css.find(LIGHT_BLOCK)
    light_body = footer_css[light_start + len(LIGHT_BLOCK):footer_css.find("}", light_start)] if light_start >= 0 else ""
    f_light = tokens(light_body)
    dark_css = footer_css.replace(LIGHT_BLOCK + light_body + "}", "") if light_start >= 0 else footer_css
    f_dark = tokens("".join(re.findall(r"\.o-footer\{([^}]*)\}", dark_css)))
    for name, value in sorted(f_dark.items()):
        if name.startswith("--o-footer-"):
            continue
        if name not in o_dark:
            problems.append(f"{CSS_SOURCE} defines {name}, which isn't a token in {ORISOD_CSS} (name a footer-only value --o-footer-...)")
        elif value != o_dark[name]:
            problems.append(f"{CSS_SOURCE}: {name} is {value} in dark theme, but {ORISOD_CSS} has {o_dark[name]}")
        elif name not in f_light and o_light[name] != value:
            problems.append(f"{CSS_SOURCE}: {name} isn't redefined for light theme, where {ORISOD_CSS} has {o_light[name]}")
    for name, value in sorted(f_light.items()):
        if name.startswith("--o-footer-"):
            continue
        if name not in o_light:
            problems.append(f"{CSS_SOURCE} defines {name} for light theme, which isn't a token in {ORISOD_CSS}")
        elif value != o_light[name]:
            problems.append(f"{CSS_SOURCE}: {name} is {value} in light theme, but {ORISOD_CSS} has {o_light[name]}")
        if name not in f_dark:
            problems.append(f"{CSS_SOURCE}: {name} is defined for light theme only")
    for name in sorted({m.group(1) for m in TOKEN_USE.finditer(footer_css)} - set(f_dark)):
        problems.append(f"{CSS_SOURCE} uses var({name}) without defining it in .o-footer (the footer carries its own tokens)")
    return problems


class Source:
    """Everything the regions are made from, read once."""

    def __init__(self, root, switch_enabled=None):
        self.problems = []
        self.switch_enabled = SWITCH_ENABLED if switch_enabled is None else switch_enabled
        raw_css = lf(read(root / CSS_SOURCE)).rstrip("\n") + "\n"
        if STYLE_CLOSE.search(raw_css):
            self.problems.append(f"{CSS_SOURCE} contains a </style> tag, which would end the <style> element of every page it's copied into")
        if any(m in raw_css for _, a, b in REGIONS for m in (a, b)):
            self.problems.append(f"{CSS_SOURCE} contains a region marker itself")
        self.css = strip_css(raw_css)
        raw_js = lf(read(root / JS_SOURCE)).rstrip("\n") + "\n"
        if SCRIPT_CLOSE.search(raw_js) or "<!--" in raw_js:
            self.problems.append(f"{JS_SOURCE} contains </script> or <!--, which would break the <script> element it's copied into")
        if any(m in raw_js for _, a, b in REGIONS for m in (a, b)):
            self.problems.append(f"{JS_SOURCE} contains a region marker itself")
        if re.search(r"[^\s]\s*//|/\*", strip_js(raw_js)):
            self.problems.append(f"{JS_SOURCE} has a comment after code or a /* */ comment; only whole-line // comments "
                                 "are stripped from the copies, so put comments on their own line")
        if f'"{STRIP_KEY}"' not in raw_js:
            self.problems.append(f"{JS_SOURCE} doesn't use the storage key \"{STRIP_KEY}\" (STRIP_KEY), which the @prepaint script reads")
        self.js = strip_js(raw_js)
        try:
            self.problems += token_problems(self.css, lf(read(root / ORISOD_CSS)))
        except OSError:
            self.problems.append(f"{ORISOD_CSS} is missing, so the footer's tokens can't be checked against it")
        template = lf(read(root / TEMPLATE))
        parts = SECTION.split(template)
        self.sections = {parts[i]: parts[i + 1].rstrip("\n") for i in range(1, len(parts) - 1, 2)}
        for name in ("footer", "lang-en", "lang-es", "prepaint", "head"):
            if name not in self.sections:
                self.problems.append(f"{TEMPLATE} has no @{name} section")
        self.icons, self.lucide_version = {}, ""
        try:
            lib = [x for x in json.loads(read(root / MANIFEST))["libraries"] if x["name"] == ICON_LIBRARY]
            self.lucide_version = lib[0]["version"] if len(lib) == 1 else ""
        except (OSError, ValueError, KeyError):
            pass
        if not self.lucide_version:
            self.problems.append(f"{MANIFEST} has no single \"{ICON_LIBRARY}\" library, so the footer icons can't be written")
        for name in sorted({m.group(1) for s in self.sections.values() for m in ICON.finditer(s)}):
            path = root / f"assets/vendor/{ICON_LIBRARY}/{self.lucide_version}/icons/{name}.svg"
            try:
                self.icons[name] = inline_svg(read(path))
            except OSError:
                self.problems.append(f"{TEMPLATE} uses the icon {name}, but {path.relative_to(root).as_posix()} isn't vendored")
            except ValueError as e:
                self.problems.append(f"{path.relative_to(root).as_posix()}: {e}")
        data = json.loads(read(root / STRINGS))
        self.strings = {k: data.get(k, {}) for k in ("en", "es")}
        if set(data) - {"en", "es", "provisional", "audited"} or set(self.strings["en"]) != set(self.strings["es"]) or not self.strings["en"]:
            missing = sorted(set(self.strings["en"]) ^ set(self.strings["es"]))
            self.problems.append(f"{STRINGS} must hold the same keys for en and es (and only en, es, provisional and audited)"
                                 + (f"; differing: {', '.join(missing)}" if missing else ""))
        # "audited": the day the text reviewer approved the strings (YYYY-MM-DD); "provisional": keys still waiting for an audit.
        if "audited" in data and not (isinstance(data["audited"], str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", data["audited"])):
            self.problems.append(f"{STRINGS}: audited must be a date written as YYYY-MM-DD")
        stale = sorted(set(data.get("provisional", [])) - set(self.strings["en"]))
        if stale:
            self.problems.append(f"{STRINGS}: provisional lists keys that don't exist: {', '.join(stale)}")
        if not self.problems:
            try:
                for rel in ("index.html", "es/index.html", *TRANSLATED_FOOTER_PAGES):
                    self.region("html", rel)
            except KeyError as e:
                self.problems.append(str(e.args[0]))

    def fill(self, name, values):
        def sub(m):
            if m.group(1) not in values:
                raise KeyError(f"{TEMPLATE} @{name}: no value for {{{{{m.group(1)}}}}}")
            return values[m.group(1)]
        section = ICON.sub(lambda m: self.icon(m.group(1), m.group(2)), self.sections[name])
        return PLACEHOLDER.sub(sub, section)

    def icon(self, name, cls):
        svg = self.icons.get(name, "<svg></svg>")
        return svg.replace("<svg ", f'<svg class="{cls}" ', 1) if cls else svg

    def footer(self, rel, lang=None):
        """The generated <footer> (LF) for a page, in its own language or in `lang` (the 404's translated copy)."""
        key = page_key(rel)
        lang = lang or lang_of(rel)
        t = self.strings[lang]
        other = "en" if lang == "es" else "es"
        if rel in TRANSLATED_FOOTER_PAGES:
            other_url = url_of("index.html", other)  # no counterpart: the other language's homepage
        else:
            other_url = PAGE_SETTINGS.get(key, {}).get("other_url") or url_of(key, other)
        u = lambda k: url_of(k, lang)  # noqa: E731
        values = {**t, "lucide_version": self.lucide_version, "home_url": u("index.html"), "tools_url": u("tools/index.html"),
                  "blog_url": u("blog/index.html"), "faq_url": u("faq/index.html"), "site_map_url": u("site-map/index.html"),
                  "about_url": u("about/index.html"), "contact_url": u("contact/index.html"),
                  "privacy_url": u("privacy/index.html"), "support_url": u("support/index.html"), "source_url": SOURCE_CODE_URL}
        values["lang_links"] = self.fill("lang-" + lang, {**t, "other_url": other_url})
        return self.fill("footer", values) + "\n"

    def region(self, kind, rel):
        if kind == "css":
            return self.css
        if kind == "js":
            return f"<script>\n{self.js}</script>\n" if self.switch_enabled else ""
        if kind == "head":
            return self.fill("head", {"strip_key": STRIP_KEY}) + "\n" if self.switch_enabled else ""
        out = self.footer(rel)
        lang = TRANSLATED_FOOTER_PAGES.get(rel)
        if lang:
            body = self.footer(rel, lang).rstrip("\n")
            out += f'<template id="{TEMPLATE_ID.format(lang=lang)}">\n{body}\n</template>\n'
        if self.switch_enabled:
            out += self.fill("prepaint", {"strip_key": STRIP_KEY}) + "\n"
        return out


def find_regions(text):
    """{kind: (content_start, content_end, marker_start, marker_end)} and problems; empty dict when there are no markers."""
    found, problems = {}, []
    for kind, start, end in REGIONS:
        a, b = text.count(start), text.count(end)
        if not a and not b:
            continue
        if a != 1 or b != 1:
            problems.append(f"has {a} site-footer {kind} start marker(s) and {b} end marker(s); it needs exactly one of each")
            continue
        s, e = text.index(start), text.index(end)
        if e < s:
            problems.append(f"has its site-footer {kind} end marker before its start marker")
            continue
        content = s + len(start)
        content += 2 if text.startswith("\r\n", content) else 1 if text.startswith("\n", content) else 0
        found[kind] = (content, e, s, e + len(end))
    if found and set(found) != {"css", "head", "html", "js"} and not problems:
        problems.append(f"has only the {', '.join(sorted(found))} site-footer region(s); a page needs all four (css, head, html, js)")
    if "css" in found:
        s = found["css"][0]
        opens = [m for m in STYLE_OPEN.finditer(text) if m.end() <= s]
        close = STYLE_CLOSE.search(text, opens[-1].end()) if opens else None
        if not opens or not close or close.start() < found["css"][1]:
            problems.append("has its site-footer.css region outside a single <style> element")
    for kind, label in (("head", "site-footer.head"), ("html", "site-footer"), ("js", "site-footer.js")):
        if kind not in found:
            continue
        s = found[kind][2]
        for opener, closer, tag in ((STYLE_OPEN, STYLE_CLOSE, "<style>"), (SCRIPT_OPEN, SCRIPT_CLOSE, "<script>")):
            last = [m for m in opener.finditer(text) if m.end() <= s]
            c = closer.search(text, last[-1].end()) if last else None
            if c and c.start() >= s:
                problems.append(f"has its {label} region inside a {tag} element")
    return (found if not problems else {}), problems


# What may follow the footer: scripts, comments, and a fixed dialog hidden until opened (Calendar generator's
# <div class="modal-overlay">, display:none until a script adds .active), which takes no place in the page.
AFTER_FOOTER = re.compile(r"\s*(?:<script\b[^>]*>.*?</script\s*>|<!--.*?-->"
                          r"|<div class=\"modal-overlay\"[^>]*>.*?</div>\s*(?=<script\b|<!--|</body>))\s*", re.S | re.I)


def page_problems(text, rel, found, source):
    """The structural rules for a page carrying the footer (its regions found and well formed)."""
    problems = []
    t = lf(text)
    hs, he = found["html"][2], found["html"][3]
    region, before, after = lf(text[hs:he]), lf(text[:hs]), lf(text[he:])
    # one footer, ours: no old footer, no second footer
    translated = TRANSLATED_FOOTER_PAGES.get(rel)
    if before.count("<footer") + after.count("<footer") or region.count("<footer") != (2 if translated else 1):
        problems.append("has a <footer> outside the generated region (an old footer or a second footer); a page has one footer, the generated one")
    if OLD_CLASS.search(t):
        problems.append("still has old footer markup (class site-footer or footer-*)")
    for m in STYLE_OPEN.finditer(t):
        close = STYLE_CLOSE.search(t, m.end())
        if close and OLD_SELECTOR.search(t[m.end():close.start()]):
            problems.append("has .site-footer or .footer-* selectors in its CSS (the old footer's styles); --add removes them")
            break
    # outside <main>, right after it
    mains = before.count("</main>")
    if "<main" in after or mains != 1:
        problems.append("has its footer inside <main>; it goes right after </main>")
    elif not re.search(r"</main>\s*$", before):
        problems.append("doesn't have its footer region right after </main>")
    # nothing visible after it: only scripts and comments until </body>
    rest = after
    pos = 0
    while True:
        m = AFTER_FOOTER.match(rest, pos)
        if not m or m.end() == pos:
            break
        pos = m.end()
    if not re.match(r"\s*</body>\s*</html>\s*$", rest[pos:], re.I):
        problems.append("has visible content after its footer (only scripts and comments may follow it); the footer must be the last visible element")
    # the script region: right after the site-nav.js region, so it runs after every page script that comes before it
    # (on the 404 page, after the script that swaps the Spanish footer in)
    js_start = found["js"][2]
    if not re.search(re.escape(NAV_JS_END) + r"\s*$", text[:js_start]):
        problems.append("doesn't have its site-footer.js region right after the site-nav.js region")
    # the head region: in <head>, right after the theme script, so the strip is collapsed before the first frame
    pre = lf(text[:found["head"][2]])
    m = THEME_SCRIPT.search(pre)
    if not m or m.end() != len(pre) or not len(pre) < t.find("</head>"):
        problems.append("doesn't have its site-footer.head region in <head> right after the theme script (the first <script> in <head>)")
    # <meta charset>: browsers only look for it in the first 1024 bytes, and the head region sits before it
    margin = charset_margin(text)
    if margin is None:
        problems.append('has no <meta charset="utf-8"> in <head>')
    elif margin < 0:
        problems.append(f'has its <meta charset="utf-8"> ending {-margin} byte(s) past the first {CHARSET_LIMIT} bytes, '
                        "where browsers stop looking for it; move it up or shorten what comes before it")
    # language links
    lang = lang_of(rel)
    if translated:
        return problems + translated_problems(rel, region, before + lf(text[he:js_start]), translated)
    alternates = dict(ALTERNATE.findall(t))
    links = LANG_LINK.findall(region)
    for href, l1, l2 in links:
        if l1 != l2:
            problems.append(f"has a language link whose lang ({l1}) and hreflang ({l2}) differ")
        elif l1 == lang:
            problems.append(f"has the current language ({lang}) as a link; it must be plain text with aria-current=\"true\"")
        elif alternates.get(l1) != href:
            problems.append(f"has a language link to {href}, but its hreflang=\"{l1}\" counterpart is {alternates.get(l1, 'missing')}")
    if f'class="o-footer-lang-current" lang="{lang}" aria-current="true"' not in region:
        problems.append(f"doesn't mark its own language ({lang}) as plain text with aria-current=\"true\"")
    if not any(l1 != lang for _, l1, _ in links):
        problems.append("has no link to its other language")
    return problems


def translated_problems(rel, region, outside, lang):
    """The 404's footer: English, with the Spanish copy in its <template>, swapped in by the page's own script."""
    problems = []
    tid = TEMPLATE_ID.format(lang=lang)
    m = re.search(r'<template id="' + re.escape(tid) + r'">(.*?)</template>', region, re.S)
    main_footer = region[:m.start()] if m else region
    copies = (("en", main_footer, url_of("index.html", "es")), (lang, m.group(1) if m else "", url_of("index.html", "en")))
    if not m:
        problems.append(f'has no <template id="{tid}"> holding its {lang} footer')
    for cur, part, other_href in copies:
        if not part:
            continue
        other = "en" if cur == "es" else "es"
        if f'class="o-footer-lang-current" lang="{cur}" aria-current="true"' not in part:
            problems.append(f"its {cur} footer doesn't mark {cur} as the current language (plain text with aria-current, not as a link)")
        if f'<a href="{other_href}" lang="{other}" hreflang="{other}">' not in part:
            problems.append(f"its {cur} footer has no language link to the {other} homepage ({other_href})")
    scripts = re.findall(r"<script\b[^>]*>(.*?)</script\s*>", outside, re.S | re.I)
    if not any(re.search(r"getElementById\(\s*['\"]" + re.escape(tid) + r"['\"]\s*\)", s) for s in scripts):
        problems.append(f"has a {lang} footer in <template id=\"{tid}\"> but no script before its site-footer.js region "
                        f"that swaps it in (document.getElementById('{tid}'))")
    return problems


def add_head_region(text):
    """(text, problem): a page that carries the footer but not its head region yet gets the empty head region right
    after its theme script (the region is then filled like the others); any other page is returned as it is."""
    if HEAD_START in text or HEAD_END in text or not any(m in text for m in (CSS_START, HTML_START, JS_START)):
        return text, None
    m = THEME_SCRIPT.search(text)
    if not m:
        return text, "has no theme script at the start of <head>, so there is nowhere to put the site-footer.head region"
    nl = newline_of(text)
    return text[:m.end()] + HEAD_START + nl + HEAD_END + nl + text[m.end():], None


def sync_text(text, rel, source):
    """(new text or None when in sync, problems, carries regions)."""
    original = text
    text, problem = add_head_region(text)
    if problem:
        return None, [problem], True
    found, problems = find_regions(text)
    if problems:
        return None, problems, True
    if not found:
        return None, [], False
    nl = newline_of(text)
    out, changed = text, text != original
    for kind, (s, e, _, _) in sorted(found.items(), key=lambda kv: -kv[1][0]):  # from the end, so offsets stay valid
        want = source.region(kind, rel)
        if lf(out[s:e]) != want:
            out = out[:s] + want.replace("\n", nl) + out[e:]
            changed = True
    # The page rules apply to the page as it is once in sync (a stale region is reported as out of date anyway),
    # except the language links, which are read from the page's own copy too, so a hand edit there is named.
    synced, _ = find_regions(out)
    problems += page_problems(out, rel, synced, source)
    if changed:
        problems += [p for p in page_problems(text, rel, found, source)
                     if ("language link" in p or "as a link" in p) and p not in problems]
    return (out if changed else None), problems, True


def old_css_lines(lines):
    """Indexes of the old footer CSS lines (in <style> elements) and their normalized text, for a list of LF lines."""
    picked, rules, in_style = [], [], False
    i = 0
    while i < len(lines):
        line = lines[i]
        if STYLE_OPEN.search(line) and not STYLE_CLOSE.search(line[STYLE_OPEN.search(line).end():]):
            in_style = True
        elif STYLE_CLOSE.search(line):
            in_style = False
        if in_style and OLD_SELECTOR.search(line):
            start = i
            if line.rstrip().endswith("{"):
                while i + 1 < len(lines) and not lines[i].strip().startswith("}"):
                    i += 1
            picked.extend(range(start, i + 1))
            rules.append("".join(x.strip() for x in lines[start:i + 1]))
        elif (in_style and rules and line.strip().startswith("/*") and line.strip().endswith("*/") and "footer" in line
              and i + 1 < len(lines) and OLD_SELECTOR.search(lines[i + 1])):
            picked.append(i)  # the 404's comment between two old rules
            rules.append(line.strip())
        i += 1
    return picked, "\n".join(rules) + "\n"


def adopt(text, rel):
    """Delete a page's known old footer and its CSS, and put the two empty regions in. (new text or None, problem or None)."""
    nl = newline_of(text)
    t = lf(text)
    if CSS_START in t or HTML_START in t or JS_START in t:
        return None, "already carries the generated footer"
    # 1. the old footer: one <footer class="site-footer"> block, inside <main>
    fm = list(OLD_FOOTER.finditer(t))
    if len(fm) != 1:
        return None, f"has {len(fm)} <footer class=\"site-footer\"> blocks; --add expects exactly one"
    block = fm[0].group(0).lstrip(" \t")
    tag = OLD_TAGLINE.findall(block)
    if len(tag) != 1 or sha(tag[0][1]) not in OLD_TAGLINE_SHA256:
        return None, "has an old footer whose tagline isn't a known one (OLD_TAGLINE_SHA256); migrate it by hand"
    if sha(OLD_TAGLINE.sub(lambda m: m.group(1) + "@TAGLINE@" + m.group(3), block)) not in OLD_FOOTER_SHA256:
        return None, "has an old footer that isn't a known copy (OLD_FOOTER_SHA256); migrate it by hand"
    main_open, main_close = t.find("<main"), t.find("</main>")
    if t.count("</main>") != 1 or not (0 <= main_open < fm[0].start() and fm[0].end() <= main_close):
        return None, "has its old footer outside <main> (or not exactly one <main>)"
    # 2. the old footer CSS lines
    lines = t.split("\n")
    picked, normalized = old_css_lines(lines)
    if not picked:
        return None, "has no old footer CSS (.site-footer / .footer-* rules)"
    if sha(normalized) not in OLD_CSS_SHA256:
        return None, "has old footer CSS that isn't a known copy (OLD_CSS_SHA256); migrate it by hand"
    # 3. the CSS region goes at the end of the <style> holding the nav's CSS region
    n = t.find(NAV_CSS_END)
    close = STYLE_CLOSE.search(t, n) if n >= 0 else None
    if not close:
        return None, "has no site-nav.css region, so there is no <style> to put the footer CSS in"
    # 4. the script region goes right after the site-nav.js region
    nav_js = t.find(NAV_JS_END + "\n")
    if nav_js < 0:
        return None, "has no site-nav.js region, so there is nowhere to put the footer script"
    # line offsets of the CSS lines to drop
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line) + 1)
    pieces = [(starts[i], starts[i + 1], "") for i in picked]
    pieces += [(close.start(), close.start(), CSS_START + "\n" + CSS_END + "\n"),
               (fm[0].start(), fm[0].end(), ""),
               (main_close + len("</main>\n"), main_close + len("</main>\n"), HTML_START + "\n" + HTML_END + "\n"),
               (nav_js + len(NAV_JS_END + "\n"), nav_js + len(NAV_JS_END + "\n"), JS_START + "\n" + JS_END + "\n")]
    if not t.startswith("</main>\n", main_close):
        return None, "has no line break after </main>"
    for s, e, repl in sorted(pieces, key=lambda x: (x[0], x[1]), reverse=True):
        t = t[:s] + repl + t[e:]
    return t.replace("\n", nl), None


def run(root, write_changes=False, check=False, add=(), switch_enabled=None):
    """Returns (exit code, report lines)."""
    lines = []
    source = Source(root, switch_enabled)
    problems = list(source.problems)
    if problems:
        return 1, [f"  - {p}" for p in problems]
    texts = {}
    for rel in add:
        new, problem = adopt(read(root / rel), rel)
        if problem:
            problems.append(f"{rel}: {problem}")
            continue
        texts[rel] = new
        lines.append(f"  {'adopted' if write_changes else 'would adopt'}: {rel}")
    adopting, changed, smallest = 0, [], None
    for rel in pages(root):
        text = texts.get(rel) or read(root / rel)
        new, page_probs, carries = sync_text(text, rel, source)
        if not carries:
            page_probs = page_probs + ["has no generated footer; every page carries it (run: python scripts/sync_footer.py --write --add " + rel + ")"]
        problems += [f"{rel}: {p}" for p in page_probs]
        if page_probs or not carries:
            continue
        adopting += 1
        margin = charset_margin(new if new is not None else text)
        if smallest is None or margin < smallest[0]:
            smallest = (margin, rel)
        if new is not None or rel in texts:
            changed.append(rel)
            if write_changes:
                write(root / rel, new if new is not None else text)
    for rel in changed:
        lines.append(f"  {'synced' if write_changes else 'out of date'}: {rel}")
    for p in problems:
        lines.append(f"  - {p}")
    lines.append(f"{adopting} page(s) carry the generated footer: {adopting - len(changed)} in sync, "
                 f"{len(changed)} {'rewritten' if write_changes else 'out of date'}; {len(problems)} problem(s)"
                 + (f"; <meta charset> ends within the first {CHARSET_LIMIT} bytes, smallest margin {smallest[0]} bytes "
                    f"({smallest[1]})" if smallest and not problems else ""))
    if problems:
        return 1, lines
    if check and changed:
        lines.append("Run: python scripts/sync_footer.py --write")
        return 1, lines
    if not write_changes and not check:
        lines.append("Dry run: nothing written." + (" Run again with --write to apply." if changed else ""))
    return 0, lines


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="rewrite out-of-date regions (and adopt the --add pages)")
    mode.add_argument("--check", action="store_true", help="exit 1 if any region differs from the source or a rule fails")
    ap.add_argument("--add", nargs="+", default=(), metavar="PAGE", help="adopt these pages: replace their known old footer (with --write, or as a dry run)")
    ap.add_argument("--root", default=str(REPO_ROOT), help="site root (default: this repo)")
    args = ap.parse_args()
    if args.check and args.add:
        ap.error("--add can't be combined with --check")
    sys.stdout.reconfigure(encoding="utf-8")
    code, lines = run(Path(args.root), write_changes=args.write, check=args.check, add=tuple(args.add))
    print("\n".join(lines))
    return code


if __name__ == "__main__":
    sys.exit(main())
