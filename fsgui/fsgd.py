"""FreeSurfer Group Descriptor (FSGD) files: build, parse, validate, convert.

Layout written by this module (tab separated, Unix line endings):

    GroupDescriptorFile 1
    Title  <experiment>
    Class  <class 1>
    Class  <class 2>
    Variables  <var 1> <var 2> ...
    Input  <subject> <class> <value 1> <value 2> ...
"""
from __future__ import annotations

import math
import re
from pathlib import Path

import pandas as pd

NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")


def _num(s: str) -> bool:
    try:
        return math.isfinite(float(s))
    except (TypeError, ValueError):
        return False


def validate(title: str, classes: list[str], variables: list[str], inputs: list[list[str]],
             subjects_dir: str = "", extra_errors: list[str] | None = None,
             extra_warnings: list[str] | None = None) -> dict:
    errors = list(extra_errors or [])
    warnings = list(extra_warnings or [])
    if not title:
        errors.append("Title is missing.")
    elif not NAME_RE.match(title):
        errors.append(f"Title '{title}' should contain only letters, numbers, '_', '-' or '.' (no spaces).")
    if not classes:
        errors.append("No Class lines were found; at least one class is needed.")
    dup = sorted({c for c in classes if classes.count(c) > 1})
    if dup:
        errors.append(f"Class names are repeated: {', '.join(dup)}.")
    for c in classes:
        if not NAME_RE.match(c):
            errors.append(f"Class name '{c}' contains spaces or unusual characters.")
    dupv = sorted({v for v in variables if variables.count(v) > 1})
    if dupv:
        errors.append(f"Variable names are repeated: {', '.join(dupv)}.")
    for v in variables:
        if not NAME_RE.match(v):
            errors.append(f"Variable name '{v}' contains spaces or unusual characters.")

    if len(inputs) < 3:
        errors.append(f"Only {len(inputs)} Input line(s); at least 3 subjects are needed.")
    seen: dict[str, int] = {}
    used = set()
    for i, row in enumerate(inputs, 1):
        if len(row) < 2 or not row[0] or not row[1]:
            errors.append(f"Input {i}: subject and class are both required.")
            continue
        subj, cls, vals = row[0], row[1], row[2:]
        seen[subj] = seen.get(subj, 0) + 1
        used.add(cls)
        if cls not in classes:
            errors.append(f"Input {i} ({subj}): class '{cls}' is not declared in a Class line.")
        if len(vals) != len(variables):
            errors.append(f"Input {i} ({subj}): has {len(vals)} value(s) but {len(variables)} variable(s) are declared.")
        for v, name in zip(vals, variables):
            if not _num(v):
                errors.append(f"Input {i} ({subj}): value '{v}' for {name} is not a number.")
    for s, n in seen.items():
        if n > 1:
            errors.append(f"Subject '{s}' is listed {n} times.")
    for c in classes:
        if c not in used:
            errors.append(f"Class '{c}' has no subjects.")

    n_dods = len(classes) * (len(variables) + 1)
    if inputs and len(inputs) <= n_dods:
        warnings.append(
            f"{len(inputs)} subjects for {n_dods} DODS regressors: the model needs more subjects than regressors.")
    if subjects_dir and Path(subjects_dir).is_dir():
        missing = [s for s in seen if not (Path(subjects_dir) / s).is_dir()]
        if missing:
            more = f" (+{len(missing) - 8} more)" if len(missing) > 8 else ""
            warnings.append(f"Not found in SUBJECTS_DIR: {', '.join(missing[:8])}{more}.")
    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "title": title,
        "classes": classes,
        "variables": variables,
        "inputs": inputs,
        "n_subjects": len(inputs),
    }


def to_text(title: str, classes: list[str], variables: list[str], inputs: list[list[str]]) -> str:
    lines = ["GroupDescriptorFile 1", f"Title\t{title}"]
    lines += [f"Class\t{c}" for c in classes]
    if variables:
        lines.append("Variables\t" + "\t".join(variables))
    for row in inputs:
        lines.append("Input\t" + "\t".join(str(x) for x in row))
    return "\n".join(lines) + "\n"


def _clean(cell) -> str:
    if cell is None:
        return ""
    if isinstance(cell, float):
        if math.isnan(cell):
            return ""
        if cell.is_integer():
            return str(int(cell))
    return str(cell).strip()


