"""Builders for the FreeSurfer / FastSurfer command lines.

Every function returns plain strings so the UI can preview the exact command
before it runs, and tests can check them without FreeSurfer installed.
"""
from __future__ import annotations

from shlex import quote as q

RECON_STEPS = [
    "-all",
    "-autorecon1",
    "-autorecon2",
    "-autorecon2-cp",
    "-autorecon2-wm",
    "-autorecon2-pial",
    "-autorecon3",
]
SURF_MEASURES = ["thickness", "area", "volume", "curv", "sulc"]
FWHM_VALUES = [0, 5, 10, 15, 20, 25]  # the levels recon-all -qcache produces


def recon_all(
    subject: str,
    sd: str,
    input_image: str = "",
    step: str = "-all",
    hemi: str = "both",
    qcache: bool = True,
    three_t: bool = True,
    threads: int = 1,
    parallel: bool = False,
    extra: str = "",
) -> str:
    if step not in RECON_STEPS:
        raise ValueError(f"Unknown recon-all step {step}")
    parts = ["recon-all", step]
    # -i imports a new image; only valid when the subject is first created.
    if input_image and step in ("-all", "-autorecon1"):
        parts += ["-i", q(input_image)]
    parts += ["-s", q(subject), "-sd", q(sd)]
    if hemi in ("lh", "rh"):
        parts += ["-hemi", hemi]
    if qcache and step in ("-all", "-autorecon3"):
        parts.append("-qcache")
    if three_t:
        parts.append("-3T")
    if parallel:
        parts.append("-parallel")
    if threads and int(threads) > 1:
        parts += ["-threads", str(int(threads))]
    if extra.strip():
        parts.append(extra.strip())
    return " ".join(parts)


def fastsurfer(
    t1: str,
    sd: str,
    sid: str,
    mode: str = "full",
    threads: int = 4,
    three_t: bool = True,
    device: str = "auto",
    license_path: str = "",
    python: str = "python3",
    allow_root: bool = False,
    extra: str = "",
) -> str:
    parts = ['"$FASTSURFER_HOME/run_fastsurfer.sh"']
    if mode != "surf_only":
        parts += ["--t1", q(t1)]
    parts += ["--sd", q(sd), "--sid", q(sid)]
    if license_path:
        parts += ["--fs_license", q(license_path)]
    parts += ["--py", q(python or "python3")]
    if mode == "seg_only":
        parts.append("--seg_only")
    elif mode == "surf_only":
        parts.append("--surf_only")
    if mode != "seg_only":
        parts.append("--parallel")
    if threads and int(threads) > 0:
        parts += ["--threads", str(int(threads))]
    if three_t:
        parts.append("--3T")
    if device in ("cpu", "cuda", "mps"):
        parts += ["--device", device]
    if allow_root:
        parts.append("--allow_root")
    if extra.strip():
        parts.append(extra.strip())
    return " ".join(parts)


def long_base(base: str, timepoints: list[str], sd: str, threads: int = 1) -> str:
    parts = ["recon-all", "-base", q(base)]
    for tp in timepoints:
        parts += ["-tp", q(tp)]
    parts += ["-all", "-sd", q(sd)]
    if threads and int(threads) > 1:
        parts += ["-threads", str(int(threads))]
    return " ".join(parts)


def long_long(timepoint: str, base: str, sd: str, qcache: bool = True, threads: int = 1) -> str:
    parts = ["recon-all", "-long", q(timepoint), q(base), "-all", "-sd", q(sd)]
    if qcache:
        parts.append("-qcache")
    if threads and int(threads) > 1:
        parts += ["-threads", str(int(threads))]
    return " ".join(parts)


def aseg_table(subjects: list[str], meas: str, tablefile: str, skip_missing: bool = True) -> str:
    meas = "volume" if meas == "volume" else "mean"
    parts = ["asegstats2table", "--subjects", *map(q, subjects), "--common-segs",
             "--meas", meas, "--stats", "aseg.stats", "--tablefile", q(tablefile)]
    if skip_missing:
        parts.append("--skip")
    return " ".join(parts)


