#!/usr/bin/env python3
"""Run fnOS application package checks on a target directory (defaults to ./fpk)."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
target_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (root / "fpk")
skill_validator = Path.home() / ".dsh/skills/fnos-developer/scripts/validate_fnos_project.py"

if skill_validator.is_file():
    sys.exit(subprocess.call([sys.executable, str(skill_validator), str(target_dir)]))

required = [
    target_dir / "manifest",
    target_dir / "ICON.PNG",
    target_dir / "ICON_256.PNG",
    target_dir / "config" / "privilege",
    target_dir / "config" / "resource",
    target_dir / "cmd" / "main",
    target_dir / "app" / "ui" / "config",
    target_dir / "app" / "www" / "index.html",
]
missing = [str(p) for p in required if not p.is_file()]
if missing:
    print("Missing required fnOS package files:", ", ".join(missing), file=sys.stderr)
    sys.exit(1)

print("Standalone fnOS package structure check passed:", target_dir)
