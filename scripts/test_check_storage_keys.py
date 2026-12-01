#!/usr/bin/env python3
"""Negative tests for check_storage_keys.py (every localStorage key the site's own code uses is named in both privacy pages).

Builds a small site in a temporary folder from this checkout's two privacy pages, the homepage (theme script, the
footer's @prepaint script and its site-footer.js region), the WhatsApp link generator (its orisod-wa-country
constant), GoatCounter's count.js (skipgc) and the footer's source, checks it passes (and that the real tree does),
then breaks it one way per rule and checks each fails with the expected message. Run after changing the check:

  python scripts/test_check_storage_keys.py   (CI: check-analytics)
"""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
CHECK = HERE / "check_storage_keys.py"
COPIED = ("privacy/index.html", "es/privacy/index.html", "index.html", "whatsapp-link-generator/index.html",
          "assets/goatcounter/count.js", "assets/footer/site-footer.js")
NEW_KEY = "orisod-new-key"


def page(script):
    return f"<!doctype html><html><head><title>t</title></head><body><main>t</main><script>{script}</script></body></html>\n"


def add_to(rel, before, after):
    def f(text):
        assert text.count(before) == 1, f"{rel}: {before!r} found {text.count(before)} times"
        return text.replace(before, after)
    return f


EN_COOKIES = "under the name orisod-theme"
ES_COOKIES = "con el nombre orisod-theme"
# (name, {file: text or function of the copied text or None to delete}, expected substring or None for a pass)
CASES = [
    ("the copied pages, count.js and the footer source", {}, None),
    ("a page script writing a new key the policy doesn't name", {"new/index.html": page(f"localStorage.setItem('{NEW_KEY}', '1');")},
     f"the localStorage key {NEW_KEY} (used in new/index.html) isn't named in privacy/index.html or es/privacy/index.html"),
    ("the new key named in the English policy only", {
        "new/index.html": page(f"localStorage.setItem('{NEW_KEY}', '1');"),
        "privacy/index.html": add_to("privacy/index.html", EN_COOKIES, f"{EN_COOKIES} (and {NEW_KEY})")},
     f"the localStorage key {NEW_KEY} (used in new/index.html) isn't named in es/privacy/index.html;"),
    ("the new key named in both policies", {
        "new/index.html": page(f"localStorage.setItem('{NEW_KEY}', '1');"),
        "privacy/index.html": add_to("privacy/index.html", EN_COOKIES, f"{EN_COOKIES} (and {NEW_KEY})"),
        "es/privacy/index.html": add_to("es/privacy/index.html", ES_COOKIES, f"{ES_COOKIES} (y {NEW_KEY})")}, None),
    ("the new key only in a script of the policy pages, not their text", {
        "new/index.html": page(f"localStorage.setItem('{NEW_KEY}', '1');"),
        "privacy/index.html": add_to("privacy/index.html", "</body>", f"<script>var k = '{NEW_KEY}';</script></body>"),
        "es/privacy/index.html": add_to("es/privacy/index.html", "</body>", f"<script>var k = '{NEW_KEY}';</script></body>")},
     f"the localStorage key {NEW_KEY}"),
    ("a new key through a constant", {"new/index.html": page(f'const KEY = "{NEW_KEY}"; localStorage.getItem(KEY);')},
     f"the localStorage key {NEW_KEY}"),
    ("a new key through another storage variable", {"new/index.html": page(f'var st = window.localStorage; st.removeItem("{NEW_KEY}");')},
     f"the localStorage key {NEW_KEY}"),
    ("a new key in the site's own JS", {"assets/js/extra.js": f"try {{ localStorage.setItem(\"{NEW_KEY}\", 'x'); }} catch (e) {{}}\n"},
     f"the localStorage key {NEW_KEY} (used in assets/js/extra.js)"),
    ("a key from a name declared twice", {"new/index.html": page('let K = "a"; let K = "b"; localStorage.getItem(K);')},
     "getItem(K): the key K isn't declared exactly once in this script as a plain string"),
    ("a key from a variable", {"new/index.html": page("localStorage.setItem(location.hash, 1);")},
     "setItem(location.hash): can't read the key"),
    ("a key in a template literal", {"new/index.html": page("localStorage.setItem(`orisod-${1}`, 1);")},
     "can't read the key"),
    ("localStorage used as an object", {"new/index.html": page("localStorage['orisod-theme'] = 'dark';")},
     "uses localStorage in a way this check can't follow"),
    ("localStorage.clear()", {"new/index.html": page("localStorage.clear();")},
     "uses localStorage in a way this check can't follow"),
    ("sessionStorage", {"new/index.html": page("sessionStorage.setItem('x', 1);")},
     "new/index.html: uses sessionStorage"),
    ("a cookie", {"new/index.html": page("document.cookie = 'x=1';")},
     "new/index.html: uses document.cookie"),
    ("IndexedDB in the site's own code", {"new/index.html": page("indexedDB.open('x');")},
     "new/index.html: uses indexedDB"),
    ("skipgc used outside count.js", {"new/index.html": page("localStorage.getItem('skipgc');")},
     "the key skipgc is an exception only in assets/goatcounter/count.js"),
    ("the skipgc exception no longer used", {"assets/goatcounter/count.js": lambda t: t.replace("skipgc", "skip-gc-x")},
     "the localStorage key skip-gc-x"),
    ("count.js gone (the exception left behind)", {"assets/goatcounter/count.js": None},
     "EXCEPTIONS lists skipgc for assets/goatcounter/count.js, but no site code uses it any more"),
    ("a privacy page missing", {"es/privacy/index.html": None},
     "es/privacy/index.html is missing"),
    ("sessionStorage and a new key only in comments", {"new/index.html": page(f"// sessionStorage, {NEW_KEY}\n/* localStorage.setItem('{NEW_KEY}') */ var a = 1;")}, None),
    ("a library in assets/vendor with keys of its own", {"assets/vendor/lib/1.0/lib.js": f"localStorage.setItem('{NEW_KEY}', 1); sessionStorage.clear();\n"}, None),
]


def build(root, changes):
    for rel in COPIED:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO / rel, root / rel)
    for rel, value in changes.items():
        path = root / rel
        if value is None:
            path.unlink()
            continue
        text = value(path.read_bytes().decode("utf-8")) if callable(value) else value
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))


def run(root):
    r = subprocess.run([sys.executable, str(CHECK), "--root", str(root)], capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    failures = 0
    code, out = run(REPO)
    good = code == 0 and "orisod-footer-strip, orisod-theme, orisod-wa-country" in out
    print(("  PASS  " if good else "  FAIL  ") + "the real tree (3 keys, each named in both privacy pages)")
    if not good:
        failures += 1
        print("    " + out.replace("\n", "\n    "))
    with tempfile.TemporaryDirectory() as tmpdir:
        for i, (name, changes, expect) in enumerate(CASES):
            root = Path(tmpdir) / f"case{i}"
            root.mkdir()
            build(root, changes)
            code, out = run(root)
            good = (code == 0) if expect is None else (code == 1 and expect in out)
            print(("  PASS  " if good else "  FAIL  ") + name + ("" if expect is None else ": check_storage_keys failed"))
            if not good:
                failures += 1
                print("    expected " + ("a pass" if expect is None else repr(expect)) + f", got exit {code}:")
                print("    " + out.replace("\n", "\n    "))
    total = len(CASES) + 1
    print(f"{total - failures} of {total} storage key checks passed." if not failures else f"{failures} storage key test(s) failed.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
