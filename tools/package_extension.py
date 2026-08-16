#!/usr/bin/env python3
"""Build a store-ready zip of the browser extension.

Produces dist/astro-browse-<version>.zip with manifest.json at the archive
root, which is the layout the Chrome Web Store and Edge Add-ons expect.
"""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DIST_DIR = ROOT / "dist"

# Only these files ship. Anything else in extension/ (notes, scratch files) is
# left out so the uploaded package stays minimal.
INCLUDE = [
    "manifest.json",
    "background.js",
    "content.js",
    "options.html",
    "options.js",
    "popup.html",
    "popup.js",
    "icons/icon16.png",
    "icons/icon48.png",
    "icons/icon128.png",
]


def main() -> int:
    manifest = json.loads((EXT_DIR / "manifest.json").read_text())
    version = manifest["version"]

    missing = [name for name in INCLUDE if not (EXT_DIR / name).is_file()]
    if missing:
        print(f"error: missing extension files: {', '.join(missing)}", file=sys.stderr)
        return 1

    DIST_DIR.mkdir(exist_ok=True)
    out_path = DIST_DIR / f"astro-browse-{version}.zip"
    if out_path.exists():
        out_path.unlink()

    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in INCLUDE:
            zf.write(EXT_DIR / name, name)

    size_kb = out_path.stat().st_size / 1024
    print(f"Built {out_path.relative_to(ROOT)} ({size_kb:.1f} KB, {len(INCLUDE)} files)")
    print(f"Version: {version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
