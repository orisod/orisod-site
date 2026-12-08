"""Check the Site map pages (/site-map/ and /es/site-map/) list what they must and nothing else (CI: check-site-map).

Fails when:
  - a page's generated region is missing, broken or out of date (the same comparison as
    python scripts/sync_site_map.py --check);
  - a /tools card is missing from the site map, listed twice, out of /tools order or under another category
    heading than its /tools section, or the English and Spanish /tools list different tools;
  - a page the site map must list isn't linked: Home, All tools, Blog, About, Privacy, Support, and FAQ and
    Contact once their index.html exists;
  - the site map links anything else (the Hebrew calendar generator, a blog post, itself, an outside site), a
    page that doesn't exist, or a page in the other language;
  - a top-level page folder is none of these: a /tools card, a listed page, or one of EXCLUDED (a new kind of page
    has to be added to the site map, or to EXCLUDED on purpose);
  - the visible text of <main> holds a number (the site never shows a count of tools or pages; the digits inside
    tool names, such as Base64, are allowed);
  - <main> holds a <nav> landmark, or the page has JSON-LD or a breadcrumb trail.

    python scripts/check_site_map.py [--root DIR]

scripts/test_check_site_map.py proves each failure. See .claude/docs/site-map.md.
"""
import argparse
import html
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_site_map as ssm  # noqa: E402
from sync_nav import CATS, NOT_PAGES, url_of  # noqa: E402

# Top-level folders that are deliberately not on the site map (besides the /tools cards and the listed pages).
EXCLUDED = {
    "blog": "the blog index is listed; its posts and the tool guides are reached from it and from each tool",
    "es": "the Spanish pages, checked the same way",
    "site-map": "the site map doesn't link itself",
    "hebrew-calendar-generator": "unlisted on purpose, as on /tools (reached from Calendar generator and the blog)",
}
LINK = re.compile(r'<a href="([^"]*)"[^>]*>(.*?)</a>', re.S)


