"""Environment checks and installer scripts for the Setup page."""
from __future__ import annotations

import os
import platform
import shlex
import shutil
import subprocess
from pathlib import Path

from . import config

FS_BASE = "https://surfer.nmr.mgh.harvard.edu/pub/dist/freesurfer"

# Ubuntu builds on the FreeSurfer download page (fswiki/rel7downloads).
# Version 8 is published as .deb packages; 7.4.1 also as tar archives.
FS_RELEASES = {
    "8.2.0": {"deb": {"22": "freesurfer_ubuntu22-8.2.0_amd64.deb", "24": "freesurfer_ubuntu24-8.2.0_amd64.deb"}},
    "8.1.0": {"deb": {"20": "freesurfer_ubuntu20-8.1.0_amd64.deb", "22": "freesurfer_ubuntu22-8.1.0_amd64.deb"}},
    "7.4.1": {
        "tar": {
            "18": "freesurfer-linux-ubuntu18_amd64-7.4.1.tar.gz",
            "20": "freesurfer-linux-ubuntu20_amd64-7.4.1.tar.gz",
            "22": "freesurfer-linux-ubuntu22_amd64-7.4.1.tar.gz",
        },
        "deb": {
            "18": "freesurfer_ubuntu18-7.4.1_amd64.deb",
            "20": "freesurfer_ubuntu20-7.4.1_amd64.deb",
            "22": "freesurfer_ubuntu22-7.4.1_amd64.deb",
        },
    },
}


def os_release() -> dict:
    info = {"NAME": platform.system(), "VERSION_ID": "", "PRETTY_NAME": platform.platform()}
    try:
        for line in Path("/etc/os-release").read_text().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                info[k] = v.strip().strip('"')
    except OSError:
        pass
    return info


def ubuntu_major() -> str:
    info = os_release()
    if info.get("ID", "").lower() == "ubuntu" or "ubuntu" in info.get("ID_LIKE", "").lower():
        return info.get("VERSION_ID", "").split(".")[0]
    return ""


def install_options() -> list[dict]:
    """All (version, package type, ubuntu) combinations, best match for this machine first."""
    major = ubuntu_major()
    opts = []
    for ver, kinds in FS_RELEASES.items():
        for kind, files in kinds.items():
            for ubu, fname in files.items():
                opts.append({
                    "id": f"{ver}|{kind}|{ubu}",
                    "version": ver,
                    "kind": kind,
                    "ubuntu": ubu,
                    "file": fname,
                    "url": f"{FS_BASE}/{ver}/{fname}",
                    "match": ubu == major,
                })
    opts.sort(key=lambda o: (not o["match"], [-int(x) for x in o["version"].split(".")], o["kind"] != "deb"))
    return opts


def _which(cmd: str, env: dict) -> str:
    return shutil.which(cmd, path=env.get("PATH")) or ""


def _fs_path_env(settings: dict) -> dict:
    """PATH as it would be after sourcing SetUpFreeSurfer.sh (approximation, no subprocess)."""
    env = config.job_env(settings)
    fsh = settings.get("FREESURFER_HOME")
    if fsh:
        extra = [f"{fsh}/bin", f"{fsh}/fsfast/bin", f"{fsh}/tktools", f"{fsh}/mni/bin"]
        env["PATH"] = os.pathsep.join(extra + [env.get("PATH", "")])
    return env


def check(settings: dict | None = None) -> dict:
    s = settings or config.load()
    env = _fs_path_env(s)
    fsh = s.get("FREESURFER_HOME", "")
    fash = s.get("FASTSURFER_HOME", "")
    lic = s.get("FS_LICENSE") or (f"{fsh}/license.txt" if fsh else "")
    fs_version = ""
    if fsh:
        for name in ("VERSION", "build-stamp.txt"):
            p = Path(fsh) / name
            if p.exists():
                fs_version = p.read_text(errors="replace").strip().splitlines()[0][:80]
                break
    gpu = ""
    if shutil.which("nvidia-smi"):
        try:
            r = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                               capture_output=True, text=True, timeout=5)
            gpu = r.stdout.strip().replace("\n", "; ")
        except (OSError, subprocess.SubprocessError):
            pass
    sd = s.get("SUBJECTS_DIR", "")
    items = [
        {"name": "FREESURFER_HOME", "ok": bool(fsh) and Path(fsh, "SetUpFreeSurfer.sh").exists(),
         "detail": fsh or "not set", "hint": "Folder that contains SetUpFreeSurfer.sh"},
        {"name": "FreeSurfer version", "ok": bool(fs_version), "detail": fs_version or "unknown", "hint": ""},
        {"name": "recon-all", "ok": bool(_which("recon-all", env)), "detail": _which("recon-all", env) or "not found",
         "hint": "Comes with FreeSurfer"},
        {"name": "FreeSurfer license", "ok": bool(lic) and Path(lic).is_file(), "detail": lic or "not set",
         "hint": "Free from surfer.nmr.mgh.harvard.edu/registration.html"},
        {"name": "SUBJECTS_DIR", "ok": bool(sd) and Path(sd).is_dir(), "detail": sd or "not set",
         "hint": "Where subject folders are created"},
        {"name": "freeview", "ok": bool(_which("freeview", env)), "detail": _which("freeview", env) or "not found",
         "hint": ""},
        {"name": "FastSurfer", "ok": bool(fash) and Path(fash, "run_fastsurfer.sh").exists(),
         "detail": fash or "not set", "hint": "Optional; needed for the FastSurfer page"},
        {"name": "GPU (NVIDIA)", "ok": bool(gpu), "detail": gpu or "none detected", "hint": "Optional; speeds up FastSurfer"},
        {"name": "Terminal emulator", "ok": bool(terminal_cmd()), "detail": " ".join(terminal_cmd()[:1]) or "none",
         "hint": "Used for installers that need sudo"},
    ]
    return {"items": items, "os": os_release().get("PRETTY_NAME", ""), "cpus": os.cpu_count()}


