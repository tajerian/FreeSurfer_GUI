"""Settings: where FreeSurfer, FastSurfer and the subjects live.

Settings are kept in temp/settings.json inside the project folder (the same place
v1 kept temp/ENV.txt). On first start, values come from v1's ENV.txt if present,
then from the shell environment, then from defaults next to the project.
"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
TEMP_DIR = APP_DIR / "temp"
SETTINGS_FILE = TEMP_DIR / "settings.json"
LEGACY_ENV_FILE = TEMP_DIR / "ENV.txt"

DEFAULTS = {
    "SUBJECTS_DIR": "",
    "FREESURFER_HOME": "",
    "FASTSURFER_HOME": "",
    "FS_LICENSE": "",
    "max_parallel_jobs": 2,
    "default_threads": max(1, (os.cpu_count() or 2) // 2),
    "python": "python3",
}

_lock = threading.Lock()


def _from_legacy() -> dict:
    """Read v1's tab-separated temp/ENV.txt, if it exists."""
    out: dict = {}
    if not LEGACY_ENV_FILE.exists():
        return out
    try:
        lines = LEGACY_ENV_FILE.read_text().splitlines()
        if len(lines) >= 2:
            keys = lines[0].split("\t")
            vals = lines[1].split("\t")
            for k, v in zip(keys, vals):
                if k in ("SUBJECTS_DIR", "FREESURFER_HOME", "FASTSURFER_HOME") and v:
                    out[k] = v
    except OSError:
        pass
    return out


def _initial() -> dict:
    s = dict(DEFAULTS)
    for k in ("SUBJECTS_DIR", "FREESURFER_HOME", "FASTSURFER_HOME", "FS_LICENSE"):
        if os.environ.get(k):
            s[k] = os.environ[k]
    s.update(_from_legacy())
    if not s["FREESURFER_HOME"]:
        for cand in ("/usr/local/freesurfer", str(APP_DIR / "freesurfer")):
            if Path(cand, "SetUpFreeSurfer.sh").exists():
                s["FREESURFER_HOME"] = cand
                break
    if not s["SUBJECTS_DIR"] and s["FREESURFER_HOME"]:
        s["SUBJECTS_DIR"] = str(Path(s["FREESURFER_HOME"]) / "subjects")
    if not s["FS_LICENSE"] and s["FREESURFER_HOME"]:
        lic = Path(s["FREESURFER_HOME"]) / "license.txt"
        if lic.exists():
            s["FS_LICENSE"] = str(lic)
    if not s["FASTSURFER_HOME"]:
        cand = APP_DIR / "fastsurfer"
        if cand.exists():
            s["FASTSURFER_HOME"] = str(cand)
    return s


def load() -> dict:
    with _lock:
        if SETTINGS_FILE.exists():
            try:
                data = json.loads(SETTINGS_FILE.read_text())
                merged = dict(DEFAULTS)
                merged.update({k: v for k, v in data.items() if k in DEFAULTS})
                return merged
            except (OSError, ValueError):
                pass
        s = _initial()
        TEMP_DIR.mkdir(parents=True, exist_ok=True)
        SETTINGS_FILE.write_text(json.dumps(s, indent=2))
        return s


def save(updates: dict) -> dict:
    current = load()
    with _lock:
        for k, v in updates.items():
            if k not in DEFAULTS:
                continue
            if k in ("max_parallel_jobs", "default_threads"):
                try:
                    v = max(1, int(v))
                except (TypeError, ValueError):
                    continue
            elif isinstance(v, str):
                v = os.path.expanduser(v.strip())
            current[k] = v
        TEMP_DIR.mkdir(parents=True, exist_ok=True)
        SETTINGS_FILE.write_text(json.dumps(current, indent=2))
    return current


def job_env(settings: dict | None = None) -> dict:
    """Environment variables every job starts with."""
    s = settings or load()
    env = dict(os.environ)
    for k in ("SUBJECTS_DIR", "FREESURFER_HOME", "FASTSURFER_HOME", "FS_LICENSE"):
        if s.get(k):
            env[k] = s[k]
    env["FREESURFER_GUI"] = str(APP_DIR)
    return env
