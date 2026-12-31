"""Text and colour audit of a compiled deck.

Dumps every text run and every colour used per slide, straight from the PPTX
XML. It is the fastest way to check two things that are invisible in a PNG
review: that a claim landed as the exact string we wrote, and that a colour
role was respected (accent as surface vs accent as text).

In `--check` mode it becomes a gate: it reads the surface of every slide from
the element-map sidecar and fails when a raw canon accent is used as TEXT on a
light surface. The canon splits the accent in two roles: as a surface (tiles,
bars, bands) the raw #06B6D4 is correct; as text on the light surface it is not
readable (2.26:1 on #f5f7fb) and the canon variant #155e75 must be used.

Usage:
    python build/pptx-colors.py output/gv-enterprise-es.pptx
    python build/pptx-colors.py output/gv-enterprise-es.pptx --slides 5,8
    python build/pptx-colors.py output/gv-enterprise-es.pptx --check
    python build/pptx-colors.py --check-all
"""

import json
import os
import re
import sys
import zipfile
from collections import Counter

# Canon accents that are valid as SURFACES but invalid as TEXT on a light surface.
RAW_ACCENTS = {"06B6D4", "22D3EE", "8B5CF6", "FBBF24"}

# Layouts that use the dark canon surface in the hybrid direction.
DARK_LAYOUTS = {"cover", "section", "closing"}

SLIDE_RE = re.compile(r"ppt/slides/slide(\d+)\.xml$")
RUN_RE = re.compile(r"<a:r>(.*?)</a:r>", re.S)
FLD_RE = re.compile(r"<a:fld[^>]*>(.*?)</a:fld>", re.S)
TEXT_RE = re.compile(r"<a:t>([^<]*)</a:t>")
COLOR_RE = re.compile(r'srgbClr val="([0-9A-Fa-f]{6})"')
SIZE_RE = re.compile(r'\ssz="(\d+)"')


def slide_names(zf):
    names = [n for n in zf.namelist() if SLIDE_RE.search(n)]
    names.sort(key=lambda n: int(SLIDE_RE.search(n).group(1)))
    return names


def runs_with_colors(xml):
    """Every text run with the colour that actually applies to it."""
    out = []
    for block in RUN_RE.findall(xml) + FLD_RE.findall(xml):
        text = " ".join(TEXT_RE.findall(block)).strip()
        if not text:
            continue
        colors = COLOR_RE.findall(block)
        if not colors:
            continue
        size = SIZE_RE.search(block)
        out.append((text, colors[0].upper(), int(size.group(1)) // 100 if size else None))
    return out


def load_sidecar(pptx_path):
    """Element-map sidecar: slide index -> layout, plus the deck theme."""
    sidecar = os.path.splitext(pptx_path)[0] + ".mavis-ppt-map.json"
    try:
        with open(sidecar, "r", encoding="utf8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return None
    return data


def surface_for(slide_meta, deck_theme):
    """'dark' or 'light' for a slide.

    The sidecar records the surface when the deck was compiled; the layout
    heuristic is the fallback for decks built before the sidecar carried it.
    """
    meta = slide_meta or {}
    recorded = meta.get("surface")
    if recorded in ("dark", "light"):
        return recorded
    layout = meta.get("layout", "")
    theme = (deck_theme or "hybrid").lower()
    if theme == "dark":
        return "dark"
    if theme == "light":
        return "light"
    if layout in DARK_LAYOUTS:
        return "dark"
    if layout == "":
        return None
    return "light"


def check_deck(pptx_path, only=None, quiet=False):
    sidecar = load_sidecar(pptx_path)
    deck_theme = (sidecar or {}).get("theme", "hybrid")
    slides_meta = (sidecar or {}).get("slides", [])
    violations = []

    with zipfile.ZipFile(pptx_path) as z:
        for name in slide_names(z):
            idx = int(SLIDE_RE.search(name).group(1))
            if only and idx not in only:
                continue
            xml = z.read(name).decode("utf8")
            meta = slides_meta[idx - 1] if idx - 1 < len(slides_meta) else {}
            surface = surface_for(meta, deck_theme)
            if surface is None:
                print(f"[SKIP] {os.path.basename(pptx_path)}: sin sidecar, no se puede saber la superficie")
                continue
            for text, color, size in runs_with_colors(xml):
                if surface == "light" and color in RAW_ACCENTS:
                    violations.append(
                        {
                            "slide": idx,
                            "layout": meta.get("layout", "?"),
                            "color": color,
                            "size": size,
                            "text": text[:80],
                        }
                    )
                if not quiet:
                    texts = [t for t in TEXT_RE.findall(xml) if t.strip()]
                    colors = Counter(c.upper() for c in COLOR_RE.findall(xml))
                    print(f"--- slide {idx} [{surface}]")
                    print("  texts :", " | ".join(texts)[:400])
                    print("  colors:", colors.most_common())
    return violations


def main():
    args = sys.argv[1:]
    check = "--check" in args
    check_all = "--check-all" in args
    only = None
    if "--slides" in args:
        only = {int(n) for n in args[args.index("--slides") + 1].split(",")}
    paths = [a for a in args if not a.startswith("--") and a.endswith(".pptx")]

    if check_all:
        out_dir = os.path.dirname(os.path.abspath(__file__))
        out_dir = os.path.join(out_dir, "..", "output")
        paths = sorted(
            os.path.join(out_dir, f) for f in os.listdir(out_dir) if f.endswith(".pptx")
        )
        check = True

    if not paths:
        print("usage: python build/pptx-colors.py <deck.pptx> [--slides 5,8] [--check]")
        sys.exit(2)

    total = 0
    for path in paths:
        violations = check_deck(path, only, quiet=check)
        if check:
            name = os.path.basename(path)
            if violations:
                total += len(violations)
                print(f"[FAIL] {name}: {len(violations)} acento crudo usado como texto en superficie clara")
                for v in violations:
                    print(
                        f"   slide {v['slide']} ({v['layout']}) color #{v['color']}"
                        f"{' ' + str(v['size']) + 'pt' if v['size'] else ''}: {v['text']!r}"
                    )
            else:
                print(f"[OK] {name}: sin acentos crudos como texto en superficie clara")

    if check:
        if total:
            print(f"contrast gate: {total} violation(es)")
            sys.exit(1)
        print("contrast gate: PASS")
    return


if __name__ == "__main__":
    main()
