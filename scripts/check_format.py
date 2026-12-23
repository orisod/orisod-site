"""Check the image output format helper and the pages that use it (CI: check-filename; see .claude/docs/image-format.md).

Runs sync_format.py --check (every page's two regions equal assets/format/, EN and ES strings have the same keys), then
fails when a page listed in assets/format/pages.json:
- has no twin in the other language with the same role and menu, or an unknown role
- writes an image outside the helper: toBlob(), toDataURL() or convertToBlob(), except the previews in PREVIEWS
- names a download with an ext that isn't `out.ext` (the format read from the written bytes)
- is an editor or Compress Image without `#formatNote` and `#saveStatus`, both role="status" (polite, never an alert)
- is listed with the Format menu and lacks it, or its label and options differ from strings.json
- carries a Format menu without being listed with one; EXIF Remover and Round Image Corners (NO_MENU) never get it

    python scripts/check_format.py [--root DIR]
"""
import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_format as sf  # noqa: E402

ROLES = {"editor", "converter", "compress"}
# Their output format isn't a choice: EXIF Remover keeps the format, Round Image Corners needs transparency.
NO_MENU = {"exif-remover/index.html", "round-image-corners/index.html"}
# Allowed outside the helper, as {page: code}: Rotate Image's on-screen preview, never saved.
PREVIEWS = {"rotate-image/index.html": "previewImg.src = canvas.toDataURL('image/png');"}
WRITES = re.compile(r"\.(?:toBlob|toDataURL|convertToBlob)\s*\(")
STATUS = '<{tag} class="{cls}" id="{id}" role="status"></{tag}>'


def menu(texts):
    return (f'<label for="formatSelect">{texts["label"]}</label>\n'
            '<select id="formatSelect" autocomplete="off" aria-describedby="formatNote">\n'
            f'<option value="auto">{texts["same"]}</option>\n<option value="jpg">JPG</option>\n'
            '<option value="png">PNG</option>\n<option value="webp">WEBP</option>\n</select>')


def check_page(page, entry, text, source):
    plain = page.removeprefix("es/")
    role, wants_menu = entry.get("role"), entry.get("menu")
    if role not in ROLES or not isinstance(wants_menu, bool):
        yield f"its entry needs a role ({', '.join(sorted(ROLES))}) and menu true or false"
        return
    twin = source.pages.get(plain if page != plain else "es/" + page)
    if twin != entry:
        yield "its twin in the other language isn't listed with the same role and menu"
    if wants_menu and (plain in NO_MENU or role != "editor"):
        yield "is listed with the Format menu, which this tool must not have"
    at = sf.find(text, "js")
    own = text[:at[0]] + text[at[1]:]
    if plain in PREVIEWS:
        if own.count(PREVIEWS[plain]) != 1:
            yield "its preview line (PREVIEWS) is gone; update the list"
        own = own.replace(PREVIEWS[plain], "")
    for m in WRITES.finditer(own):
        yield f"writes an image outside the helper ({m.group(0)}...); use orisodFormatTool() or orisodEncode()"
    calls = re.findall(r"orisodFileName\(\{(.*?)\}\)", own[own.find(sf.FILENAME_END):], re.S)
    if not calls:
        yield "names no download with orisodFileName({...})"
    for call in calls:
        if not re.search(r"\bext: out\.ext\b", call):
            yield "names a download with an ext that isn't out.ext (the format really written)"
    if role != "converter":
        for tag, cls, ident in (("div", "format-note", "formatNote"), ("p", "save-status", "saveStatus")):
            if own.count(STATUS.format(tag=tag, cls=cls, id=ident)) != 1:
                yield f"needs exactly one {STATUS.format(tag=tag, cls=cls, id=ident)}"
    flat = re.sub(r"\n\s+", "\n", own)
    if wants_menu and flat.count(menu(source.strings[sf.lang_of(page)])) != 1:
        yield "its Format menu is missing, or its label or options differ from strings.json"
    if not wants_menu and 'id="formatSelect"' in own:
        yield "has a Format menu but isn't listed with one"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=".")
    a = ap.parse_args(argv)
    if sf.main(["--check", "--root", a.root]):
        return 1
    root = Path(a.root)
    source = sf.Source(root)
    problems = [f"{page}: {p}" for page, entry in source.pages.items()
                for p in check_page(page, entry, sf.lf(sf.read(root / page)), source)]
    for p in problems:
        print(f"FAIL {p}")
    if problems:
        print(f"{len(problems)} problem(s) with the image output format.")
        return 1
    print(f"OK: {len(source.pages)} pages write images only through the helper and name them from the bytes written.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