def aparc_table(subjects: list[str], hemi: str, meas: str, parc: str, tablefile: str,
                skip_missing: bool = True) -> str:
    parts = ["aparcstats2table", "--subjects", *map(q, subjects), "--hemi", hemi,
             "--meas", meas, "--parc", q(parc), "--tablefile", q(tablefile)]
    if skip_missing:
        parts.append("--skip")
    return " ".join(parts)


def table_convert(tablefile: str, out_stem: str, fmt: str) -> str:
    return " ".join(['"$FSGUI_PYTHON"', "-m", "fsgui.tables", q(tablefile), q(out_stem), fmt])


def preproc_output(hemi: str, experiment: str, meas: str, fwhm: int) -> str:
    return f"{hemi}.{experiment}.{meas}.{int(fwhm)}.mgh"


def mris_preproc(fsgd: str, experiment: str, hemi: str, meas: str, fwhm: int,
                 cached: bool, target: str = "fsaverage") -> list[str]:
    """Returns the command(s) to assemble (and smooth) surface data onto the target."""
    fwhm = int(fwhm)
    out = preproc_output(hemi, experiment, meas, fwhm)
    if cached:
        return [" ".join([
            "mris_preproc", "--fsgd", q(fsgd), "--cache-in", f"{meas}.fwhm{fwhm}.{target}",
            "--target", q(target), "--hemi", hemi, "--out", q(out)])]
    raw = preproc_output(hemi, experiment, meas, 0)
    steps = [" ".join([
        "mris_preproc", "--fsgd", q(fsgd), "--target", q(target), "--hemi", hemi,
        "--meas", meas, "--out", q(raw)])]
    if fwhm > 0:
        steps.append(" ".join([
            "mri_surf2surf", "--hemi", hemi, "--s", q(target), "--sval", q(raw),
            "--fwhm", str(fwhm), "--cortex", "--tval", q(out)]))
    return steps


def glmdir_name(hemi: str, experiment: str) -> str:
    return f"{hemi}.{experiment}.glmdir"


def mri_glmfit(y: str, fsgd: str, mode: str, contrasts: list[str], hemi: str,
               glmdir: str, target: str = "fsaverage") -> str:
    mode = mode.lower()
    if mode not in ("dods", "doss"):
        raise ValueError("mode must be dods or doss")
    parts = ["mri_glmfit", "--y", q(y), "--fsgd", q(fsgd), mode]
    for c in contrasts:
        parts += ["--C", q(c)]
    parts += ["--surf", q(target), hemi, "--cortex", "--glmdir", q(glmdir)]
    return " ".join(parts)


def glmfit_sim(glmdir: str, threshold: str = "4", sign: str = "abs", cwp: float = 0.05,
               two_spaces: bool = True) -> str:
    parts = ["mri_glmfit-sim", "--glmdir", q(glmdir), "--cache", str(threshold), sign,
             "--cwp", str(cwp)]
    if two_spaces:
        parts.append("--2spaces")
    return " ".join(parts)


def freeview_subject(subject_dir: str) -> list[str]:
    """argv for the standard recon-all quality-check view."""
    s = subject_dir.rstrip("/")
    return [
        "freeview", "-v",
        f"{s}/mri/T1.mgz",
        f"{s}/mri/wm.mgz:colormap=heat:opacity=0.4:visible=0",
        f"{s}/mri/brainmask.mgz",
        f"{s}/mri/aseg.mgz:colormap=lut:opacity=0.2",
        "-f",
        f"{s}/surf/lh.white:edgecolor=blue",
        f"{s}/surf/lh.pial:edgecolor=red",
        f"{s}/surf/rh.white:edgecolor=blue",
        f"{s}/surf/rh.pial:edgecolor=red",
    ]


def freeview_overlay(sd: str, hemi: str, overlay: str, threshold: str = "2,5",
                     target: str = "fsaverage") -> list[str]:
    surf = f"{sd.rstrip('/')}/{target}/surf/{hemi}.inflated"
    return [
        "freeview", "-f",
        f"{surf}:annot=aparc.annot:annot_outline=1:overlay={overlay}:overlay_threshold={threshold}",
        "-viewport", "3d",
    ]
