"""Contrast matrices (.mtx) for mri_glmfit.

Regressor order follows FreeSurfer's FSGD design matrices:
  DODS (different offset, different slope): one offset per class, then for each
        variable one slope per class  ->  n_class * (n_var + 1) columns.
  DOSS (different offset, same slope):      one offset per class, then one
        slope per variable            ->  n_class + n_var columns.
"""
from __future__ import annotations

from fractions import Fraction
from pathlib import Path


def n_regressors(n_class: int, n_var: int, mode: str) -> int:
    return n_class * (n_var + 1) if mode.lower() == "dods" else n_class + n_var


def regressor_labels(classes: list[str], variables: list[str], mode: str) -> list[str]:
    labels = [f"{c} offset" for c in classes]
    if mode.lower() == "dods":
        for v in variables:
            labels += [f"{v} ({c})" for c in classes]
    else:
        labels += [f"{v} slope" for v in variables]
    return labels


def fmt(x: float) -> str:
    if float(x).is_integer():
        return str(int(x))
    return f"{x:.6g}"


def to_text(matrix: list[list[float]]) -> str:
    return "\n".join(" ".join(fmt(v) for v in row) for row in matrix) + "\n"


def write(matrix: list[list[float]], out_dir: str, name: str) -> str:
    if not matrix or not matrix[0]:
        raise ValueError("The contrast matrix is empty.")
    width = len(matrix[0])
    if any(len(r) != width for r in matrix):
        raise ValueError("All contrast rows must have the same length.")
    if all(all(v == 0 for v in r) for r in matrix):
        raise ValueError("The contrast is all zeros.")
    out = Path(out_dir) / (name if name.endswith(".mtx") else f"{name}.mtx")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(to_text(matrix))
    return str(out)


def read(path: str) -> list[list[float]]:
    rows = []
    for line in Path(path).read_text().splitlines():
        if line.strip():
            rows.append([float(x) for x in line.split()])
    return rows


def _and(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def hypotheses(classes: list[str], variables: list[str], mode: str) -> list[dict]:
    """Common questions and the contrast that answers each one."""
    mode = mode.lower()
    G, V = len(classes), len(variables)
    n = n_regressors(G, V, mode)
    if mode == "doss" or V == 0:
        def slope(v: int, g: int) -> int:  # noqa: ARG001  (shared slope)
            return G + v
    else:
        def slope(v: int, g: int) -> int:
            return G * (v + 1) + g
    adj = f", controlling for {_and(variables)}" if V else ""
    avg = float(Fraction(1, G)) if G else 0
    out: list[dict] = []

    def vec(**idx_vals: float) -> list[float]:
        z = [0.0] * n
        for k, val in idx_vals.items():
            z[int(k[1:])] = val
        return z

    def add(question: str, rows: list[list[float]], test: str | None = None) -> None:
        out.append({"question": question, "matrix": rows, "test": test or ("t" if len(rows) == 1 else "F")})

    if G == 1:
        add(f"Is the mean of {classes[0]} different from zero{adj}?", [vec(i0=1)])
        for v, name in enumerate(variables):
            add(f"Is {name} associated with the measure?", [vec(**{f"i{slope(v, 0)}": 1})])
        return out

    if G == 2:
        a, b = classes
        add(f"Is {a} different from {b}{adj}? ({a} > {b} is positive)", [vec(i0=1, i1=-1)])
    else:
        add(f"Is there any difference among {_and(classes)}{adj}? (F-test)",
            [vec(i0=1, **{f"i{k}": -1}) for k in range(1, G)])
        for i in range(G):
            for j in range(i + 1, G):
                add(f"Is {classes[i]} different from {classes[j]}{adj}?",
                    [vec(**{f"i{i}": 1, f"i{j}": -1})])
    for g, c in enumerate(classes):
        add(f"Is the mean of {c} different from zero{adj}?", [vec(**{f"i{g}": 1})])
    add(f"Is the average of the group means different from zero{adj}?",
        [vec(**{f"i{g}": avg for g in range(G)})])

    for v, name in enumerate(variables):
        others = [x for x in variables if x != name]
        adj_v = f", controlling for {_and(others)}" if others else ""
        if mode == "dods":
            if G == 2:
                add(f"Does the {name} slope differ between {classes[0]} and {classes[1]}? (interaction)",
                    [vec(**{f"i{slope(v, 0)}": 1, f"i{slope(v, 1)}": -1})])
            else:
                add(f"Does the {name} slope differ among the groups? (interaction, F-test)",
                    [vec(**{f"i{slope(v, 0)}": 1, f"i{slope(v, k)}": -1}) for k in range(1, G)])
            for g, c in enumerate(classes):
                add(f"Is {name} associated with the measure in {c}{adj_v}?",
                    [vec(**{f"i{slope(v, g)}": 1})])
            add(f"Is {name} associated with the measure on average across groups{adj_v}?",
                [vec(**{f"i{slope(v, g)}": avg for g in range(G)})])
        else:
            add(f"Is {name} associated with the measure (same slope in all groups){adj_v}?",
                [vec(**{f"i{slope(v, 0)}": 1})])
    if mode == "doss":
        for i in range(V):
            for j in range(i + 1, V):
                add(f"Is the {variables[i]} slope different from the {variables[j]} slope?",
                    [vec(**{f"i{G + i}": 1, f"i{G + j}": -1})])
    return out
