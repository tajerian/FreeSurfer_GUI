"""Convert an asegstats2table / aparcstats2table output into Excel, CSV or text.

Run inside a job as:  python -m fsgui.tables <tablefile> <out_stem> <excel|csv|text>
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

import pandas as pd


def convert(tablefile: str, out_stem: str, fmt: str) -> str:
    df = pd.read_csv(tablefile, sep="\t")
    df.columns = [c.strip() for c in df.columns]
    stem = Path(out_stem)
    stem.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "excel":
        out = stem.with_suffix(".xlsx")
        df.to_excel(out, index=False)
    elif fmt == "csv":
        out = stem.with_suffix(".csv")
        df.to_csv(out, index=False)
    else:
        out = stem.with_suffix(".txt")
        if Path(tablefile).resolve() != out.resolve():
            shutil.copyfile(tablefile, out)
    return str(out)


def read_any(path: str, max_rows: int = 200) -> dict:
    """Preview of a table file (xlsx / csv / txt) for the browser."""
    p = Path(path)
    if p.suffix.lower() in (".xlsx", ".xls"):
        df = pd.read_excel(p)
    elif p.suffix.lower() == ".csv":
        df = pd.read_csv(p)
    else:
        df = pd.read_csv(p, sep="\t")
    return {
        "columns": [str(c) for c in df.columns],
        "rows": df.head(max_rows).astype(object).where(df.head(max_rows).notna(), "").values.tolist(),
        "total_rows": int(len(df)),
    }


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: python -m fsgui.tables <tablefile> <out_stem> <excel|csv|text>")
    out = convert(sys.argv[1], sys.argv[2], sys.argv[3])
    print(f"Wrote {out}")
