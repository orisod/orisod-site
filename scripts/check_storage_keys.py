#!/usr/bin/env python3
"""Fail if the site's own code uses a localStorage key that the privacy policy doesn't name.

The privacy policy (/privacy/ and /es/privacy/, "Cookies" section) names every localStorage key the site writes, so a
new key needs a sentence there in both languages. This check (CI: check-analytics) reads:

  - every page's inline <script>s (the pages sync_nav.py lists: index.html files and 404.html)
  - the site's own JavaScript: assets/**/*.js outside assets/vendor (the generated regions' sources included)

In every script that mentions localStorage it finds each .getItem( / .setItem( / .removeItem( call (on localStorage
or on a variable holding it, like the footer's storage()) and reads its key: a string literal, or a name declared once
in the same script as a string (const/let/var NAME = "key"). It fails on:

  - a key that isn't written in the visible text of BOTH privacy pages (scripts and styles aside)
  - a key it can't read (built from a variable, a template literal, a name declared twice or not as a string)
  - localStorage used any other way (localStorage[...], localStorage.key, .clear(), .length, a property set), which
    it couldn't follow
  - sessionStorage, document.cookie or indexedDB in the site's own code: the policy says the site sets no cookies and
    names only localStorage keys, so any of these needs a policy change (and this check extended) first
  - an EXCEPTIONS key used outside its one allowed file, or no longer used at all

EXCEPTIONS (by design, not in the policy): skipgc, GoatCounter's owner opt-out in assets/goatcounter/count.js (opening
any page with #toggle-goatcounter stops counting the owner's own visits in that browser), documented in CLAUDE.md.

Not covered, and why: libraries in assets/vendor are their own code and aren't read (one of them, Tesseract, keeps
OCR PDF's language data in the browser's IndexedDB after first use; the policy doesn't mention that yet, an open item
for the owner, not something this check decides). Keys written by the browser itself aren't the site's.

    python scripts/check_storage_keys.py [--root DIR]
"""

import argparse
import html
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_nav import REPO_ROOT, pages, read  # noqa: E402

PRIVACY_PAGES = ("privacy/index.html", "es/privacy/index.html")
EXCEPTIONS = {
    "skipgc": ("assets/goatcounter/count.js",
               "GoatCounter's owner opt-out (#toggle-goatcounter), documented in CLAUDE.md only, by design"),
}
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script\s*>", re.S | re.I)
CALL = re.compile(r"\.(getItem|setItem|removeItem)\(\s*([^,)]*?)\s*[,)]")
STRING = re.compile(r"""^(['"])([^'"\\]+)\1$""")
NAME = re.compile(r"^[A-Za-z_$][\w$]*$")
OTHER_USE = re.compile(r"\blocalStorage\s*\[|\blocalStorage\s*\.\s*(?!getItem\b|setItem\b|removeItem\b)[A-Za-z_$]")
OTHER_STORAGE = re.compile(r"\bsessionStorage\b|\bdocument\s*\.\s*cookie\b|\bindexedDB\b")


def scripts_of(root):
    """(where, script text) for every inline page script and every site JS file outside assets/vendor."""
    for rel in pages(root):
        for m in SCRIPT.finditer(read(root / rel)):
            if "src=" not in m.group(1) and m.group(2).strip():
                yield rel, m.group(2)
    for f in sorted((root / "assets").rglob("*.js")):
        rel = f.relative_to(root).as_posix()
        if not rel.startswith("assets/vendor/"):
            yield rel, read(f)


def code_of(script):
    """The script without its comments (/* */ blocks, and // comments at the start of a line or after a space, so a
    URL's // in a string stays), so a comment that names sessionStorage or a key isn't read as code."""
    script = re.sub(r"/\*.*?\*/", " ", script, flags=re.S)
    return re.sub(r"(^|\s)//[^\n]*", r"\1", script)


def visible_text(page_html):
    t = re.sub(r"<(script|style|template)\b.*?</\1\s*>", " ", page_html, flags=re.S | re.I)
    return html.unescape(re.sub(r"<[^>]+>", " ", t))


def keys_in(script):
    """(keys, problems) for one script that mentions localStorage."""
    keys, problems = set(), []
    for m in CALL.finditer(script):
        arg = m.group(2).strip()
        s = STRING.match(arg)
        if s:
            keys.add(s.group(2))
            continue
        if NAME.match(arg):
            decl = re.findall(r"\b(?:const|let|var)\s+" + re.escape(arg) + r"\s*=\s*([^;,\n]+)", script)
            vals = [STRING.match(d.strip()) for d in decl]
            if len(decl) == 1 and vals[0]:
                keys.add(vals[0].group(2))
                continue
            problems.append(f"{m.group(1)}({arg}): the key {arg} isn't declared exactly once in this script as a plain string")
            continue
        problems.append(f"{m.group(1)}({arg}): can't read the key (use a string literal or a name declared once as a string)")
    for m in OTHER_USE.finditer(script):
        problems.append(f"uses localStorage in a way this check can't follow ({script[m.start():m.end() + 12].strip()}...)")
    return keys, problems


def run(root):
    """(exit code, report lines)."""
    root = Path(root)
    problems, used = [], {}
    for where, script in scripts_of(root):
        script = code_of(script)
        if OTHER_STORAGE.search(script):
            m = OTHER_STORAGE.search(script)
            problems.append(f"{where}: uses {m.group(0)}; the privacy policy names only localStorage keys and says the site sets no cookies")
        if "localStorage" not in script:
            continue
        keys, probs = keys_in(script)
        problems += [f"{where}: {p}" for p in probs]
        for k in keys:
            used.setdefault(k, set()).add(where)
    texts = {}
    for rel in PRIVACY_PAGES:
        try:
            texts[rel] = visible_text(read(root / rel))
        except OSError:
            problems.append(f"{rel} is missing, so no key can be checked against it")
    for key, wheres in sorted(used.items()):
        if key in EXCEPTIONS:
            allowed, why = EXCEPTIONS[key]
            elsewhere = sorted(w for w in wheres if w != allowed)
            if elsewhere:
                problems.append(f"the key {key} is an exception only in {allowed} ({why}), but {', '.join(elsewhere)} uses it too")
            continue
        missing = [rel for rel in PRIVACY_PAGES if rel in texts and key not in texts[rel]]
        if missing:
            problems.append(f"the localStorage key {key} (used in {', '.join(sorted(wheres)[:3])}{' and more' if len(wheres) > 3 else ''}) "
                            f"isn't named in {' or '.join(missing)}; add a sentence about it to the privacy policy in both languages")
    for key, (allowed, _) in EXCEPTIONS.items():
        if key not in used:
            problems.append(f"EXCEPTIONS lists {key} for {allowed}, but no site code uses it any more; remove the exception")
    named = sorted(k for k in used if k not in EXCEPTIONS)
    if problems:
        return 1, [f"  - {p}" for p in problems]
    return 0, [f"OK: the site's own code uses {len(named)} localStorage key(s) ({', '.join(named)}), each named in "
               f"/privacy/ and /es/privacy/; {len(EXCEPTIONS)} exception(s) by design ({', '.join(EXCEPTIONS)}); "
               f"no sessionStorage, cookies or IndexedDB in the site's own code (assets/vendor not read)."]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=str(REPO_ROOT), help="site root (default: this repo)")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    code, lines = run(args.root)
    if code:
        print("localStorage keys not covered by the privacy policy:")
    print("\n".join(lines))
    return code


if __name__ == "__main__":
    sys.exit(main())
