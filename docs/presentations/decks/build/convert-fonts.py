"""Convert the repo's self-hosted woff2 brand fonts to TTF for PPTX/Office use.

Source of truth: assets/fonts/*.woff2 (OFL). Output: docs/presentations/decks/assets/fonts/*.ttf
PowerPoint cannot consume woff2; it needs an installed TTF/OTF whose family name
matches the fontFace used in the deck.
"""

import sys
from pathlib import Path

from fontTools.ttLib import TTFont

REPO = Path(__file__).resolve().parents[4]
SRC = REPO / "assets" / "fonts"
DST = REPO / "docs" / "presentations" / "decks" / "assets" / "fonts"


def convert(src: Path, dst: Path) -> None:
    font = TTFont(str(src))
    # woff2 -> ttf: drop the WOFF2 wrapper, keep the sfnt tables.
    font.flavor = None
    dst.parent.mkdir(parents=True, exist_ok=True)
    font.save(str(dst))
    font.close()


def main() -> int:
    if not SRC.is_dir():
        print(f"ERROR: source font dir not found: {SRC}")
        return 1
    made = []
    for woff in sorted(SRC.glob("*.woff2")):
        out = DST / (woff.stem + ".ttf")
        convert(woff, out)
        made.append((woff.name, out.name, out.stat().st_size))
    for src_name, out_name, size in made:
        print(f"OK  {src_name} -> {out_name} ({size} bytes)")
    print(f"total: {len(made)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
