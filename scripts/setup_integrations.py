"""Automated Installer & Isolation Setup for the Top 5 GitHub Trading Repositories.

Clones (shallow `--depth 1`) into `integrations/external_repos/` without modifying
root `.venv` dependencies:
  1. TauricResearch/TradingAgents
  2. OpenBB-finance/OpenBB
  3. virattt/ai-hedge-fund
  4. freqtrade/freqtrade
  5. microsoft/qlib

Optionally provisions isolated per-service virtual environments under
`integrations/.venvs/` via `uv` (`--with-venvs`), keeping root `.venv` conflict-free.

Usage:
  .venv\\Scripts\\python.exe scripts/setup_integrations.py
  .venv\\Scripts\\python.exe scripts/setup_integrations.py --with-ml-venv
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
EXT_DIR = PROJECT_ROOT / "integrations" / "external_repos"
VENV_DIR = PROJECT_ROOT / "integrations" / ".venvs"

REPOS: list[tuple[str, str]] = [
    ("TradingAgents", "https://github.com/TauricResearch/TradingAgents.git"),
    ("OpenBB", "https://github.com/OpenBB-finance/OpenBB.git"),
    ("ai-hedge-fund", "https://github.com/virattt/ai-hedge-fund.git"),
    ("freqtrade", "https://github.com/freqtrade/freqtrade.git"),
    ("qlib", "https://github.com/microsoft/qlib.git"),
]


def _run(cmd: list[str], cwd: Path | None = None) -> tuple[int, str]:
    proc = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode, proc.stdout.strip()


def clone_or_verify_repos() -> dict[str, Any]:
    EXT_DIR.mkdir(parents=True, exist_ok=True)
    status: dict[str, Any] = {}
    for name, url in REPOS:
        dest = EXT_DIR / name
        if (dest / ".git").exists():
            status[name] = {"present": True, "action": "already_cloned", "path": str(dest)}
            continue
        if dest.exists() and any(dest.iterdir()):
            status[name] = {"present": True, "action": "existing_dir", "path": str(dest)}
            continue
        code, out = _run(["git", "clone", "--depth", "1", url, str(dest)])
        status[name] = {
            "present": code == 0 and dest.exists(),
            "action": "cloned" if code == 0 else "clone_failed",
            "path": str(dest),
            "log": out[-300:] if code != 0 else "",
        }
    return status


def _find_uv() -> str | None:
    which = shutil.which("uv")
    if which:
        return which
    user_uv = Path.home() / ".local" / "bin" / ("uv.exe" if os.name == "nt" else "uv")
    return str(user_uv) if user_uv.exists() else None


def setup_isolated_ml_venv() -> dict[str, Any]:
    """Create isolated `integrations/.venvs/qlib_ml` venv with LightGBM + scikit-learn + pandas."""
    uv = _find_uv()
    if not uv:
        return {"ok": False, "error": "uv binary not found"}
    VENV_DIR.mkdir(parents=True, exist_ok=True)
    ml_venv = VENV_DIR / "qlib_ml"
    py_exe = ml_venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not py_exe.exists():
        code, out = _run([uv, "venv", str(ml_venv), "--python", "3.12"])
        if code != 0:
            return {"ok": False, "error": out[-300:]}
    code, out = _run(
        [
            uv,
            "pip",
            "install",
            "--python",
            str(py_exe),
            "lightgbm",
            "scikit-learn",
            "pandas",
            "numpy",
        ]
    )
    return {
        "ok": code == 0,
        "python": str(py_exe),
        "log": out[-300:] if code != 0 else "Installed lightgbm, scikit-learn, pandas, numpy",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Setup Top 5 GitHub Trading Repos cleanly in isolation.")
    parser.add_argument("--with-ml-venv", action="store_true", help="Provision isolated LightGBM/sklearn venv")
    args = parser.parse_args()

    res: dict[str, Any] = {"repos": clone_or_verify_repos()}
    if args.with_ml_venv:
        res["ml_venv"] = setup_isolated_ml_venv()
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
