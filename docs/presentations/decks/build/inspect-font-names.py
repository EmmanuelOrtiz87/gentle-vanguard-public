"""Print the family/style names of the generated TTFs.

PowerPoint resolves a font by family name + weight. If the TTF carries a family
name that differs from what the deck references, the deck silently falls back to
a substitute font on the presenting machine. This is the check that prevents it.
"""

import sys
from pathlib import Path

from fontTools.ttLib import TTFont

DST = Path(__file__).resolve().parents[1] / "assets" / "fonts"


def names(path: Path) -> tuple[str, str, str]:
    font = TTFont(str(path), lazy=True)
    name_table = font["name"]
    def pick(record_id: int) -> str:
        rec = name_table.getDebugName(record_id)
        return rec or "?"
    family = pick(1)
    subfamily = pick(2)
    full = pick(4)
    version = pick(5)
    font.close()
    return family, subfamily, full, version


def main() -> int:
    if not DST.is_dir():
        print(f"ERROR: {DST} missing")
        return 1
    print(f"{'file':28} {'family(1)':22} {'style(2)':14} {'full(4)':28} version(5)")
    for ttf in sorted(DST.glob("*.ttf")):
        family, subfamily, full, version = names(ttf)
        print(f"{ttf.name:28} {family:22} {subfamily:14} {full:28} {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