def text_of(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def file_for(root, href):
    """The file an internal href serves, or None for an outside or malformed one."""
    if not href.startswith("/") or href.startswith("//") or not href.endswith("/"):
        return None
    return root / (href.strip("/") + "/index.html" if href != "/" else "index.html")


def check_page(root, src, lang, rel, problems):
    path = root / rel
    if not path.is_file():
        problems.append(f"{rel} doesn't exist")
        return
    t = ssm.lf(ssm.read(path))
    found = ssm.find_region(t)
    if isinstance(found, str):
        problems.append(f"{rel}: {found}")
        return
    region = t[found[0]:found[1]]
    if 'type="application/ld+json"' in t:
        problems.append(f"{rel}: has JSON-LD; the site map pages have none")
    if 'class="breadcrumbs"' in t:
        problems.append(f"{rel}: has a breadcrumb trail; the site map pages have none")
    m = re.search(r"<main\b.*?</main>", t, re.S)
    main = m.group(0) if m else ""
    if re.search(r"<nav\b", main):
        problems.append(f"{rel}: <main> holds a <nav> landmark; the site map uses headings and lists only")

    links = LINK.findall(region)
    hrefs = [h for h, _ in links]
    for h in sorted({h for h in hrefs if hrefs.count(h) > 1}):
        problems.append(f"{rel}: links {h} more than once")

    # the tools, by category heading, in /tools order
    names = {v: k for k, v in ssm.CAT_KEYS.items()}
    strings = src.strings[lang]
    groups = re.findall(r"<h3>(.*?)</h3>\s*<ul[^>]*>(.*?)</ul>", region, re.S)
    seen = {}
    for heading, body in groups:
        key = next((k for k in names if text_of(heading) == strings[k]), None)
        if key is None:
            problems.append(f"{rel}: the heading \"{text_of(heading)}\" isn't one of the footer's category names")
            continue
        seen[names[key]] = [h for h, _ in LINK.findall(body)]
    card_hrefs = set()
    for cat in CATS:
        want = [h for h, _ in src.catalog[lang][cat]]
        card_hrefs |= set(want)
        got = seen.get(cat)
        if got is None:
            problems.append(f"{rel}: no \"{strings[ssm.CAT_KEYS[cat]]}\" list")
            continue
        for h in want:
            if h not in got:
                where = next((c for c, hs in seen.items() if h in hs), None)
                problems.append(f"{rel}: the /tools card {h} is " + (f"under the {where} heading, not {cat}" if where
                                                                       else "missing from the site map"))
        if [h for h in got if h in want] != [h for h in want if h in got]:
            problems.append(f"{rel}: the {cat} tools aren't in /tools order")

    # the listed pages
    required = {url_of("index.html", lang), url_of("tools/index.html", lang)}
    for key, _, planned in ssm.RESOURCES + ssm.ORISOD:
        if not planned or src.exists(key, lang):
            required.add(url_of(key, lang))
    for h in sorted(required - set(hrefs)):
        problems.append(f"{rel}: doesn't link {h}" + (" (it exists now, so the site map must list it; run "
                                                      "python scripts/sync_site_map.py --write)" if h.endswith(("/faq/", "/contact/")) else ""))
    allowed = required | card_hrefs
    for h in hrefs:
        f = file_for(root, h)
        if h not in allowed:
            problems.append(f"{rel}: links {h}, which isn't a /tools card or a page the site map lists")
        if f is None or not f.is_file():
            problems.append(f"{rel}: links {h}, which isn't an existing page")
        if (lang == "es") != h.startswith("/es/"):
            problems.append(f"{rel}: links {h}, a page in the other language")

    # no counts: the visible text of <main>, tool names left out
    tool_names = {text_of(n) for c in CATS for _, n in src.catalog[lang][c]}
    visible = re.sub(r"<(script|style)\b.*?</\1>|<!--.*?-->", " ", main, flags=re.S)
    visible = LINK.sub(lambda m: " " if text_of(m.group(2)) in tool_names else m.group(0), visible)
    digits = re.findall(r"[^\s]*\d[^\s]*", text_of(visible))
    if digits:
        problems.append(f"{rel}: the visible text holds a number ({', '.join(digits[:5])}); "
                        "the site never shows a count of tools or pages")


def check(root):
    problems, stale = ssm.run(root)
    problems = [f"sync_site_map.py: {p}" for p in problems]
    problems += [f"{rel}: the generated site map is out of date (run python scripts/sync_site_map.py --write)" for rel in stale]
    try:
        src = ssm.Sources(root)
    except (OSError, ValueError, KeyError) as e:
        return problems + [f"can't read the sources: {e}"]
    for lang, rel in ssm.PAGES.items():
        check_page(root, src, lang, rel, problems)

    slugs = {lang: sorted(re.sub(r"^/es/", "/", h) for c in CATS for h, _ in src.catalog[lang][c]) for lang in ("en", "es")}
    if slugs["en"] != slugs["es"]:
        diff = sorted(set(slugs["en"]) ^ set(slugs["es"]))
        problems.append(f"the English and Spanish /tools list different tools: {', '.join(diff)}")

    listed = {"tools"} | {k.split("/")[0] for k, _, _ in ssm.RESOURCES + ssm.ORISOD}
    cards = {h.strip("/").split("/")[-1] for c in CATS for h, _ in src.catalog["en"][c]}
    for base, prefix in ((root, ""), (root / "es", "es/")):
        for d in sorted(p for p in base.iterdir() if p.is_dir()):
            if d.name in NOT_PAGES or d.name.startswith(".") or not (d / "index.html").is_file():
                continue
            if d.name not in cards | listed | set(EXCLUDED):
                problems.append(f"{prefix}{d.name}/ is a page folder the site map neither lists nor excludes: "
                                "add it to the site map (scripts/sync_site_map.py) or to EXCLUDED in scripts/check_site_map.py")
    return list(dict.fromkeys(problems))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    args = ap.parse_args(argv)
    problems = check(Path(args.root))
    if problems:
        print(f"FAIL: {len(problems)} problem(s) with the site map:")
        for p in problems:
            print(f"  - {p}")
        return 1
    print("OK: /site-map/ and /es/site-map/ list every /tools card under its category in /tools order, and Home, "
          "All tools, Blog, About, Privacy and Support (FAQ and Contact once they exist), nothing else; "
          "no number in their text, no <nav> in <main>, no JSON-LD or breadcrumb; every page folder is listed or excluded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
