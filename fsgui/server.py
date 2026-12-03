"""FastAPI app: serves the web UI and the JSON API it talks to."""
from __future__ import annotations

import os
import re
import secrets
import subprocess
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, commands, config, contrast, fsgd, jobs, system, tables

WEB_DIR = config.APP_DIR / "web"
GRAPHICS_DIR = config.APP_DIR / "graphics"
SUBJECT_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")
IMAGE_EXTS = (".nii", ".nii.gz", ".mgz", ".mgh", ".dcm", ".img")

TOKEN = secrets.token_urlsafe(24)
ALLOWED_HOSTS: set[str] = set()

app = FastAPI(title="FreeSurfer GUI", version=__version__, docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")
if GRAPHICS_DIR.exists():
    app.mount("/graphics", StaticFiles(directory=str(GRAPHICS_DIR)), name="graphics")


def configure(host: str, port: int, extra_hosts: list[str] | None = None) -> None:
    names = {"127.0.0.1", "localhost", "[::1]", host}
    names.update(extra_hosts or [])
    ALLOWED_HOSTS.clear()
    for n in names:
        ALLOWED_HOSTS.add(n)
        ALLOWED_HOSTS.add(f"{n}:{port}")


@app.middleware("http")
async def guard(request: Request, call_next):
    # The API can run shell commands, so only answer requests addressed to this
    # machine (blocks DNS rebinding) and carrying the per-launch token (blocks
    # other web pages from posting to localhost).
    host = request.headers.get("host", "")
    if ALLOWED_HOSTS and host not in ALLOWED_HOSTS:
        return PlainTextResponse("Host not allowed", status_code=403)
    if request.url.path.startswith("/api/") and request.headers.get("x-fsgui-token") != TOKEN:
        return JSONResponse({"detail": "Missing or wrong session token. Reload the page."}, status_code=403)
    return await call_next(request)


@app.exception_handler(ValueError)
async def value_error(_: Request, exc: ValueError):
    return JSONResponse({"detail": str(exc)}, status_code=400)


def bad(msg: str):
    raise HTTPException(status_code=400, detail=msg)


@app.get("/", response_class=HTMLResponse)
def index():
    html = (WEB_DIR / "index.html").read_text()
    return html.replace("{{TOKEN}}", TOKEN).replace("{{VERSION}}", __version__)


@app.get("/favicon.ico")
def favicon():
    return FileResponse(GRAPHICS_DIR / "freeview.png")


# ---------------------------------------------------------------- settings
@app.get("/api/settings")
def get_settings():
    return config.load()


@app.post("/api/settings")
def set_settings(body: dict = Body(...)):
    return config.save(body)


@app.get("/api/check")
def check():
    return system.check()


# ---------------------------------------------------------------- file browser
@app.get("/api/browse")
def browse(path: str = "", exts: str = "", dirs_only: bool = False, hidden: bool = False):
    p = Path(os.path.expanduser(path or config.load().get("SUBJECTS_DIR") or "~")).resolve()
    while not p.exists() and p != p.parent:
        p = p.parent
    if p.is_file():
        p = p.parent
    ext_list = [e.strip().lower() for e in exts.split(",") if e.strip()]
    entries = []
    try:
        for child in sorted(p.iterdir(), key=lambda c: (not c.is_dir(), c.name.lower())):
            if not hidden and child.name.startswith("."):
                continue
            try:
                is_dir = child.is_dir()
            except OSError:
                continue
            if not is_dir:
                if dirs_only:
                    continue
                if ext_list and not any(child.name.lower().endswith(e) for e in ext_list):
                    continue
            entries.append({"name": child.name, "path": str(child), "is_dir": is_dir,
                            "size": None if is_dir else child.stat().st_size})
    except PermissionError:
        bad(f"Permission denied: {p}")
    s = config.load()
    shortcuts = [{"name": "Home", "path": str(Path.home())}]
    for k in ("SUBJECTS_DIR", "FREESURFER_HOME", "FASTSURFER_HOME"):
        if s.get(k):
            shortcuts.append({"name": k, "path": s[k]})
    return {"path": str(p), "parent": str(p.parent) if p != p.parent else None,
            "entries": entries[:3000], "truncated": len(entries) > 3000, "shortcuts": shortcuts}


@app.post("/api/mkdir")
def mkdir(body: dict = Body(...)):
    p = Path(os.path.expanduser(body.get("path", ""))).resolve()
    p.mkdir(parents=True, exist_ok=True)
    return {"path": str(p)}


def subject_status(d: Path) -> str:
    scripts = d / "scripts"
    if (scripts / "recon-all.error").exists():
        return "error"
    if any(scripts.glob("IsRunning*")):
        return "running"
    if (scripts / "recon-all.done").exists() or (d / "stats" / "aseg.stats").exists():
        return "done"
    if (d / "mri").is_dir():
        return "partial"
    return "unknown"


@app.get("/api/subjects")
def subjects(sd: str = ""):
    root = Path(sd or config.load().get("SUBJECTS_DIR") or "")
    if not root.is_dir():
        return {"sd": str(root), "subjects": [], "error": "SUBJECTS_DIR does not exist. Set it in Setup."}
    out = []
    for d in sorted(root.iterdir(), key=lambda x: x.name.lower()):
        if not d.is_dir() or d.name.startswith("."):
            continue
        if not ((d / "mri").is_dir() or (d / "surf").is_dir() or (d / "scripts").is_dir()):
            continue
        name = d.name
        out.append({
            "name": name,
            "status": subject_status(d),
            "template": name.startswith("fsaverage") or name in ("bert", "cvs_avg35", "cvs_avg35_inMNI152", "V1_average"),
            "base": (d / "base-tps").exists(),
            "long": ".long." in name,
            "aseg": (d / "stats" / "aseg.stats").exists(),
            "aparc": (d / "stats" / "lh.aparc.stats").exists(),
            "qcache": any((d / "surf").glob("lh.thickness.fwhm10.fsaverage.mgh")),
        })
    return {"sd": str(root), "subjects": out}


# ---------------------------------------------------------------- helpers
def _sd(body: dict) -> str:
    sd = (body.get("sd") or config.load().get("SUBJECTS_DIR") or "").strip()
    if not sd:
        bad("SUBJECTS_DIR is not set. Set it in Setup.")
    return os.path.expanduser(sd)


def _threads(body: dict) -> int:
    try:
        return max(1, int(body.get("threads") or config.load()["default_threads"]))
    except (TypeError, ValueError):
        bad("Threads must be a whole number.")


def _check_subject(name: str, label: str = "Subject name") -> str:
    name = (name or "").strip()
    if not name:
        bad(f"{label} is empty.")
    if not SUBJECT_RE.match(name):
        bad(f"{label} '{name}' may only contain letters, numbers, '_', '-' and '.'.")
    return name


def _result(created: list[dict], preview: list[dict], warnings: list[str] | None = None):
    return {"jobs": created, "preview": preview, "warnings": warnings or []}


# ---------------------------------------------------------------- recon-all
@app.post("/api/recon")
def recon(body: dict = Body(...)):
    sd = _sd(body)
    step = body.get("step", "-all")
    rows = body.get("rows") or []
    if not rows:
        bad("Add at least one subject.")
    names = [_check_subject(r.get("subject")) for r in rows]
    if len(set(names)) != len(names):
        bad("Each subject needs a different name.")
    warnings, preview = [], []
    for r, name in zip(rows, names):
        img = os.path.expanduser((r.get("input") or "").strip())
        exists = (Path(sd) / name).exists()
        if step in ("-all", "-autorecon1"):
            if not img and not exists:
                bad(f"{name}: choose an input image (the subject does not exist yet).")
            if img and not Path(img).exists():
                warnings.append(f"{name}: input file not found: {img}")
            if img and exists:
                warnings.append(f"{name}: a subject with this name already exists in SUBJECTS_DIR; "
                                "recon-all will refuse -i. Leave the image empty to re-run on the existing subject.")
        elif not exists:
            warnings.append(f"{name}: not found in SUBJECTS_DIR; {step} needs an existing subject.")
        cmd = commands.recon_all(name, sd, img, step, body.get("hemi", "both"), bool(body.get("qcache", True)),
                                 bool(body.get("three_t", True)), _threads(body), bool(body.get("parallel")),
                                 body.get("extra", ""))
        preview.append({"title": f"recon-all {step}: {name}", "steps": [cmd]})
    created = []
    if not body.get("dry_run"):
        Path(sd).mkdir(parents=True, exist_ok=True)
        for p in preview:
            created.append(jobs.create(p["title"], "recon-all", p["steps"], cwd=sd))
    return _result(created, preview, warnings)


# ---------------------------------------------------------------- FastSurfer
@app.post("/api/fastsurfer")
def fastsurfer(body: dict = Body(...)):
    s = config.load()
    sd = _sd(body)
    rows = body.get("rows") or []
    if not rows:
        bad("Add at least one subject.")
    mode = body.get("mode", "full")
    warnings, preview = [], []
    if not s.get("FASTSURFER_HOME"):
        warnings.append("FASTSURFER_HOME is not set (Setup page).")
    for r in rows:
        name = _check_subject(r.get("subject"))
        t1 = os.path.expanduser((r.get("input") or "").strip())
        if mode != "surf_only" and not t1:
            bad(f"{name}: choose a T1 image.")
        if t1 and not Path(t1).exists():
            warnings.append(f"{name}: input file not found: {t1}")
        cmd = commands.fastsurfer(t1, sd, name, mode, _threads(body), bool(body.get("three_t", True)),
                                  body.get("device", "auto"), s.get("FS_LICENSE", ""), s.get("python", "python3"),
                                  bool(body.get("allow_root")), body.get("extra", ""))
        preview.append({"title": f"FastSurfer ({mode.replace('_', ' ')}): {name}", "steps": [cmd]})
    created = []
    if not body.get("dry_run"):
        for p in preview:
            created.append(jobs.create(p["title"], "fastsurfer", p["steps"], cwd=sd))
    return _result(created, preview, warnings)


# ---------------------------------------------------------------- longitudinal
@app.post("/api/longitudinal")
def longitudinal(body: dict = Body(...)):
    """action: base | long | pipeline (base, then every LONG once the base succeeds)."""
    sd = _sd(body)
    action = body.get("action", "pipeline")
    base = _check_subject(body.get("base"), "BASE name")
    tps = [_check_subject(t, "Time point") for t in (body.get("timepoints") or [])]
    threads = _threads(body)
    if action in ("base", "pipeline") and len(tps) < 2:
        bad("Select at least two time points for the BASE template.")
    if action == "long" and not tps:
        bad("Select at least one time point.")
    if base in tps:
        bad("The BASE name must differ from the time point names.")
    warnings = []
    if action == "long" and not (Path(sd) / base).is_dir():
        warnings.append(f"BASE '{base}' was not found in SUBJECTS_DIR.")
    preview = []
    if action in ("base", "pipeline"):
        preview.append({"title": f"Longitudinal BASE: {base}", "steps": [commands.long_base(base, tps, sd, threads)]})
    if action in ("long", "pipeline"):
        for tp in tps:
            preview.append({"title": f"Longitudinal LONG: {tp}.long.{base}",
                            "steps": [commands.long_long(tp, base, sd, bool(body.get("qcache", True)), threads)]})
    created = []
    if not body.get("dry_run"):
        base_job = None
        for p in preview:
            dep = [base_job["id"]] if base_job and "LONG" in p["title"] else []
            j = jobs.create(p["title"], "longitudinal", p["steps"], cwd=sd, depends_on=dep)
            if "BASE" in p["title"]:
                base_job = j
            created.append(j)
    return _result(created, preview, warnings)


# ---------------------------------------------------------------- ROI stats tables
@app.post("/api/stats")
def stats(body: dict = Body(...)):
    sd = _sd(body)
    subs = [_check_subject(x) for x in (body.get("subjects") or [])]
    if not subs:
        bad("Select at least one subject.")
    out_dir = os.path.expanduser((body.get("out_dir") or "").strip())
    if not out_dir:
        bad("Choose an output folder.")
    name = _check_subject(body.get("name"), "Table name")
    fmt = body.get("format", "excel")
    if fmt not in ("excel", "csv", "text"):
        bad("Unknown format.")
    kind = body.get("kind", "aseg")
    ext = {"excel": ".xlsx", "csv": ".csv", "text": ".txt"}[fmt]
    preview, outputs = [], []
    if kind == "aseg":
        tmp = f"{out_dir}/.{name}.aseg.tmp.txt"
        stem = f"{out_dir}/{name}"
        steps = [commands.aseg_table(subs, body.get("meas", "volume"), tmp, body.get("skip_missing", True)),
                 commands.table_convert(tmp, stem, fmt), f"rm -f {commands.q(tmp)}"]
        preview.append({"title": f"Segmentation table: {name}", "steps": steps})
        outputs.append(stem + ext)
    else:
        hemis = ["lh", "rh"] if body.get("hemi", "lh") == "both" else [body.get("hemi", "lh")]
        parc = body.get("parc", "aparc")
        meas = body.get("meas", "thickness")
        for h in hemis:
            suffix = f"_{h}" if len(hemis) > 1 else ""
            tmp = f"{out_dir}/.{name}{suffix}.aparc.tmp.txt"
            stem = f"{out_dir}/{name}{suffix}"
            steps = [commands.aparc_table(subs, h, meas, parc, tmp, body.get("skip_missing", True)),
                     commands.table_convert(tmp, stem, fmt), f"rm -f {commands.q(tmp)}"]
            preview.append({"title": f"Parcellation table ({h} {parc} {meas}): {name}{suffix}", "steps": steps})
            outputs.append(stem + ext)
    created = []
    if not body.get("dry_run"):
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        for p, o in zip(preview, outputs):
            created.append(jobs.create(p["title"], "stats", p["steps"], cwd=out_dir, outputs={"table": o}))
    return _result(created, preview)


@app.get("/api/table")
def table_preview(path: str):
    if not Path(path).is_file():
        bad("File not found.")
    return tables.read_any(path)


# ---------------------------------------------------------------- FSGD
def _sd_or_empty() -> str:
    return config.load().get("SUBJECTS_DIR", "")


@app.post("/api/fsgd/build")
def fsgd_build(body: dict = Body(...)):
    title = (body.get("title") or "").strip()
    classes = [c.strip() for c in body.get("classes", []) if c.strip()]
    variables = [v.strip() for v in body.get("variables", []) if v.strip()]
    inputs = [[str(x).strip() for x in r] for r in body.get("inputs", []) if any(str(x).strip() for x in r)]
    res = fsgd.validate(title, classes, variables, inputs, _sd_or_empty())
    if body.get("save") and res["ok"]:
        out_dir = (body.get("out_dir") or "").strip()
        if not out_dir:
            bad("Choose an output folder.")
        res["path"] = fsgd.write(res, os.path.expanduser(out_dir))
    res["text"] = fsgd.to_text(title, classes, variables, inputs)
    return res


@app.get("/api/fsgd/read")
def fsgd_read(path: str):
    p = Path(path)
    if not p.is_file():
        bad("File not found.")
    if p.suffix.lower() in (".xlsx", ".xls", ".csv"):
        res = fsgd.parse_rows(fsgd.sheet_rows(path), _sd_or_empty())
    else:
        res = fsgd.parse_rows(fsgd.read_file(path), _sd_or_empty())
    res["path"] = str(p)
    return res


@app.post("/api/fsgd/from-sheet")
def fsgd_from_sheet(body: dict = Body(...)):
    """A spreadsheet already laid out like an FSGD file -> .fsgd"""
    path = body.get("path", "")
    if not Path(path).is_file():
        bad("Choose the input spreadsheet.")
    out_dir = (body.get("out_dir") or "").strip() or str(Path(path).parent)
    rows = fsgd.sheet_rows(path)
    if body.get("validate", True):
        res = fsgd.parse_rows(rows, _sd_or_empty())
        if res["ok"]:
            res["path"] = fsgd.write(res, out_dir, Path(path).stem)
        return res
    # Convert as-is (v1's "Convert without File Validation")
    text = "\n".join("\t".join(fsgd._clean(c) for c in r if fsgd._clean(c) != "") for r in rows) + "\n"
    out = Path(out_dir) / f"{Path(path).stem}.fsgd"
    out.write_text(text)
    return {"ok": True, "errors": [], "warnings": ["Written without validation."], "path": str(out)}


@app.get("/api/fsgd/columns")
def fsgd_columns(path: str):
    if not Path(path).is_file():
        bad("File not found.")
    df = fsgd.read_sheet(path, header=True)
    head = df.head(8)
    return {"columns": [str(c) for c in df.columns],
            "rows": head.where(head.notna(), "").values.tolist(), "total_rows": int(len(df))}


@app.post("/api/fsgd/from-raw")
def fsgd_from_raw(body: dict = Body(...)):
    title = (body.get("title") or "").strip()
    res = fsgd.from_raw(body.get("path", ""), title, body.get("subject_col", ""), body.get("class_col", ""),
                        body.get("var_cols") or [], _sd_or_empty())
    if body.get("save") and res["ok"]:
        out_dir = (body.get("out_dir") or "").strip()
        if not out_dir:
            bad("Choose an output folder.")
        res["path"] = fsgd.write(res, os.path.expanduser(out_dir))
    if res.get("classes") is not None:
        res["text"] = fsgd.to_text(res["title"], res["classes"], res["variables"], res["inputs"])
    return res


# ---------------------------------------------------------------- contrasts
def _design(body: dict) -> tuple[list[str], list[str]]:
    if body.get("fsgd"):
        res = fsgd_read(body["fsgd"])
        if not res["classes"]:
            bad("Could not read classes from the FSGD file.")
        return res["classes"], res["variables"]
    n_class = int(body.get("n_classes") or 2)
    n_var = int(body.get("n_variables") or 0)
    return [f"Group{i + 1}" for i in range(n_class)], [f"Var{i + 1}" for i in range(n_var)]


@app.post("/api/contrast/design")
def contrast_design(body: dict = Body(...)):
    classes, variables = _design(body)
    mode = body.get("mode", "dods")
    return {"classes": classes, "variables": variables, "mode": mode,
            "labels": contrast.regressor_labels(classes, variables, mode),
            "hypotheses": contrast.hypotheses(classes, variables, mode)}


@app.post("/api/contrast/save")
def contrast_save(body: dict = Body(...)):
    out_dir = (body.get("out_dir") or "").strip()
    if not out_dir:
        bad("Choose an output folder.")
    name = _check_subject(body.get("name"), "Contrast name")
    try:
        matrix = [[float(x or 0) for x in row] for row in body.get("matrix", [])]
    except (TypeError, ValueError):
        bad("Every contrast cell must be a number.")
    path = contrast.write(matrix, os.path.expanduser(out_dir), name)
    return {"path": path, "text": contrast.to_text(matrix)}


@app.get("/api/contrast/read")
def contrast_read(path: str):
    if not Path(path).is_file():
        bad("File not found.")
    return {"path": path, "matrix": contrast.read(path)}


# ---------------------------------------------------------------- group analysis
@app.post("/api/group")
def group(body: dict = Body(...)):
    """mris_preproc -> mri_glmfit -> mri_glmfit-sim, one chain per hemisphere."""
    sd = _sd(body)
    fsgd_path = body.get("fsgd", "")
    if not Path(fsgd_path).is_file():
        bad("Choose an FSGD file.")
    parsed = fsgd_read(fsgd_path)
    exp = parsed["title"] or Path(fsgd_path).stem
    exp_dir = f"{sd}/{exp}"
    hemis = [h for h in body.get("hemis", ["lh"]) if h in ("lh", "rh")]
    if not hemis:
        bad("Choose a hemisphere.")
    steps_on = body.get("steps", {"preproc": True, "glmfit": True, "sim": False})
    meas = body.get("meas", "thickness")
    fwhm = int(body.get("fwhm", 10))
    target = body.get("target", "fsaverage")
    mode = body.get("mode", "dods")
    contrasts = [c for c in body.get("contrasts", []) if c]
    warnings = list(parsed["warnings"])
    if not parsed["ok"]:
        warnings.append("FSGD has problems: " + " ".join(parsed["errors"][:3]))
    if steps_on.get("glmfit"):
        if not contrasts:
            bad("Add at least one contrast (.mtx) for mri_glmfit.")
        width = contrast.n_regressors(len(parsed["classes"]), len(parsed["variables"]), mode)
        for c in contrasts:
            try:
                m = contrast.read(c)
            except (OSError, ValueError):
                bad(f"Cannot read contrast {c}.")
            if m and len(m[0]) != width:
                warnings.append(f"{Path(c).name} has {len(m[0])} columns but a {mode.upper()} design with this FSGD "
                                f"has {width} regressors.")
    preview = []
    for h in hemis:
        y = body.get("y", {}).get(h) or f"{exp_dir}/{commands.preproc_output(h, exp, meas, fwhm)}"
        glmdir = f"{exp_dir}/{commands.glmdir_name(h, exp)}"
        chain = []
        if steps_on.get("preproc"):
            chain.append({"title": f"mris_preproc: {h}.{exp} ({meas}, fwhm {fwhm})", "kind": "preproc",
                          "steps": commands.mris_preproc(fsgd_path, exp, h, meas, fwhm, bool(body.get("cached")), target),
                          "outputs": {"y": y}})
        if steps_on.get("glmfit"):
            chain.append({"title": f"mri_glmfit: {h}.{exp} ({mode.upper()})", "kind": "glmfit",
                          "steps": [commands.mri_glmfit(y, fsgd_path, mode, contrasts, h, glmdir, target)],
                          "outputs": {"glmdir": glmdir}})
        if steps_on.get("sim"):
            chain.append({"title": f"mri_glmfit-sim: {h}.{exp}", "kind": "glmfit-sim",
                          "steps": [commands.glmfit_sim(glmdir, str(body.get("sim_threshold", "4")),
                                                        body.get("sim_sign", "abs"), float(body.get("sim_cwp", 0.05)),
                                                        bool(body.get("sim_2spaces", True)))],
                          "outputs": {"glmdir": glmdir}})
        preview.append({"hemi": h, "y": y, "glmdir": glmdir, "chain": chain})
    if not any(p["chain"] for p in preview):
        bad("Select at least one step to run.")
    created = []
    if not body.get("dry_run"):
        for p in preview:
            prev = None
            for item in p["chain"]:
                j = jobs.create(item["title"], item["kind"], item["steps"], cwd=exp_dir,
                                depends_on=[prev["id"]] if prev else [], outputs=item["outputs"])
                created.append(j)
                prev = j
    flat = [{"title": i["title"], "steps": i["steps"]} for p in preview for i in p["chain"]]
    return {"jobs": created, "preview": flat, "warnings": warnings, "experiment": exp, "exp_dir": exp_dir,
            "y": {p["hemi"]: p["y"] for p in preview}, "glmdirs": {p["hemi"]: p["glmdir"] for p in preview}}


@app.get("/api/glm-results")
def glm_results(path: str):
    """Contrast folders with significance maps inside a glmdir (or an experiment folder)."""
    root = Path(path)
    if not root.is_dir():
        bad("Folder not found.")
    glmdirs = [root] if (root / "y.fsgd").exists() or root.name.endswith(".glmdir") else \
        sorted(d for d in root.iterdir() if d.is_dir() and d.name.endswith(".glmdir"))
    out = []
    for g in glmdirs:
        hemi = "rh" if g.name.startswith("rh.") else "lh"
        for c in sorted(x for x in g.iterdir() if x.is_dir()):
            maps = sorted(str(m) for m in c.glob("*.mgz") if "sig" in m.name)
            if maps:
                out.append({"glmdir": str(g), "hemi": hemi, "contrast": c.name, "maps": maps})
    return {"results": out}


# ---------------------------------------------------------------- freeview
@app.post("/api/freeview")
def freeview(body: dict = Body(...)):
    s = config.load()
    mode = body.get("mode", "plain")
    if mode == "subject":
        sd = _sd(body)
        name = _check_subject(body.get("subject"))
        argv = commands.freeview_subject(f"{sd}/{name}")
    elif mode == "overlay":
        sd = _sd(body)
        argv = commands.freeview_overlay(sd, body.get("hemi", "lh"), body.get("overlay", ""),
                                         body.get("threshold", "2,5"), body.get("target", "fsaverage"))
    elif mode == "files":
        files = [f for f in body.get("files", []) if f]
        vols = [f for f in files if f.endswith((".mgz", ".mgh", ".nii", ".nii.gz"))]
        surfs = [f for f in files if f not in vols]
        argv = ["freeview"] + (["-v", *vols] if vols else []) + (["-f", *surfs] if surfs else [])
    else:
        argv = ["freeview"]
    env = system._fs_path_env(s)
    if body.get("dry_run"):
        return {"argv": argv}
    try:
        subprocess.Popen(
            ["bash", "-c", 'if [ -f "$FREESURFER_HOME/SetUpFreeSurfer.sh" ]; then source '
             '"$FREESURFER_HOME/SetUpFreeSurfer.sh" >/dev/null; fi; exec "$@"', "freeview", *argv],
            env=env, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        bad(f"Could not start Freeview: {e}")
    return {"argv": argv, "started": True}


@app.post("/api/open")
def open_path(body: dict = Body(...)):
    p = Path(os.path.expanduser(body.get("path", "")))
    if not p.exists():
        bad("Path not found.")
    try:
        subprocess.Popen(["xdg-open", str(p)], start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        bad(f"Could not open: {e}")
    return {"ok": True}


# ---------------------------------------------------------------- jobs
@app.get("/api/jobs")
def jobs_list():
    return {"jobs": jobs.list_jobs()}


@app.get("/api/jobs/{jid}")
def job_get(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "No such job")
    return j


@app.get("/api/jobs/{jid}/log")
def job_log(jid: str, offset: int = 0):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "No such job")
    out = jobs.read_log(jid, offset)
    out["status"] = j["status"]
    return out


@app.get("/api/jobs/{jid}/script", response_class=PlainTextResponse)
def job_script(jid: str):
    return jobs.script_text(jid)


@app.post("/api/jobs/{jid}/cancel")
def job_cancel(jid: str):
    j = jobs.cancel(jid)
    if not j:
        raise HTTPException(404, "No such job")
    return j


@app.post("/api/jobs/{jid}/rerun")
def job_rerun(jid: str):
    j = jobs.rerun(jid)
    if not j:
        raise HTTPException(404, "No such job")
    return j


@app.delete("/api/jobs/{jid}")
def job_delete(jid: str):
    if not jobs.delete(jid):
        bad("Only finished jobs can be removed.")
    return {"ok": True}


@app.post("/api/jobs/clear")
def jobs_clear():
    return {"removed": jobs.clear_finished()}


# ---------------------------------------------------------------- setup / install
@app.get("/api/setup/options")
def setup_options():
    return {"os": system.os_release().get("PRETTY_NAME", ""), "ubuntu": system.ubuntu_major(),
            "freesurfer": system.install_options(), "terminal": bool(system.terminal_cmd())}


def _install(script: str, name: str, action: str, settings_update: dict, apply: bool, kind: str):
    path = config.TEMP_DIR / name
    path.write_text(script)
    path.chmod(0o755)
    out = {"script": script, "path": str(path), "settings": settings_update}
    if action == "terminal":
        if not system.open_in_terminal(str(path)):
            bad("No terminal emulator found. Run the script yourself: bash " + str(path))
        out["opened"] = True
    elif action == "job":
        out["job"] = jobs.create(f"Install {kind}", "install", [f"bash {commands.q(str(path))}"])
    if apply and action != "script":
        config.save({k: v for k, v in settings_update.items() if v})
    return out


@app.post("/api/setup/freesurfer")
def setup_freesurfer(body: dict = Body(...)):
    if not body.get("option"):
        bad("Choose a FreeSurfer package.")
    if not body.get("install_dir"):
        bad("Choose a download folder.")
    script, upd = system.freesurfer_install_script(body["option"], body["install_dir"], body.get("license", ""),
                                                   body.get("subjects_dir", ""), bool(body.get("bashrc", True)))
    return _install(script, "install_freesurfer.sh", body.get("action", "script"), upd,
                    bool(body.get("apply", True)), "FreeSurfer")


@app.post("/api/setup/fastsurfer")
def setup_fastsurfer(body: dict = Body(...)):
    if not body.get("install_dir"):
        bad("Choose an install folder.")
    script, upd = system.fastsurfer_install_script(body["install_dir"], config.load().get("python", "python3"),
                                                   bool(body.get("bashrc", True)))
    return _install(script, "install_fastsurfer.sh", body.get("action", "script"), upd,
                    bool(body.get("apply", True)), "FastSurfer")
