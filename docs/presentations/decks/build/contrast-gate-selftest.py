"""Self-test for the contrast gate.

A gate that never fails is worthless. This script injects a raw canon accent
as TEXT on a light slide (inside a real text run, not a shape fill), runs
`build/pptx-colors.py --check` against the tampered copy and expects a failure.

Exit 0 = the gate behaves. Exit 1 = the gate is broken.

Usage: python build/contrast-gate-selftest.py
"""

import os
import re
import shutil
import subprocess
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT = os.path.join(HERE, "..", "output")
SRC = os.path.join(OUTPUT, "gv-negocio-leads-es.pptx")
TMP = os.path.join(HERE, ".contrast-selftest.pptx")
SIDECAR = os.path.join(HERE, ".contrast-selftest.mavis-ppt-map.json")


def build_tampered_copy():
    shutil.copyfile(SRC, TMP)
    shutil.copyfile(
        os.path.join(OUTPUT, "gv-negocio-leads-es.mavis-ppt-map.json"), SIDECAR
    )
    with zipfile.ZipFile(TMP) as z:
        items = {n: z.read(n) for n in z.namelist()}

    target = "ppt/slides/slide5.xml"
    xml = items[target].decode("utf8")
    match = re.search(
        r"<a:r>((?:(?!</a:r>).)*?155E75(?:(?!</a:r>).)*?)</a:r>", xml, re.S
    )
    if not match:
        return None
    patched = xml[: match.start(1)] + match.group(1).replace("155E75", "06B6D4", 1) + xml[match.end(1) :]
    items[target] = patched.encode("utf8")

    with zipfile.ZipFile(TMP, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in items.items():
            z.writestr(name, data)
    return TMP


def cleanup():
    for path in (TMP, SIDECAR):
        if os.path.exists(path):
            os.remove(path)


def main():
    if not os.path.exists(SRC):
        print(f"SKIP: falta {SRC} (compila los decks primero)")
        return 0

    tampered = build_tampered_copy()
    if not tampered:
        print("SKIP: no se encontro un token de acento-texto dentro de un run de texto")
        cleanup()
        return 0

    proc = subprocess.run(
        [sys.executable, os.path.join(HERE, "pptx-colors.py"), tampered, "--check"],
        capture_output=True,
        text=True,
    )
    cleanup()

    if proc.returncode == 1:
        print("contrast gate selftest: PASS (el gate detecta un acento crudo como texto)")
        return 0
    print("contrast gate selftest: FAIL (el gate no detecto la violacion inyectada)")
    print(proc.stdout)
    print(proc.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