def terminal_cmd() -> list[str]:
    for t in ("gnome-terminal", "x-terminal-emulator", "konsole", "xfce4-terminal", "xterm"):
        if shutil.which(t):
            return [t]
    return []


def open_in_terminal(script_path: str) -> bool:
    term = terminal_cmd()
    if not term:
        return False
    inner = f"bash {shlex.quote(script_path)}; echo; read -p 'Press Enter to close...'"
    if term[0] == "gnome-terminal":
        argv = ["gnome-terminal", "--", "bash", "-c", inner]
    else:
        argv = [term[0], "-e", "bash", "-c", inner]
    subprocess.Popen(argv, start_new_session=True, env=config.job_env())
    return True


APT_PACKAGES = ["tcsh", "libglu1-mesa", "libxss1", "language-pack-en", "gettext", "xterm", "x11-apps",
                "csh", "bc", "libncurses5", "libjpeg62", "xorg-dev"]


def freesurfer_install_script(option_id: str, install_dir: str, license_path: str,
                              subjects_dir: str, update_bashrc: bool) -> tuple[str, dict]:
    ver, kind, ubu = option_id.split("|")
    fname = FS_RELEASES[ver][kind][ubu]
    url = f"{FS_BASE}/{ver}/{fname}"
    install_dir = os.path.expanduser(install_dir)
    if kind == "deb":
        fs_home = f"/usr/local/freesurfer/{ver}"
        get = [f"cd {shlex.quote(install_dir)}", f"wget -c {shlex.quote(url)}",
               "sudo apt-get update",
               f"sudo apt-get install -y ./{shlex.quote(fname)}"]
    else:
        fs_home = f"{install_dir.rstrip('/')}/freesurfer"
        get = [f"cd {shlex.quote(install_dir)}", f"wget -c {shlex.quote(url)}",
               f"tar -xzf {shlex.quote(fname)}", "sudo apt-get update"]
    sd = subjects_dir or f"{fs_home}/subjects"
    lines = ["#!/bin/bash", f"# FreeSurfer {ver} installer generated by FreeSurfer GUI", "set -e",
             f"mkdir -p {shlex.quote(install_dir)}", *get,
             "sudo apt-get install -y " + " ".join(APT_PACKAGES) + " || true"]
    if license_path:
        lines.append(f"sudo cp {shlex.quote(license_path)} {shlex.quote(fs_home + '/license.txt')} || "
                     f"cp {shlex.quote(license_path)} {shlex.quote(fs_home + '/license.txt')}")
    if update_bashrc:
        lines += [
            "if ! grep -q 'FreeSurfer GUI: FreeSurfer' ~/.bashrc; then",
            "  {",
            "    echo ''",
            "    echo '# FreeSurfer GUI: FreeSurfer'",
            f"    echo 'export FREESURFER_HOME={fs_home}'",
            f"    echo 'export SUBJECTS_DIR={sd}'",
            "    echo 'source $FREESURFER_HOME/SetUpFreeSurfer.sh'",
            "  } >> ~/.bashrc",
            "fi",
        ]
    lines.append(f"echo 'FreeSurfer {ver} installed in {fs_home}'")
    return "\n".join(lines) + "\n", {"FREESURFER_HOME": fs_home, "SUBJECTS_DIR": sd,
                                      "FS_LICENSE": f"{fs_home}/license.txt" if license_path else ""}


def fastsurfer_install_script(install_dir: str, python: str, update_bashrc: bool) -> tuple[str, dict]:
    install_dir = os.path.expanduser(install_dir).rstrip("/")
    home = f"{install_dir}/fastsurfer"
    lines = ["#!/bin/bash", "# FastSurfer installer generated by FreeSurfer GUI", "set -e",
             f"mkdir -p {shlex.quote(install_dir)}", f"cd {shlex.quote(install_dir)}",
             f"[ -d fastsurfer ] || git clone --branch stable https://github.com/Deep-MI/FastSurfer.git fastsurfer",
             "cd fastsurfer",
             f"{shlex.quote(python)} -m pip install --user -r requirements.txt",
             "if [ -f FastSurferCNN/download_checkpoints.py ]; then",
             f"  {shlex.quote(python)} FastSurferCNN/download_checkpoints.py --all",
             "fi"]
    if update_bashrc:
        lines += [
            "if ! grep -q 'FreeSurfer GUI: FastSurfer' ~/.bashrc; then",
            f"  printf '\\n# FreeSurfer GUI: FastSurfer\\nexport FASTSURFER_HOME={home}\\n' >> ~/.bashrc",
            "fi",
        ]
    lines.append(f"echo 'FastSurfer installed in {home}'")
    return "\n".join(lines) + "\n", {"FASTSURFER_HOME": home}
