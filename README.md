<div align="center">
  <img src="https://github.com/tajerian/FreeSurfer_GUI/blob/master/graphics/logo.png?raw=true" width="280" height="215">
  <h1 align="center">FreeSurfer GUI</h1>
  <p align="center">An open-source GUI suite for processing human brain MRI using the FreeSurfer package</p>
</div>

Version 2 runs in your web browser. A small Python server on your own machine runs FreeSurfer and FastSurfer, and the page shows you the exact command before it runs and the live log while it runs.

<p align="center">
  <img src="https://github.com/tajerian/FreeSurfer_GUI/blob/master/graphics/FSGUI_v2.png?raw=true">
</p>

## What it does

- **Cortical reconstruction**: `recon-all` for one subject or a whole folder of T1 images, fully automated or one stage at a time after manual edits.
- **FastSurfer**: segmentation and surfaces, on GPU or CPU.
- **Longitudinal**: BASE template and LONG runs. The LONG jobs wait automatically until the BASE has finished.
- **Group analysis**:
  - Build the FSGD file in the page, from a subject table (Excel/CSV), or from an FSGD-style spreadsheet, and check an existing file for mistakes.
  - Write contrasts by picking a question in plain language or by filling in the matrix, using your real group and variable names.
  - Run `mris_preproc`, `mri_glmfit` and `mri_glmfit-sim` as a chain for each hemisphere.
  - Open the significance maps in Freeview.
- **ROI tables**: `asegstats2table` / `aparcstats2table` straight to Excel, CSV or text, with a preview.
- **Freeview**: the standard quality-check view of a subject in one click.
- **Jobs**: a queue with a limit on how many run at once. You get a live log, cancel and re-run for every job. Jobs keep running if you close the browser or stop the server.
- **Setup**: settings, an environment check, and installers for FreeSurfer (8.2.0, 8.1.0, 7.4.1) and FastSurfer.

## Requirements

Ubuntu (or another Linux) with Python 3.8+ (the default on Ubuntu 20.04 and newer) and a web browser. FreeSurfer can be installed from the Setup page.

```bash
git clone https://github.com/tajerian/FreeSurfer_GUI.git
cd FreeSurfer_GUI
pip install -r requirements.txt
```

## Running

```bash
python3 app.py
```

Your browser opens at `http://127.0.0.1:8765`. On first start, open **Setup** and check the FreeSurfer folder, your license file and `SUBJECTS_DIR`. If the old version (v1) was used before, its settings are picked up automatically.

Options:

```bash
python3 app.py --port 9000        # another port
python3 app.py --no-browser       # do not open a browser window
```

**On a lab server**, start it with `--no-browser` and open it from your laptop through an SSH tunnel:

```bash
ssh -L 8765:127.0.0.1:8765 you@server      # then open http://127.0.0.1:8765
```

The server only listens on this computer by default. It accepts requests only from the page it served (a per-launch token), because the page can run commands as you.

## Where things are kept

- `temp/settings.json`: your settings
- `temp/jobs/<id>/`: each job's script (`script.sh`), log (`log.txt`) and exit code

## Tests

```bash
pip install pytest
python3 -m pytest tests
```

The tests check the generated FreeSurfer commands, FSGD files and contrast matrices; they do not need FreeSurfer installed.

## The previous (tkinter) version

The original desktop version is still here and still runs:

```bash
sudo apt-get install python3-tk
pip install customtkinter pillow
python3 main.py
```

<p align="center">
  <img src="https://github.com/tajerian/FreeSurfer_GUI/blob/master/graphics/FSGUI.png?raw=true" width="600">
</p>

## Credits

Interface fonts: IBM Plex Sans and IBM Plex Mono (SIL Open Font License, see `web/fonts/OFL.txt`). Section colors come from FreeSurfer's `FreeSurferColorLUT.txt`.
