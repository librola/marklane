#!/usr/bin/env python3
"""Run fnOS application package checks on ./fpk."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
fpk_dir = root / "fpk"
skill_validator = Path.home() / ".dsh/skills/fnos-developer/scripts/validate_fnos_project.py"

if skill_validator.is_file():
    sys.exit(subprocess.call([sys.executable, str(skill_validator), str(fpk_dir)]))

# Minimal standalone fallback checks if running in CI without local skill validator
required = [
    fpk_dir / "manifest",
    fpk_dir / "ICON.PNG",
    fpk_dir / "ICON_256.PNG",
    fpk_dir / "config" / "privilege",
    fpk_dir / "config" / "resource",
    fpk_dir / "cmd" / "main",
    fpk_dir / "app" / "ui" / "config",
    fpk_dir / "app" / "server" / "index.mjs",
    fpk_dir / "app" / "www" / "index.html",
]
missing = [str(p.relative_to(root)) for p in required if not p.is_file()]
if missing:
    print("Missing required fnOS package files:", ", ".join(missing), file=sys.stderr)
    sys.exit(1)

print("Standalone fnOS package structure check passed:", fpk_dir)