def parse_rows(rows: list[list[str]], subjects_dir: str = "") -> dict:
    """Parse FSGD content given as rows of cells (from a .fsgd file or a spreadsheet)."""
    errors: list[str] = []
    warnings: list[str] = []
    rows = [[_clean(c) for c in r] for r in rows]
    rows = [[c for c in r if c != ""] for r in rows]
    rows = [r for r in rows if r and not r[0].startswith("#")]
    title, classes, variables, inputs = "", [], [], []
    has_header = False
    positions: dict[str, list[int]] = {}
    for i, r in enumerate(rows):
        tag = r[0]
        low = tag.lower()
        # "Title exp" may arrive as one cell from a spreadsheet
        if " " in tag and low.split(" ", 1)[0] in ("title", "class", "groupdescriptorfile", "variables", "input"):
            r = tag.split() + r[1:]
            tag, low = r[0], r[0].lower()
        positions.setdefault(low, []).append(i)
        if low == "groupdescriptorfile":
            has_header = True
            if r[1:2] != ["1"]:
                warnings.append("Header should read 'GroupDescriptorFile 1'.")
        elif low == "title":
            if len(r) < 2:
                errors.append("Title tag is empty.")
            else:
                title = r[1]
                if len(r) > 2:
                    errors.append("Title must be a single word (no spaces).")
        elif low == "class":
            if len(r) < 2:
                errors.append(f"Line {i + 1}: Class tag is empty.")
            else:
                classes.append(r[1])
        elif low == "variables":
            variables = r[1:]
            if not variables:
                errors.append("Variables tag has no names.")
        elif low == "input":
            inputs.append(r[1:])
        elif low in ("measurementname", "defaultvariable", "demeanflag", "rescaleflag", "nuisancevariables"):
            pass  # valid optional FSGD tags
        else:
            errors.append(f"Line {i + 1}: unknown tag '{tag}'.")
    if not has_header:
        errors.append("Missing 'GroupDescriptorFile 1' header.")
    elif positions.get("groupdescriptorfile", [0])[0] != 0:
        warnings.append("'GroupDescriptorFile 1' should be the first line.")
    if len(positions.get("title", [])) > 1:
        errors.append("More than one Title line.")
    if inputs and positions.get("variables") and positions["variables"][0] > positions["input"][0]:
        errors.append("The Variables line must come before the Input lines.")
    if inputs and not variables and any(len(r) > 2 for r in inputs):
        errors.append("Input lines have extra values but there is no Variables line.")
    return validate(title, classes, variables, inputs, subjects_dir, errors, warnings)


def read_file(path: str) -> list[list[str]]:
    text = Path(path).read_text(errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    return [line.split() for line in text.split("\n") if line.strip()]


def read_sheet(path: str, header: bool) -> pd.DataFrame:
    p = Path(path)
    kw = {"dtype": str, "header": 0 if header else None}
    if p.suffix.lower() == ".csv":
        return pd.read_csv(p, **kw)
    if p.suffix.lower() in (".txt", ".tsv", ".fsgd"):
        return pd.read_csv(p, sep="\t", **kw)
    return pd.read_excel(p, **kw)


def sheet_rows(path: str) -> list[list[str]]:
    df = read_sheet(path, header=False)
    return df.where(df.notna(), "").values.tolist()


def from_raw(path: str, title: str, subject_col: str, class_col: str, var_cols: list[str],
             subjects_dir: str = "") -> dict:
    """Build an FSGD from an ordinary table with one row per subject."""
    df = read_sheet(path, header=True)
    df.columns = [str(c).strip() for c in df.columns]
    missing = [c for c in [subject_col, class_col, *var_cols] if c not in df.columns]
    if missing:
        return validate(title, [], [], [], extra_errors=[f"Column not found: {', '.join(missing)}."])
    sub = df[[subject_col, class_col, *var_cols]].copy()
    before = len(sub)
    sub = sub.dropna()
    warnings = []
    if len(sub) != before:
        warnings.append(f"{before - len(sub)} row(s) with empty cells were left out.")
    classes = list(dict.fromkeys(_clean(c) for c in sub[class_col]))
    inputs = [[_clean(x) for x in row] for row in sub.values.tolist()]
    return validate(title, classes, list(var_cols), inputs, subjects_dir, extra_warnings=warnings)


def write(result: dict, out_dir: str, name: str = "") -> str:
    name = name or result["title"]
    out = Path(out_dir) / f"{name}.fsgd"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(to_text(result["title"], result["classes"], result["variables"], result["inputs"]))
    return str(out)
