"""Tests that run without FreeSurfer installed:  python3 -m pytest tests"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fsgui import commands, contrast, fsgd  # noqa: E402


# ---------------------------------------------------------------- commands
def test_recon_all_full():
    cmd = commands.recon_all("sub01", "/sd", "/in/T1.nii.gz", "-all", "both", True, True, 4)
    assert cmd == "recon-all -all -i /in/T1.nii.gz -s sub01 -sd /sd -qcache -3T -threads 4"


def test_recon_all_later_stage_skips_import_and_qcache():
    cmd = commands.recon_all("sub01", "/sd", "/in/T1.nii.gz", "-autorecon2-wm", "lh", True, False, 1)
    assert "-i " not in cmd and "-qcache" not in cmd and "-hemi lh" in cmd


def test_paths_with_spaces_are_quoted():
    cmd = commands.recon_all("sub01", "/my data/sd", "/in/T1 scan.nii", "-all")
    assert "'/my data/sd'" in cmd and "'/in/T1 scan.nii'" in cmd


def test_long_base_uses_separate_tp_flags():
    # v1 wrote "-tpsub01"; recon-all needs "-tp sub01"
    assert commands.long_base("b", ["t1", "t2"], "/sd") == "recon-all -base b -tp t1 -tp t2 -all -sd /sd"


def test_preproc_cached_uses_qcache_names():
    (cmd,) = commands.mris_preproc("/x/e.fsgd", "e", "lh", "thickness", 5, cached=True)
    assert "--cache-in thickness.fwhm5.fsaverage" in cmd  # v1 produced fwhm05
    assert cmd.endswith("--out lh.e.thickness.5.mgh")


def test_preproc_uncached_smooths_and_skips_smoothing_at_zero():
    steps = commands.mris_preproc("/x/e.fsgd", "e", "rh", "area", 10, cached=False)
    assert len(steps) == 2 and "mri_surf2surf" in steps[1] and "--fwhm 10" in steps[1]
    assert len(commands.mris_preproc("/x/e.fsgd", "e", "rh", "area", 0, cached=False)) == 1


def test_glmfit_multiple_contrasts():
    cmd = commands.mri_glmfit("y.mgh", "e.fsgd", "DODS", ["a.mtx", "b.mtx"], "lh", "lh.e.glmdir")
    assert "e.fsgd dods" in cmd and cmd.count("--C ") == 2


def test_fastsurfer_single_call():
    cmd = commands.fastsurfer("/t1.nii", "/sd", "s1", "full", 8, True, "cuda", "/lic.txt")
    assert cmd.count("run_fastsurfer.sh") == 1 and "/content" not in cmd
    assert "--device cuda" in cmd and "--fs_license /lic.txt" in cmd


# ---------------------------------------------------------------- FSGD
def test_fsgd_roundtrip(tmp_path):
    inputs = [["s1", "A", "60"], ["s2", "A", "61"], ["s3", "B", "70"], ["s4", "B", "71"], ["s5", "A", "65"]]
    res = fsgd.validate("exp", ["A", "B"], ["age"], inputs)
    assert res["ok"], res["errors"]
    path = fsgd.write(res, str(tmp_path))
    text = Path(path).read_text()
    assert text.startswith("GroupDescriptorFile 1\nTitle\texp\nClass\tA\nClass\tB\nVariables\tage\nInput\ts1\tA\t60")
    again = fsgd.parse_rows(fsgd.read_file(path))
    assert again["ok"] and again["inputs"] == inputs


def test_fsgd_detects_common_mistakes():
    rows = [["Title", "x"], ["Class", "A"], ["Input", "s1", "A", "3"], ["Input", "s1", "B"]]
    errs = " ".join(fsgd.parse_rows(rows)["errors"])
    assert "GroupDescriptorFile" in errs and "not declared" in errs and "listed 2 times" in errs


def test_fsgd_windows_line_endings(tmp_path):
    p = tmp_path / "w.fsgd"
    p.write_bytes(b"GroupDescriptorFile 1\r\nTitle w\r\nClass A\r\nInput a A\r\nInput b A\r\nInput c A\r\n")
    assert fsgd.parse_rows(fsgd.read_file(str(p)))["ok"]


def test_fsgd_from_raw_table(tmp_path):
    csv = tmp_path / "p.csv"
    csv.write_text("ID,Dx,Age\ns1,AD,70\ns2,CN,71\ns3,AD,\ns4,CN,66\ns5,AD,72\n")
    res = fsgd.from_raw(str(csv), "ad", "ID", "Dx", ["Age"])
    assert res["ok"] and res["classes"] == ["AD", "CN"] and len(res["inputs"]) == 4
    assert any("left out" in w for w in res["warnings"])


# ---------------------------------------------------------------- contrasts
def test_regressor_order_dods_and_doss():
    assert contrast.regressor_labels(["A", "B"], ["age"], "dods") == ["A offset", "B offset", "age (A)", "age (B)"]
    assert contrast.n_regressors(3, 2, "dods") == 9 and contrast.n_regressors(3, 2, "doss") == 5


def test_hypotheses_have_right_width_and_three_group_f_test():
    for mode in ("dods", "doss"):
        for g in (1, 2, 3, 4):
            for v in (0, 1, 2):
                n = contrast.n_regressors(g, v, mode)
                for hy in contrast.hypotheses([f"G{i}" for i in range(g)], [f"v{i}" for i in range(v)], mode):
                    assert all(len(r) == n for r in hy["matrix"]), (mode, g, v, hy["question"])
    first = contrast.hypotheses(["A", "B", "C"], [], "dods")[0]
    assert first["test"] == "F" and first["matrix"] == [[1, -1, 0], [1, 0, -1]]


def test_dods_slope_contrast_targets_slope_columns():
    hy = {h["question"]: h["matrix"] for h in contrast.hypotheses(["A", "B", "C"], ["age"], "dods")}
    m = hy["Is age associated with the measure in C?"]
    assert m == [[0, 0, 0, 0, 0, 1]]


def test_contrast_write(tmp_path):
    path = contrast.write([[1, -1, 0.5]], str(tmp_path), "c1")
    assert Path(path).read_text() == "1 -1 0.5\n"
