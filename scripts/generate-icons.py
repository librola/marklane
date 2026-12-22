#!/usr/bin/env python3
"""Ensure fnOS 64x64 and 256x256 PNG icons are present and synced into fpk/app/ui/images/.

The canonical vector source is fpk/icon.svg, pre-rendered at 1024x1024 and downsampled
with Lanczos into fpk/ICON_256.PNG and fpk/ICON.PNG so builds remain zero-dependency.
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    fpk_dir = root / "fpk"
    ui_images = fpk_dir / "app" / "ui" / "images"
    ui_images.mkdir(parents=True, exist_ok=True)

    src_256 = fpk_dir / "ICON_256.PNG"
    src_64 = fpk_dir / "ICON.PNG"

    if not src_256.is_file() or not src_64.is_file():
        print("Error: missing fpk/ICON_256.PNG or fpk/ICON.PNG (render from fpk/icon.svg first).", file=sys.stderr)
        sys.exit(1)

    shutil.copy2(src_256, ui_images / "icon_256.png")
    shutil.copy2(src_64, ui_images / "icon_64.png")
    print("Synced 64x64 and 256x256 MarkLane PNG icons into fpk/app/ui/images/.")


if __name__ == "__main__":
    main()
