"""Prove that sync_format.py and check_format.py fail on every kind of problem they're meant to catch (CI: check-filename).

Works on a small copy of the site in a temporary folder: assets/format/ and the pages pages.json lists. Each case breaks
the copy one way and checks the exit code and the message.

    python scripts/test_check_format.py
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = "assets/format/"
PAGES = json.loads((ROOT / SRC / "pages.json").read_text(encoding="utf-8"))["pages"]
MENU = next(p for p, e in PAGES.items() if e["menu"])
PLAIN = next(p for p, e in PAGES.items() if e["role"] == "editor" and not e["menu"])
failures = []


def run(root, script, *args):
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / script), "--root", str(root), *args],
                       capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def edit(root, rel, old, new):
    path = root / rel
    data = path.read_bytes()
    o, n = old.encode("utf-8"), new.encode("utf-8")
    assert o in data, f"{rel} has no {old!r}"
    path.write_bytes(data.replace(o, n, 1))


def listed(root, change):
    path = root / SRC / "pages.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data["pages"])
    path.write_text(json.dumps(data), encoding="utf-8")


def both(p, menu):
    return {p: {"role": "editor", "menu": menu}, "es/" + p: {"role": "editor", "menu": menu}}


CASES = [
    ("a hand edit in a page's helper", lambda r: edit(r, PLAIN, "ORISOD_QUALITY = 0.92", "ORISOD_QUALITY = 0.5"), "would rewrite"),
    ("a hand edit in a page's CSS region", lambda r: edit(r, PLAIN, ".save-status{min-height:21px", ".save-status{min-height:9px"), "would rewrite"),
    ("a source change not copied", lambda r: edit(r, SRC + "orisod-format.js", "0.92", "0.9"), "would rewrite"),
    ("a page string edited by hand", lambda r: edit(r, MENU, '"waiting": "Processing..."', '"waiting": "Wait"'), "would rewrite"),
    ("a string missing in Spanish", lambda r: edit(r, SRC + "strings.json", '"label": "Formato",', ""), "same keys"),
    ("an empty string", lambda r: edit(r, SRC + "strings.json", '"label": "Formato"', '"label": " "'), "es.label is empty"),
    ("a marker missing", lambda r: edit(r, PLAIN, "// Orisod image format: end", "// gone"), "broken js markers"),
    ("a listed page without its regions", lambda r: edit(r, PLAIN, "/* format.css: end */", "") or edit(r, PLAIN, "/* format.css: start", "/* x"), "without its css region"),
    ("a listed page that doesn't exist", lambda r: (r / PLAIN).unlink(), "no such page"),
    ("a page with the regions, not listed", lambda r: listed(r, lambda p: p.pop(PLAIN)), "isn't listed"),
    ("a twin with another role", lambda r: listed(r, lambda p: p[PLAIN].update(role="compress")), "twin"),
    ("an unknown role", lambda r: listed(r, lambda p: p[PLAIN].update(role="x")), "needs a role"),
    ("a menu on EXIF Remover", lambda r: listed(r, lambda p: p.update(both("exif-remover/index.html", True))), "must not have"),
    ("toDataURL outside the helper", lambda r: edit(r, PLAIN, "let img = null;", "let img = null; canvas.toDataURL('image/jpeg');"), "outside the helper"),
    ("toBlob outside the helper", lambda r: edit(r, PLAIN, "let img = null;", "let img = null; canvas.toBlob(cb);"), "outside the helper"),
    ("an extension typed by hand", lambda r: edit(r, PLAIN, "ext: out.ext", "ext: 'jpg'"), "isn't out.ext"),
    ("the notes announced as an alert", lambda r: edit(r, PLAIN, 'id="formatNote" role="status"', 'id="formatNote" role="alert"'), "formatNote"),
    ("no waiting line", lambda r: edit(r, PLAIN, 'id="saveStatus"', 'id="other"'), "saveStatus"),
    ("a label that differs", lambda r: edit(r, MENU, '<label for="formatSelect">Format<', '<label for="formatSelect">Type<'), "Format menu is missing"),
    ("a menu option missing", lambda r: edit(r, MENU, '<option value="webp">WEBP</option>', ""), "Format menu is missing"),
    ("a menu on a page not listed with one", lambda r: edit(r, PLAIN, "<body", '<select id="formatSelect"></select><body'), "isn't listed with one"),
]


def copy(root):
    shutil.copytree(ROOT / SRC, root / SRC)
    for page in PAGES:
        (root / page).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / page, root / page)


def check(name, ok, detail=""):
    print(f"  {'ok  ' if ok else 'FAIL'} {name}{'' if ok else ': ' + detail[-600:]}")
    if not ok:
        failures.append(name)


with tempfile.TemporaryDirectory() as d:
    clean = Path(d) / "clean"
    copy(clean)
    code, out = run(clean, "check_format.py")
    check("the real pages pass", code == 0, out)
    for i, (name, breaks, message) in enumerate(CASES):
        root = Path(d) / f"case{i}"
        shutil.copytree(clean, root)
        breaks(root)
        code, out = run(root, "check_format.py")
        check(name, code == 1 and message in out, f"exit {code}: {out}")
    # --write repairs a hand edit and restores the page byte for byte; --add without a listing is refused.
    root = Path(d) / "write"
    shutil.copytree(clean, root)
    edit(root, PLAIN, "ORISOD_QUALITY = 0.92", "ORISOD_QUALITY = 0.5")
    code, out = run(root, "sync_format.py", "--write")
    check("--write restores a page byte for byte", code == 0 and (root / PLAIN).read_bytes() == (clean / PLAIN).read_bytes(), out)
    code, out = run(root, "sync_format.py", "--write", "--add", "nope/index.html")
    check("--add refuses a page that isn't listed", code == 1 and "not listed" in out, out)
    # Adopting: the regions taken out of a page come back where --add puts them, and then pass.
    text = (root / PLAIN).read_bytes().decode("utf-8")
    for start, end in (("/* format.css: start", "/* format.css: end */"), ("// Orisod image format: start", "// Orisod image format: end")):
        s = text.index(start)
        e = text.index(end) + len(end)
        text = text[:s] + text[e:].lstrip("\r\n")
    (root / PLAIN).write_bytes(text.encode("utf-8"))
    code, out = run(root, "sync_format.py", "--write", "--add", PLAIN)
    check("--add puts both regions back", code == 0 and run(root, "check_format.py")[0] == 0, out)

print(f"{len(failures)} failure(s)" if failures else f"All {len(CASES) + 4} cases behave as expected.")
sys.exit(1 if failures else 0)
