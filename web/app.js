/* FreeSurfer GUI v2 — browser side. No build step, no external libraries. */
"use strict";

const TOKEN = document.querySelector('meta[name="fsgui-token"]').content;
let SETTINGS = {};
let SUBJECTS = null; // cached /api/subjects result
let JOBS = [];

// ------------------------------------------------------------------ utilities
async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body ? "POST" : "GET"), headers: { "X-FSGUI-Token": TOKEN } };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    throw new Error("Cannot reach the FreeSurfer GUI server. Is app.py still running?");
  }
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    let msg = data && data.detail ? data.detail : String(data);
    if (Array.isArray(msg)) msg = msg.map((d) => d.msg).join("; ");
    throw new Error(msg);
  }
  return data;
}
const qs = (o) => new URLSearchParams(o).toString();

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
function fill(el, ...kids) { el.replaceChildren(); append(el, kids); return el; }
function slot(fn, tag = "div", attrs = {}) {
  const el = h(tag, attrs);
  el.update = () => { el.replaceChildren(); append(el, [fn()]); };
  el.update();
  return el;
}
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
const store = {
  get(k, d) { try { const v = localStorage.getItem("fsgui." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("fsgui." + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
};
function formState(name, defaults) {
  const saved = store.get("form." + name, {});
  const st = Object.assign({}, defaults, saved);
  st.save = debounce(() => { const c = Object.assign({}, st); delete c.save; store.set("form." + name, c); }, 300);
  return st;
}
function toast(msg, kind = "") {
  const t = h("div", { class: "toast " + kind }, msg);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), kind === "error" ? 8000 : 4500);
}
function basename(p) { return (p || "").replace(/\/+$/, "").split("/").pop(); }
function dirname(p) { const s = (p || "").replace(/\/+$/, ""); return s.slice(0, s.lastIndexOf("/")) || "/"; }
function slug(s) { return (s || "").replace(/\.(nii\.gz|nii|mgz|mgh|dcm|img)$/i, "").replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, ""); }
function fmtSize(n) { if (n == null) return ""; const u = ["B", "KB", "MB", "GB"]; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + " " + u[i]; }
function fmtTime(iso) { if (!iso) return ""; const d = new Date(iso); return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
function duration(a, b) {
  if (!a) return "";
  const s = Math.max(0, ((b ? new Date(b) : new Date()) - new Date(a)) / 1000);
  if (s < 60) return Math.round(s) + " s";
  if (s < 3600) return Math.round(s / 60) + " min";
  return (s / 3600).toFixed(1) + " h";
}

// ------------------------------------------------------------------ form controls
function field(label, control, help) {
  return h("div", { class: "field" }, h("label", {}, label), control, help ? h("div", { class: "help" }, help) : null);
}
function textInput(st, key, attrs = {}, onChange) {
  return h("input", Object.assign({ type: "text", value: st[key] ?? "", spellcheck: "false" }, attrs, {
    onInput: (e) => { st[key] = e.target.value; st.save && st.save(); onChange && onChange(); },
  }));
}
function numInput(st, key, attrs = {}, onChange) {
  return h("input", Object.assign({ type: "number", value: st[key] ?? "" }, attrs, {
    onInput: (e) => { st[key] = e.target.value; st.save && st.save(); onChange && onChange(); },
  }));
}
function select(st, key, options, onChange) {
  return h("select", { onChange: (e) => { st[key] = e.target.value; st.save && st.save(); onChange && onChange(); } },
    options.map(([v, l]) => h("option", { value: v, selected: String(st[key]) === String(v) }, l)));
}
function checkbox(st, key, label, onChange, help) {
  return h("label", { class: "check" },
    h("input", { type: "checkbox", checked: !!st[key], onChange: (e) => { st[key] = e.target.checked; st.save && st.save(); onChange && onChange(); } }),
    h("span", {}, label, help ? h("div", { class: "help" }, help) : null));
}
function seg(st, key, options, onChange, label) {
  const wrap = h("div", { class: "seg", role: "group", "aria-label": label || key });
  const draw = () => {
    wrap.replaceChildren(...options.map(([v, l]) => h("button", {
      type: "button", "aria-pressed": String(st[key] === v),
      onClick: () => { st[key] = v; st.save && st.save(); draw(); onChange && onChange(); },
    }, l)));
  };
  draw();
  return wrap;
}
function pathInput(st, key, opts = {}, onChange) {
  const input = h("input", {
    type: "text", value: st[key] || "", placeholder: opts.placeholder || (opts.dir ? "/path/to/folder" : "/path/to/file"),
    spellcheck: "false", "aria-label": opts.label || key,
    onInput: (e) => { st[key] = e.target.value; st.save && st.save(); onChange && onChange(); },
  });
  const btn = h("button", {
    type: "button", class: "btn", onClick: async () => {
      const p = await browse({ dir: opts.dir, exts: opts.exts, start: st[key] || opts.start || SETTINGS.SUBJECTS_DIR, title: opts.title });
      if (p) { input.value = p; st[key] = p; st.save && st.save(); onChange && onChange(p); }
    },
  }, "Browse");
  return h("div", { class: "path" }, input, btn);
}
function tagsInput(list, onChange, placeholder) {
  const wrap = h("div", { class: "tags" });
  const draw = () => {
    const input = h("input", {
      type: "text", placeholder, spellcheck: "false",
      onKeydown: (e) => {
        const v = e.target.value.trim();
        if ((e.key === "Enter" || e.key === "," || e.key === "Tab") && v) {
          e.preventDefault();
          v.split(/[\s,]+/).filter(Boolean).forEach((x) => { if (!list.includes(x)) list.push(x); });
          draw(); onChange(); wrap.querySelector("input").focus();
        } else if (e.key === "Backspace" && !e.target.value && list.length) {
          list.pop(); draw(); onChange(); wrap.querySelector("input").focus();
        }
      },
      onBlur: (e) => {
        const v = e.target.value.trim();
        if (v) { v.split(/[\s,]+/).filter(Boolean).forEach((x) => { if (!list.includes(x)) list.push(x); }); draw(); onChange(); }
      },
    });
    wrap.replaceChildren(...list.map((t, i) => h("span", { class: "tag" }, t,
      h("button", { type: "button", "aria-label": "Remove " + t, onClick: () => { list.splice(i, 1); draw(); onChange(); } }, "×"))), input);
  };
  draw();
  return wrap;
}
function notices(res) {
  if (!res) return null;
  return [
    res.errors && res.errors.length ? h("div", { class: "notice error" }, h("strong", {}, res.errors.length === 1 ? "1 problem to fix" : res.errors.length + " problems to fix"), h("ul", {}, res.errors.map((e) => h("li", {}, e)))) : null,
    res.warnings && res.warnings.length ? h("div", { class: "notice warn" }, h("ul", {}, res.warnings.map((e) => h("li", {}, e)))) : null,
  ];
}

// ------------------------------------------------------------------ file browser dialog
function browse({ dir = false, exts = "", start = "", title = "" } = {}) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { "aria-label": title || (dir ? "Choose a folder" : "Choose a file") });
    let cur = null, selected = null;
    const pathBox = h("input", { type: "text", spellcheck: "false", "aria-label": "Path" });
    const crumbs = h("div", { class: "crumbs" });
    const shortcuts = h("div", { class: "row", style: "margin-top:8px" });
    const list = h("ul", { class: "fb-list" });
    const hint = h("span", { class: "help" });
    const finish = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    async function go(p) {
      try {
        const r = await api("/api/browse?" + qs({ path: p || "", exts, dirs_only: dir }));
        cur = r.path; selected = null;
        pathBox.value = cur;
        crumbs.replaceChildren(...cur.split("/").filter(Boolean).reduce((acc, part, i, arr) => {
          const full = "/" + arr.slice(0, i + 1).join("/");
          if (i) acc.push(h("span", {}, "/"));
          acc.push(h("button", { type: "button", onClick: () => go(full) }, part));
          return acc;
        }, [h("button", { type: "button", onClick: () => go("/") }, "/")]).slice(0));
        shortcuts.replaceChildren(...r.shortcuts.map((s) => h("button", { type: "button", class: "btn small", onClick: () => go(s.path) }, s.name)));
        const items = [];
        if (r.parent) items.push(h("li", {}, h("button", { type: "button", onDblclick: () => go(r.parent), onClick: () => go(r.parent) }, h("span", { class: "fb-icon" }, "↰"), "..")));
        for (const e of r.entries) {
          const b = h("button", {
            type: "button", "aria-selected": "false",
            onClick: () => {
              if (e.is_dir) { go(e.path); return; }
              list.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", "false"));
              b.setAttribute("aria-selected", "true"); selected = e.path; pathBox.value = e.path;
            },
            onDblclick: () => { if (!e.is_dir) finish(e.path); },
          }, h("span", { class: "fb-icon" }, e.is_dir ? "▸" : "·"), e.name, h("span", { class: "fb-size" }, e.is_dir ? "" : fmtSize(e.size)));
          items.push(h("li", {}, b));
        }
        if (!r.entries.length) items.push(h("li", { class: "empty" }, dir ? "No sub-folders here." : "Nothing here matches " + (exts || "the filter") + "."));
        list.replaceChildren(...items);
        hint.textContent = exts && !dir ? "Showing " + exts.split(",").join(", ") : "";
      } catch (err) { toast(err.message, "error"); }
    }
    const choose = () => {
      const v = pathBox.value.trim();
      if (dir) finish(v || cur);
      else if (v && v !== cur) finish(v);
      else toast("Pick a file first.");
    };
    dlg.append(
      h("div", { class: "dlg-head" }, h("h3", {}, title || (dir ? "Choose a folder" : "Choose a file")), crumbs, shortcuts),
      h("div", { class: "dlg-body" }, list),
      h("div", { class: "dlg-foot" },
        h("div", { style: "flex:1;display:grid;gap:4px" }, pathBox, hint),
        dir ? h("button", { type: "button", class: "btn", onClick: async () => {
          const name = prompt("New folder name");
          if (name) { try { const r = await api("/api/mkdir", { body: { path: cur + "/" + name } }); go(r.path); } catch (e) { toast(e.message, "error"); } }
        } }, "New folder") : null,
        h("button", { type: "button", class: "btn", onClick: () => finish(null) }, "Cancel"),
        h("button", { type: "button", class: "btn primary", onClick: choose }, dir ? "Use this folder" : "Choose")),
    );
    pathBox.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(pathBox.value); } });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
    document.body.append(dlg);
    dlg.showModal();
    go(start);
  });
}

// ------------------------------------------------------------------ subjects
async function loadSubjects(force) {
  if (SUBJECTS && !force) return SUBJECTS;
  try { SUBJECTS = await api("/api/subjects"); } catch (e) { SUBJECTS = { subjects: [], error: e.message }; }
  return SUBJECTS;
}
const STATUS_TEXT = { done: "finished", running: "running", error: "stopped with an error", partial: "incomplete", unknown: "unknown" };

function subjectPicker(selected, onChange, { filter = () => true, hideTemplates = true } = {}) {
  const st = { q: "", templates: !hideTemplates };
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Subjects" });
  const info = h("div", { class: "help" });
  let visible = [];
  async function draw(force) {
    const r = await loadSubjects(force);
    if (r.error) { chips.replaceChildren(h("div", { class: "notice warn" }, r.error)); return; }
    const q = st.q.toLowerCase();
    visible = r.subjects.filter((s) => filter(s) && (st.templates || !s.template) && s.name.toLowerCase().includes(q));
    chips.replaceChildren(...(visible.length ? visible.map((s) => h("button", {
      type: "button", class: "chip", "aria-pressed": String(selected.includes(s.name)), title: s.name + ": " + STATUS_TEXT[s.status],
      onClick: (e) => {
        const i = selected.indexOf(s.name);
        if (i >= 0) selected.splice(i, 1); else selected.push(s.name);
        e.currentTarget.setAttribute("aria-pressed", String(i < 0));
        count(); onChange();
      },
    }, h("span", { class: "dot " + s.status }), s.name)) : [h("div", { class: "empty" }, r.subjects.length ? "No subjects match." : "No processed subjects in " + r.sd + " yet.")]));
    count();
  }
  const count = () => { info.textContent = selected.length + " selected of " + visible.length + " shown"; };
  const tools = h("div", { class: "picker-tools" },
    h("input", { type: "text", placeholder: "Filter by name", "aria-label": "Filter subjects", onInput: (e) => { st.q = e.target.value; draw(); } }),
    h("button", { type: "button", class: "btn small", onClick: () => { visible.forEach((s) => { if (!selected.includes(s.name)) selected.push(s.name); }); draw(); onChange(); } }, "Select shown"),
    h("button", { type: "button", class: "btn small", onClick: () => { selected.splice(0); draw(); onChange(); } }, "Clear"),
    h("button", { type: "button", class: "btn small", onClick: () => draw(true) }, "Refresh"),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: st.templates, onChange: (e) => { st.templates = e.target.checked; draw(); } }), "Show fsaverage and templates"),
    h("span", { class: "spacer" }), info);
  const legend = h("div", { class: "legend" }, ["done", "partial", "running", "error"].map((k) => h("span", {}, h("span", { class: "dot " + k }), STATUS_TEXT[k])));
  draw();
  return h("div", {}, tools, chips, h("div", { style: "margin-top:8px" }, legend));
}

// ------------------------------------------------------------------ command strip
function highlight(cmd) {
  const out = [];
  const toks = cmd.match(/'[^']*'|"[^"]*"|\S+/g) || [];
  toks.forEach((t, i) => {
    if (i) out.push(" ");
    let cls = "";
    if (i === 0) cls = "tok-prog";
    else if (/^--?[A-Za-z0-9]/.test(t)) cls = "tok-flag";
    else if (t.includes("/")) cls = "tok-path";
    out.push(cls ? h("span", { class: cls }, t) : t);
  });
  return out;
}
function commandStrip({ endpoint, body, runLabel, onQueued }) {
  const cmds = h("pre", { class: "cmds", "aria-live": "polite" });
  const msg = h("div", { class: "msg" });
  const runBtn = h("button", { type: "button", class: "btn primary" }, "Run");
  const copyBtn = h("button", { type: "button", class: "btn", title: "Copy the commands" }, "Copy");
  let last = null, seq = 0;
  async function refresh() {
    const my = ++seq;
    let b;
    try { b = body(); } catch (e) { show(null, e.message); return; }
    try {
      const r = await api(endpoint, { body: Object.assign({}, b, { dry_run: true }) });
      if (my === seq) show(r, null);
    } catch (e) { if (my === seq) show(null, e.message); }
  }
  function show(r, err) {
    last = r;
    cmds.replaceChildren();
    msg.replaceChildren();
    msg.className = "msg";
    if (err) {
      msg.textContent = err;
      runBtn.disabled = true;
      runBtn.textContent = "Run";
      return;
    }
    const jobs = r.preview || [];
    jobs.forEach((j) => {
      if (jobs.length > 1) cmds.append(h("span", { class: "job-label" }, "# " + j.title));
      j.steps.forEach((s) => cmds.append(h("span", { class: "prompt" }, "$ "), ...highlight(s), "\n"));
    });
    if (r.warnings && r.warnings.length) {
      msg.className = "msg warn";
      msg.append(...r.warnings.map((w) => h("div", {}, w)));
    }
    runBtn.disabled = !jobs.length;
    runBtn.textContent = runLabel ? runLabel(jobs.length, r) : (jobs.length === 1 ? "Run" : "Run " + jobs.length + " jobs");
  }
  runBtn.addEventListener("click", async () => {
    runBtn.disabled = true;
    try {
      const r = await api(endpoint, { body: Object.assign({}, body(), { dry_run: false }) });
      const n = r.jobs.length;
      toast(n === 1 ? "Queued 1 job. Follow it in Jobs." : "Queued " + n + " jobs. Follow them in Jobs.", "ok");
      pollJobs();
      onQueued && onQueued(r);
    } catch (e) { toast(e.message, "error"); }
    runBtn.disabled = false;
  });
  copyBtn.addEventListener("click", () => {
    const text = cmds.textContent.replace(/^\$ /gm, "");
    navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast("Copied.")) : toast("Clipboard not available.");
  });
  const el = h("div", { class: "strip" },
    h("div", { class: "strip-head" }, h("span", { class: "strip-title" }, "This will run"), h("span", { class: "spacer" }), copyBtn, runBtn),
    cmds, msg);
  const r = debounce(refresh, 250);
  el.refresh = r;
  setTimeout(refresh, 0);
  return el;
}

// ------------------------------------------------------------------ pages
function pageShell(title, intro, ...content) {
  return h("div", { class: "page-inner" }, h("header", { class: "page-head" }, h("h1", {}, title), intro ? h("p", {}, intro) : null), ...content);
}
function section(title, lede, ...content) {
  return h("section", { class: "section" }, title ? h("h2", {}, title) : null, lede ? h("p", { class: "lede" }, lede) : null, ...content);
}

function subjectRows(st, onChange, { imageLabel = "Input image", exts = ".nii,.nii.gz,.mgz,.dcm", optionalImage = false } = {}) {
  const table = slot(() => {
    if (!st.rows.length) return h("div", { class: "empty" }, "No subjects yet. Add one, or add every image in a folder.");
    return h("div", { class: "table-wrap" }, h("table", { class: "data" },
      h("thead", {}, h("tr", {}, h("th", {}, "Subject name"), h("th", {}, imageLabel + (optionalImage ? " (optional)" : "")), h("th", {}, ""))),
      h("tbody", {}, st.rows.map((r, i) => h("tr", {},
        h("td", { style: "width:32%" }, textInput(r, "subject", { placeholder: "subject_01", "aria-label": "Subject name " + (i + 1) }, () => { st.save(); onChange(); })),
        h("td", {}, pathInput(r, "input", { exts, title: "Choose the T1-weighted image", label: "Image " + (i + 1) }, () => { if (!r.subject) { r.subject = slug(basename(r.input)); table.update(); } st.save(); onChange(); })),
        h("td", { class: "act" }, h("button", { type: "button", class: "btn small", "aria-label": "Remove row " + (i + 1), onClick: () => { st.rows.splice(i, 1); st.save(); table.update(); onChange(); } }, "Remove")),
      )))));
  });
  const addFolder = async () => {
    const d = await browse({ dir: true, title: "Folder with T1 images", start: SETTINGS.SUBJECTS_DIR });
    if (!d) return;
    try {
      const r = await api("/api/browse?" + qs({ path: d, exts }));
      const files = r.entries.filter((e) => !e.is_dir);
      if (!files.length) { toast("No images (" + exts + ") in that folder."); return; }
      const have = new Set(st.rows.map((x) => x.subject));
      files.forEach((f) => { const s = slug(f.name); if (!have.has(s)) st.rows.push({ subject: s, input: f.path }); });
      st.save(); table.update(); onChange();
      toast("Added " + files.length + " image(s).");
    } catch (e) { toast(e.message, "error"); }
  };
  return h("div", {}, table, h("div", { class: "row", style: "margin-top:10px" },
    h("button", { type: "button", class: "btn", onClick: () => { st.rows.push({ subject: "", input: "" }); st.save(); table.update(); onChange(); } }, "Add subject"),
    h("button", { type: "button", class: "btn", onClick: addFolder }, "Add every image in a folder")));
}

// ---------- recon-all
function pageRecon() {
  const st = formState("recon", { rows: [], sd: "", workflow: "auto", step: "-autorecon1", hemi: "both", qcache: true, three_t: true, parallel: false, threads: "", extra: "" });
  const strip = commandStrip({
    endpoint: "/api/recon",
    body: () => ({ rows: st.rows, sd: st.sd || SETTINGS.SUBJECTS_DIR, step: st.workflow === "auto" ? "-all" : st.step, hemi: st.hemi,
      qcache: st.qcache, three_t: st.three_t, parallel: st.parallel, threads: st.threads, extra: st.extra }),
  });
  const r = strip.refresh;
  const steps = slot(() => st.workflow === "manual" ? field("Stage",
    seg(st, "step", [["-autorecon1", "autorecon1"], ["-autorecon2", "autorecon2"], ["-autorecon2-cp", "autorecon2-cp"], ["-autorecon2-wm", "autorecon2-wm"], ["-autorecon2-pial", "autorecon2-pial"], ["-autorecon3", "autorecon3"]], r, "Stage"),
    "Re-run from a stage after manual edits: control points (cp), white matter (wm) or pial edits. Only autorecon1 imports a new image.") : null);
  return [pageShell("Cortical reconstruction",
    "Run recon-all on one or many T1-weighted images. Each subject becomes its own job, so you can close this page while they run.",
    section("Subjects", "Subject names become folder names in the output folder, e.g. subject_01.", subjectRows(st, r)),
    section("Workflow", null, h("div", { class: "grid" },
      field("Mode", seg(st, "workflow", [["auto", "Fully automated (-all)"], ["manual", "One stage (after manual edits)"]], () => { steps.update(); r(); }, "Mode")),
      steps,
      h("div", { class: "grid two" },
        field("Hemisphere", seg(st, "hemi", [["both", "Both"], ["lh", "Left"], ["rh", "Right"]], r, "Hemisphere")),
        field("Threads per subject", numInput(st, "threads", { min: 1, placeholder: String(SETTINGS.default_threads || 1) }, r))),
      field("Options", h("div", { class: "checks" },
        checkbox(st, "qcache", "Smooth onto fsaverage (-qcache)", r, "Needed for the quick, cached group analysis"),
        checkbox(st, "three_t", "3T scanner atlas (-3T)", r),
        checkbox(st, "parallel", "Process hemispheres in parallel (-parallel)", r))),
      field("Extra recon-all flags", textInput(st, "extra", { placeholder: "e.g. -mprage or -expert opts.txt" }, r)))),
    section("Output", null, field("Output folder (SUBJECTS_DIR)", pathInput(st, "sd", { dir: true, placeholder: SETTINGS.SUBJECTS_DIR || "Set SUBJECTS_DIR in Setup" }, r),
      "Leave empty to use SUBJECTS_DIR from Setup."))), strip];
}

// ---------- FastSurfer
function pageFastSurfer() {
  const st = formState("fastsurfer", { rows: [], sd: "", mode: "full", device: "auto", threads: "", three_t: true, allow_root: false, extra: "" });
  const strip = commandStrip({
    endpoint: "/api/fastsurfer",
    body: () => ({ rows: st.rows, sd: st.sd || SETTINGS.SUBJECTS_DIR, mode: st.mode, device: st.device, threads: st.threads,
      three_t: st.three_t, allow_root: st.allow_root, extra: st.extra }),
  });
  const r = strip.refresh;
  return [pageShell("FastSurfer",
    "Deep-learning segmentation in minutes on a GPU, plus FastSurfer's surface pipeline. Output folders are compatible with FreeSurfer tools.",
    section("Subjects", null, subjectRows(st, r, { exts: ".nii,.nii.gz,.mgz" })),
    section("Pipeline", null, h("div", { class: "grid" },
      field("Run", seg(st, "mode", [["full", "Segmentation and surfaces"], ["seg_only", "Segmentation only"], ["surf_only", "Surfaces only"]], r, "Run"),
        "Surfaces only needs an existing segmentation in the output folder."),
      h("div", { class: "grid two" },
        field("Device", seg(st, "device", [["auto", "Automatic"], ["cuda", "GPU (CUDA)"], ["cpu", "CPU"]], r, "Device")),
        field("Threads", numInput(st, "threads", { min: 1, placeholder: String(SETTINGS.default_threads || 4) }, r))),
      field("Options", h("div", { class: "checks" },
        checkbox(st, "three_t", "3T atlas for eTIV (--3T)", r),
        checkbox(st, "allow_root", "Allow running as root (--allow_root)", r))),
      field("Extra flags", textInput(st, "extra", { placeholder: "e.g. --no_cereb --vox_size min" }, r)))),
    section("Output", null, field("Output folder", pathInput(st, "sd", { dir: true, placeholder: SETTINGS.SUBJECTS_DIR || "" }, r), "Leave empty to use SUBJECTS_DIR from Setup."))), strip];
}

// ---------- Longitudinal
function pageLongitudinal() {
  const st = formState("long", { action: "pipeline", base: "", timepoints: [], threads: "", qcache: true });
  const strip = commandStrip({
    endpoint: "/api/longitudinal",
    body: () => ({ action: st.action, base: st.base, timepoints: st.timepoints, threads: st.threads, qcache: st.qcache }),
  });
  const r = strip.refresh;
  const bases = h("datalist", { id: "base-list" });
  loadSubjects().then((s) => bases.replaceChildren(...(s.subjects || []).filter((x) => x.base).map((x) => h("option", { value: x.name }))));
  return [pageShell("Longitudinal analysis",
    "Build an unbiased within-subject template (BASE) from a participant's time points, then re-process each time point against it (LONG).",
    section("What to run", null, seg(st, "action", [["pipeline", "BASE, then every LONG"], ["base", "BASE only"], ["long", "LONG only"]], r, "What to run"),
      h("p", { class: "help" }, "With BASE, then every LONG, the LONG jobs wait in the queue until the template finishes.")),
    section("Template", null, h("div", { class: "grid two" },
      field("BASE name", textInput(st, "base", { placeholder: "e.g. sub01_base", list: "base-list" }, r), "Created in SUBJECTS_DIR. For LONG only, the name of an existing BASE."),
      field("Threads", numInput(st, "threads", { min: 1, placeholder: String(SETTINGS.default_threads || 1) }, r))), bases,
      h("div", { style: "margin-top:12px" }, checkbox(st, "qcache", "Smooth LONG results onto fsaverage (-qcache)", r))),
    section("Time points", "Cross-sectional runs of the same participant that have finished recon-all.",
      subjectPicker(st.timepoints, () => { st.save(); r(); }, { filter: (s) => !s.long && !s.base })),
  ), strip];
}

// ---------- ROI tables
function pageROI() {
  const st = formState("roi", { kind: "aseg", subjects: [], meas_aseg: "volume", meas_aparc: "thickness", hemi: "both", parc: "aparc", out_dir: "", name: "", format: "excel", skip_missing: true });
  const strip = commandStrip({
    endpoint: "/api/stats",
    body: () => ({ kind: st.kind, subjects: st.subjects, meas: st.kind === "aseg" ? st.meas_aseg : st.meas_aparc, hemi: st.hemi, parc: st.parc,
      out_dir: st.out_dir, name: st.name, format: st.format, skip_missing: st.skip_missing }),
  });
  const r = strip.refresh;
  const opts = slot(() => st.kind === "aseg"
    ? h("div", { class: "grid two" }, field("Measure", select(st, "meas_aseg", [["volume", "Volume (mm³)"], ["mean", "Mean intensity"]], r)))
    : h("div", { class: "grid three" },
      field("Measure", select(st, "meas_aparc", [["thickness", "Thickness"], ["volume", "Volume"], ["area", "Surface area"], ["meancurv", "Mean curvature"], ["thicknessstd", "Thickness SD"]], r)),
      field("Atlas", select(st, "parc", [["aparc", "Desikan-Killiany (aparc)"], ["aparc.a2009s", "Destrieux (aparc.a2009s)"], ["aparc.DKTatlas", "DKT (aparc.DKTatlas)"]], r)),
      field("Hemisphere", seg(st, "hemi", [["both", "Both"], ["lh", "Left"], ["rh", "Right"]], r, "Hemisphere"))));
  return [pageShell("ROI tables",
    "Collect regional statistics from finished subjects into one table, one row per subject.",
    section("Regions", null, seg(st, "kind", [["aseg", "Subcortical segmentation (aseg)"], ["aparc", "Cortical parcellation (aparc)"]], () => { opts.update(); r(); }, "Regions"),
      h("div", { style: "margin-top:14px" }, opts)),
    section("Subjects", null, subjectPicker(st.subjects, () => { st.save(); r(); }, { filter: (s) => s.aseg || s.status === "done" }),
      h("div", { style: "margin-top:10px" }, checkbox(st, "skip_missing", "Skip subjects whose stats files are missing (--skip)", r))),
    section("Table", null, h("div", { class: "grid two" },
      field("Save in folder", pathInput(st, "out_dir", { dir: true }, r)),
      field("Table name", textInput(st, "name", { placeholder: "e.g. volumes_2026" }, r), "With both hemispheres, _lh and _rh are added."),
      field("Format", seg(st, "format", [["excel", "Excel"], ["csv", "CSV"], ["text", "Text"]], r, "Format"))),
      h("p", { class: "help" }, "When the job finishes, open it in Jobs to preview the table."))), strip];
}

// ---------- Group analysis
const G = formState("group", {
  tab: "design", fsgd: "", mode: "dods", contrasts: [], designTab: "build",
  build: { title: "", out_dir: "", classes: [], variables: [], rows: [] },
  sheet: { path: "", out_dir: "", validate: true },
  raw: { path: "", title: "", out_dir: "", subject_col: "", class_col: "", var_cols: [] },
  check: { path: "" },
  con: { sub: "pick", out_dir: "", name: "", matrix: [], chosen: -1, n_classes: 2, n_variables: 0 },
  run: { hemis: ["lh", "rh"], meas: "thickness", fwhm: 10, cached: false, steps: { preproc: true, glmfit: true, sim: false },
    sim_threshold: "4", sim_sign: "abs", sim_cwp: 0.05, sim_2spaces: true, y_lh: "", y_rh: "" },
  results: { path: "" },
});
["build", "sheet", "raw", "check", "con", "run", "results"].forEach((k) => { G[k].save = G.save; });
let DESIGN = null; // parsed current FSGD

async function setFSGD(path) {
  G.fsgd = path || ""; G.save();
  DESIGN = null;
  if (path) {
    try { DESIGN = await api("/api/fsgd/read?" + qs({ path })); } catch (e) { toast(e.message, "error"); }
  }
}

function pageGroup() {
  const bar = slot(() => {
    if (!G.fsgd) return h("div", { class: "design-bar" }, h("span", {}, "No design file chosen yet. Build one below or pick an existing .fsgd file."),
      h("span", { class: "spacer" }), h("button", { type: "button", class: "btn", onClick: pickFSGD }, "Choose .fsgd file"));
    const d = DESIGN;
    return h("div", { class: "design-bar" },
      h("div", { style: "display:grid;gap:2px;min-width:0;flex:1" },
        h("strong", {}, "Design: " + (d ? d.title || basename(G.fsgd) : basename(G.fsgd))),
        h("span", { class: "mono help" }, G.fsgd),
        d ? h("span", { class: "help" }, d.classes.length + " class" + (d.classes.length === 1 ? "" : "es") + " (" + d.classes.join(", ") + "), " +
          (d.variables.length ? d.variables.length + " variable(s) (" + d.variables.join(", ") + "), " : "no variables, ") + d.n_subjects + " subjects" +
          (d.ok ? "" : ". This file has problems; see Check a file.")) : null),
      h("button", { type: "button", class: "btn", onClick: pickFSGD }, "Change"));
  });
  async function pickFSGD() {
    const p = await browse({ exts: ".fsgd", start: G.fsgd ? dirname(G.fsgd) : SETTINGS.SUBJECTS_DIR, title: "Choose an FSGD file" });
    if (p) { await setFSGD(p); bar.update(); body.update(); }
  }
  const tabs = [["design", "Design file"], ["contrast", "Contrasts"], ["run", "Run analysis"], ["results", "Results"]];
  const tabBar = slot(() => h("div", { class: "tabs", role: "tablist" }, tabs.map(([k, l]) => h("button", {
    type: "button", role: "tab", "aria-selected": String(G.tab === k), onClick: () => { G.tab = k; G.save(); tabBar.update(); body.update(); },
  }, l))));
  const onDesignChange = () => { bar.update(); };
  const stripSlot = h("div", { style: "display:contents" });
  const body = slot(() => {
    stripSlot.replaceChildren();
    if (G.tab === "design") return groupDesign(onDesignChange);
    if (G.tab === "contrast") return groupContrast();
    if (G.tab === "run") { const [content, strip] = groupRun(); stripSlot.append(strip); return content; }
    return groupResults();
  });
  if (G.fsgd && !DESIGN) setFSGD(G.fsgd).then(() => { bar.update(); if (G.tab !== "design") body.update(); });
  return [pageShell("Group analysis",
    "Surface-based group comparisons: describe the groups (FSGD), state the question (contrast), then assemble, fit and correct.",
    bar, tabBar, body), stripSlot];
}

function groupDesign(onDesignChange) {
  const subTabs = [["build", "Build here"], ["raw", "From a subject table"], ["sheet", "From an FSGD spreadsheet"], ["check", "Check a file"]];
  const area = slot(() => {
    if (G.designTab === "build") return fsgdBuild(onDesignChange);
    if (G.designTab === "raw") return fsgdRaw(onDesignChange);
    if (G.designTab === "sheet") return fsgdSheet(onDesignChange);
    return fsgdCheck(onDesignChange);
  });
  return h("div", {}, h("div", { style: "margin-bottom:14px" }, seg(G, "designTab", subTabs, () => area.update(), "How to make the design file")), area);
}

async function useFSGD(path, onDesignChange) {
  await setFSGD(path);
  onDesignChange();
  toast("Saved " + basename(path) + " and set it as the design.", "ok");
}

function fsgdBuild(onDesignChange) {
  const b = G.build;
  if (!b.out_dir && SETTINGS.SUBJECTS_DIR) b.out_dir = SETTINGS.SUBJECTS_DIR;
  const result = h("div");
  const validate = debounce(async () => {
    if (!b.title && !b.classes.length && !b.rows.length) { result.replaceChildren(); return; }
    try {
      const res = await api("/api/fsgd/build", { body: { title: b.title, classes: b.classes, variables: b.variables, inputs: b.rows } });
      result.replaceChildren(...[notices(res), res.ok ? h("div", { class: "notice ok" }, "Looks valid: " + res.n_subjects + " subjects.") : null,
        h("details", {}, h("summary", {}, "Show file contents"), h("pre", { class: "log", style: "height:auto;max-height:260px;min-height:0" }, res.text))].flat().filter(Boolean));
    } catch (e) { result.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  }, 400);
  const fit = () => { b.rows.forEach((row) => { while (row.length < 2 + b.variables.length) row.push(""); row.length = 2 + b.variables.length; }); };
  const changed = () => { fit(); G.save(); table.update(); validate(); };
  const table = slot(() => {
    fit();
    if (!b.rows.length) return h("div", { class: "empty" }, "No subjects yet. Add rows, pick processed subjects, or paste from a spreadsheet.");
    return h("div", { class: "table-wrap", style: "max-height:420px;overflow:auto" }, h("table", { class: "data" },
      h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, "Subject"), h("th", {}, "Class"), b.variables.map((v) => h("th", {}, v)), h("th", {}, ""))),
      h("tbody", {}, b.rows.map((row, i) => h("tr", {},
        h("td", { class: "help" }, i + 1),
        h("td", {}, h("input", { type: "text", value: row[0], list: "fsgd-subjects", "aria-label": "Subject " + (i + 1), onInput: (e) => { row[0] = e.target.value; G.save(); validate(); } })),
        h("td", {}, h("select", { "aria-label": "Class " + (i + 1), onChange: (e) => { row[1] = e.target.value; G.save(); validate(); } },
          h("option", { value: "" }, "Choose"), b.classes.map((c) => h("option", { value: c, selected: row[1] === c }, c)),
          row[1] && !b.classes.includes(row[1]) ? h("option", { value: row[1], selected: true }, row[1] + " (not a class)") : null)),
        b.variables.map((v, j) => h("td", { class: "num" }, h("input", { type: "text", inputmode: "decimal", value: row[2 + j], "aria-label": v + " " + (i + 1), onInput: (e) => { row[2 + j] = e.target.value; G.save(); validate(); } }))),
        h("td", { class: "act" }, h("button", { type: "button", class: "btn small", onClick: () => { b.rows.splice(i, 1); changed(); } }, "Remove")))))));
  });
  const dl = h("datalist", { id: "fsgd-subjects" });
  loadSubjects().then((s) => dl.replaceChildren(...(s.subjects || []).filter((x) => !x.template).map((x) => h("option", { value: x.name }))));
  const addSubjects = () => {
    const picked = [];
    const dlg = h("dialog", { "aria-label": "Add processed subjects" });
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.append(h("div", { class: "dlg-head" }, h("h3", {}, "Add processed subjects")),
      h("div", { class: "dlg-body" }, subjectPicker(picked, () => {}, {})),
      h("div", { class: "dlg-foot" }, h("span", { class: "spacer" }), h("button", { type: "button", class: "btn", onClick: close }, "Cancel"),
        h("button", { type: "button", class: "btn primary", onClick: () => {
          const have = new Set(b.rows.map((r) => r[0]));
          picked.forEach((s) => { if (!have.has(s)) b.rows.push([s, b.classes.length === 1 ? b.classes[0] : ""]); });
          close(); changed();
        } }, "Add selected")));
    document.body.append(dlg); dlg.showModal();
  };
  const paste = () => {
    const ta = h("textarea", { rows: 10, placeholder: "subject_01\tpatient\t67\nsubject_02\tcontrol\t71", "aria-label": "Rows to paste" });
    const dlg = h("dialog", { "aria-label": "Paste rows" });
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.append(h("div", { class: "dlg-head" }, h("h3", {}, "Paste rows"), h("p", { class: "help", style: "margin:0" },
      "One subject per line: subject, class, then the variables in order (" + (b.variables.join(", ") || "none") + "). Copy straight from Excel or separate with spaces.")),
      h("div", { class: "dlg-body" }, ta),
      h("div", { class: "dlg-foot" }, h("span", { class: "spacer" }), h("button", { type: "button", class: "btn", onClick: close }, "Cancel"),
        h("button", { type: "button", class: "btn primary", onClick: () => {
          ta.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((l) => {
            const cells = l.split(/[\t,; ]+/);
            if (/^input$/i.test(cells[0])) cells.shift();
            if (cells[1] && !b.classes.includes(cells[1])) b.classes.push(cells[1]);
            b.rows.push(cells);
          });
          close(); G.save(); area.update(); validate();
        } }, "Add rows")));
    document.body.append(dlg); dlg.showModal();
  };
  const save = async () => {
    try {
      const res = await api("/api/fsgd/build", { body: { title: b.title, classes: b.classes, variables: b.variables, inputs: b.rows, out_dir: b.out_dir, save: true } });
      if (!res.ok) { toast("Fix the problems listed first.", "error"); validate(); return; }
      await useFSGD(res.path, onDesignChange);
    } catch (e) { toast(e.message, "error"); }
  };
  const area = slot(() => h("div", {},
    section("Design", null, h("div", { class: "grid two" },
      field("Experiment name", textInput(b, "title", { placeholder: "e.g. ad_vs_cn" }, validate), "Becomes the file name and the analysis folder name."),
      field("Save in folder", pathInput(b, "out_dir", { dir: true })),
      field("Classes (groups)", tagsInput(b.classes, changed, "Type a name, press Enter"), "e.g. patient, control. Use Male_Young-style names for two factors."),
      field("Variables (continuous)", tagsInput(b.variables, changed, "Type a name, press Enter"), "e.g. age. Leave empty for a pure group comparison."))),
    section("Subjects", null, table, dl, h("div", { class: "row", style: "margin-top:10px" },
      h("button", { type: "button", class: "btn", onClick: () => { b.rows.push([]); changed(); } }, "Add row"),
      h("button", { type: "button", class: "btn", onClick: addSubjects }, "Add processed subjects"),
      h("button", { type: "button", class: "btn", onClick: paste }, "Paste rows"),
      h("span", { class: "spacer" }),
      b.rows.length ? h("button", { type: "button", class: "btn danger", onClick: () => { if (confirm("Remove all rows?")) { b.rows.splice(0); changed(); } } }, "Clear rows") : null),
      result,
      h("div", { class: "row end", style: "margin-top:12px" }, h("button", { type: "button", class: "btn primary", onClick: save }, "Save FSGD file")))));
  validate();
  return area;
}

function fsgdRaw(onDesignChange) {
  const st = G.raw;
  const cols = h("div");
  const result = h("div");
  let columns = [];
  const preview = debounce(async (saveIt) => {
    if (!st.path || !st.subject_col || !st.class_col) { result.replaceChildren(); return; }
    try {
      const res = await api("/api/fsgd/from-raw", { body: Object.assign({}, st, { save: !!saveIt }) });
      result.replaceChildren(...[notices(res), res.ok ? h("div", { class: "notice ok" }, "Looks valid: " + res.n_subjects + " subjects in " + res.classes.length + " classes (" + res.classes.join(", ") + ").") : null,
        res.text ? h("details", {}, h("summary", {}, "Show file contents"), h("pre", { class: "log", style: "height:auto;max-height:260px;min-height:0" }, res.text)) : null].flat().filter(Boolean));
      if (saveIt && res.path) await useFSGD(res.path, onDesignChange);
      else if (saveIt) toast("Fix the problems listed first.", "error");
    } catch (e) { result.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  }, 300);
  async function loadCols() {
    cols.replaceChildren();
    if (!st.path) return;
    try {
      const r = await api("/api/fsgd/columns?" + qs({ path: st.path }));
      columns = r.columns;
      if (!st.out_dir) st.out_dir = dirname(st.path);
      if (!st.title) st.title = slug(basename(st.path).replace(/\.[^.]+$/, ""));
      const opt = (k) => select(st, k, [["", "Choose a column"], ...columns.map((c) => [c, c])], () => { const i = st.var_cols.indexOf(st[k]); if (i >= 0) st.var_cols.splice(i, 1); G.save(); loadCols(); });
      cols.append(
        h("div", { class: "table-wrap", style: "margin:12px 0" }, h("table", { class: "data" },
          h("thead", {}, h("tr", {}, columns.map((c) => h("th", {}, c)))),
          h("tbody", {}, r.rows.slice(0, 5).map((row) => h("tr", {}, row.map((c) => h("td", {}, c))))))),
        h("p", { class: "help" }, r.total_rows + " rows; first 5 shown."),
        h("div", { class: "grid two" },
          field("Subject column", opt("subject_col")),
          field("Class column", opt("class_col"))),
        field("Variables to include", h("div", { class: "checks" }, columns.filter((c) => c !== st.subject_col && c !== st.class_col).map((c) => h("label", { class: "check" },
          h("input", { type: "checkbox", checked: st.var_cols.includes(c), onChange: (e) => {
            const i = st.var_cols.indexOf(c);
            if (e.target.checked && i < 0) st.var_cols.push(c); else if (!e.target.checked && i >= 0) st.var_cols.splice(i, 1);
            G.save(); preview();
          } }), c)))),
        h("div", { class: "grid two", style: "margin-top:14px" },
          field("Experiment name", textInput(st, "title", {}, () => preview())),
          field("Save in folder", pathInput(st, "out_dir", { dir: true }))));
      preview();
    } catch (e) { cols.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  }
  loadCols();
  return section("From a subject table", "An Excel or CSV file with one row per subject and a header row, e.g. columns ID, Diagnosis, Age.",
    field("Spreadsheet", pathInput(st, "path", { exts: ".xlsx,.xls,.csv", title: "Choose the subject table" }, () => { st.subject_col = st.class_col = ""; st.var_cols.splice(0); loadCols(); })),
    cols, result,
    h("div", { class: "row end", style: "margin-top:12px" }, h("button", { type: "button", class: "btn primary", onClick: () => preview(true) }, "Save FSGD file")));
}

function fsgdSheet(onDesignChange) {
  const st = G.sheet;
  const result = h("div");
  const go = async () => {
    try {
      const res = await api("/api/fsgd/from-sheet", { body: st });
      result.replaceChildren(...[notices(res)].flat().filter(Boolean));
      if (res.path) await useFSGD(res.path, onDesignChange);
    } catch (e) { result.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  };
  return section("From an FSGD spreadsheet", "A spreadsheet already laid out like an FSGD file (GroupDescriptorFile, Title, Class, Variables and Input rows), e.g. one exported from Excel.",
    h("div", { class: "grid two" },
      field("Spreadsheet", pathInput(st, "path", { exts: ".xlsx,.xls,.csv" })),
      field("Save in folder", pathInput(st, "out_dir", { dir: true, placeholder: "Same folder as the spreadsheet" }))),
    h("div", { style: "margin-top:12px" }, checkbox(st, "validate", "Check the file before converting", null, "Turn off only to convert a file the checker rejects but you know is right.")),
    result, h("div", { class: "row end", style: "margin-top:12px" }, h("button", { type: "button", class: "btn primary", onClick: go }, "Convert to .fsgd")));
}

function fsgdCheck(onDesignChange) {
  const st = G.check;
  if (!st.path && G.fsgd) st.path = G.fsgd;
  const result = h("div");
  const go = async () => {
    if (!st.path) return;
    try {
      const res = await api("/api/fsgd/read?" + qs({ path: st.path }));
      result.replaceChildren(...[notices(res), res.ok ? h("div", { class: "notice ok" }, "No problems found: " + res.n_subjects + " subjects, classes " + res.classes.join(", ") + (res.variables.length ? ", variables " + res.variables.join(", ") : "") + ".") : null,
        res.ok && st.path !== G.fsgd ? h("button", { type: "button", class: "btn", onClick: async () => { await setFSGD(st.path); onDesignChange(); } }, "Use this design") : null].flat().filter(Boolean));
    } catch (e) { result.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  };
  if (st.path) go();
  return section("Check a file", "Finds the usual reasons mri_glmfit rejects an FSGD file: misplaced tags, undeclared classes, repeated subjects, missing values, subjects missing from SUBJECTS_DIR.",
    field("FSGD file", pathInput(st, "path", { exts: ".fsgd,.xlsx,.csv" }, go)), result,
    h("div", { class: "row end", style: "margin-top:12px" }, h("button", { type: "button", class: "btn primary", onClick: go }, "Check")));
}

function contrastList(onChange) {
  const list = slot(() => G.contrasts.length
    ? h("ul", { class: "list" }, G.contrasts.map((c, i) => h("li", {}, h("span", { class: "mono" }, c),
      h("button", { type: "button", class: "btn small", onClick: () => { G.contrasts.splice(i, 1); G.save(); list.update(); onChange && onChange(); } }, "Remove"))))
    : h("div", { class: "empty" }, "No contrasts yet. Save one in Contrasts, or add an existing .mtx file."));
  const add = async () => {
    const p = await browse({ exts: ".mtx", start: G.fsgd ? dirname(G.fsgd) : SETTINGS.SUBJECTS_DIR, title: "Choose a contrast file" });
    if (p && !G.contrasts.includes(p)) { G.contrasts.push(p); G.save(); list.update(); onChange && onChange(); }
  };
  const wrap = h("div", {}, list, h("div", { class: "row", style: "margin-top:8px" }, h("button", { type: "button", class: "btn", onClick: add }, "Add existing .mtx file")));
  wrap.update = list.update;
  return wrap;
}

function groupContrast() {
  const c = G.con;
  if (!c.out_dir && G.fsgd) c.out_dir = dirname(G.fsgd);
  let design = null;
  const content = h("div");
  async function load() {
    try {
      design = await api("/api/contrast/design", { body: G.fsgd ? { fsgd: G.fsgd, mode: G.mode } : { n_classes: c.n_classes, n_variables: c.n_variables, mode: G.mode } });
      const w = design.labels.length;
      if (!c.matrix.length || c.matrix[0].length !== w) { c.matrix = [Array(w).fill(0)]; c.chosen = -1; }
      G.save(); draw();
    } catch (e) { content.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  }
  const list = contrastList();
  const save = async () => {
    try {
      const r = await api("/api/contrast/save", { body: { matrix: c.matrix, out_dir: c.out_dir, name: c.name } });
      if (!G.contrasts.includes(r.path)) G.contrasts.push(r.path);
      G.save(); list.update(); toast("Saved " + basename(r.path) + ". It will be used in Run analysis.", "ok");
    } catch (e) { toast(e.message, "error"); }
  };
  function matrixEditor() {
    const w = design.labels.length;
    return h("div", {},
      h("div", { class: "table-wrap" }, h("table", { class: "data matrix" },
        h("thead", {}, h("tr", {}, h("th", {}, "Row"), design.labels.map((l) => h("th", {}, l)), h("th", {}, ""))),
        h("tbody", {}, c.matrix.map((row, i) => h("tr", {}, h("td", { class: "help" }, i + 1),
          row.map((v, j) => h("td", {}, h("input", { type: "text", inputmode: "decimal", value: v, "aria-label": "Row " + (i + 1) + " " + design.labels[j],
            onInput: (e) => { row[j] = e.target.value; c.chosen = -1; G.save(); } }))),
          h("td", { class: "act" }, c.matrix.length > 1 ? h("button", { type: "button", class: "btn small", onClick: () => { c.matrix.splice(i, 1); G.save(); draw(); } }, "Remove") : null)))))),
      h("div", { class: "row", style: "margin-top:8px" },
        h("button", { type: "button", class: "btn", onClick: () => { c.matrix.push(Array(w).fill(0)); G.save(); draw(); } }, "Add row"),
        h("span", { class: "help" }, c.matrix.length > 1 ? "Several rows make an F-test." : "One row is a t-test; add rows for an F-test.")));
  }
  function draw() {
    const pick = h("div", { class: "hypo", role: "radiogroup", "aria-label": "Questions" }, design.hypotheses.map((hy, i) => h("label", {},
      h("input", { type: "radio", name: "hypo", checked: c.chosen === i, onChange: () => {
        c.chosen = i; c.matrix = hy.matrix.map((r) => r.slice()); if (!c.name) c.name = "";
        c.name = slug(hy.question.replace(/[,?].*$/, "").replace(/^(Is|Does|Do) (the )?/, "").replace(/ different from /, "_vs_")).toLowerCase().slice(0, 40);
        G.save(); draw();
      } }),
      h("span", {}, hy.question),
      h("span", { class: "mtx", "aria-label": "contrast" }, hy.matrix.map((r) => r.map((x) => +(+x).toFixed(4)).join(" ")).join("\n")))));
    content.replaceChildren(
      section("Model", null, h("div", { class: "grid two" },
        field("Design matrix", seg(G, "mode", [["dods", "DODS: slope per group"], ["doss", "DOSS: one shared slope"]], load, "Design matrix"),
          "Different offset, different slope lets each group have its own slope for every variable. Different offset, same slope shares one."),
        G.fsgd ? field("Regressors", h("div", { class: "row" }, design.labels.map((l) => h("span", { class: "pill" }, l))), "Taken from the design file, in mri_glmfit's order.")
          : h("div", { class: "grid two" },
            field("Classes", select(c, "n_classes", [1, 2, 3, 4, 5, 6, 8, 12].map((n) => [n, n]), load)),
            field("Variables", select(c, "n_variables", [0, 1, 2, 3, 4].map((n) => [n, n]), load))))),
      section("Question", null, h("div", { style: "margin-bottom:12px" }, seg(c, "sub", [["pick", "Choose a question"], ["write", "Write the matrix"]], draw, "How to make the contrast")),
        c.sub === "pick" ? pick : matrixEditor(),
        h("div", { class: "grid two", style: "margin-top:16px" },
          field("Contrast name", textInput(c, "name", { placeholder: "e.g. patient_vs_control" })),
          field("Save in folder", pathInput(c, "out_dir", { dir: true }))),
        h("div", { class: "row end", style: "margin-top:12px" }, h("button", { type: "button", class: "btn primary", onClick: save }, "Save contrast"))),
      section("Contrasts for the analysis", "mri_glmfit tests all of these in one run.", list));
  }
  load();
  return h("div", {}, G.fsgd ? null : h("div", { class: "notice info" }, "No design file chosen, so regressors are named Group1, Var1 and so on. Choose a design to see real names."), content);
}

function groupRun() {
  const R = G.run;
  const strip = commandStrip({
    endpoint: "/api/group",
    body: () => {
      if (!G.fsgd) throw new Error("Choose or build a design file (FSGD) first.");
      return { fsgd: G.fsgd, hemis: R.hemis, meas: R.meas, fwhm: R.fwhm, cached: R.cached, mode: G.mode, contrasts: G.contrasts,
        steps: R.steps, sim_threshold: R.sim_threshold, sim_sign: R.sim_sign, sim_cwp: R.sim_cwp, sim_2spaces: R.sim_2spaces,
        y: R.steps.preproc ? {} : { lh: R.y_lh, rh: R.y_rh } };
    },
    runLabel: (n) => n === 1 ? "Run" : "Run " + n + " jobs",
    onQueued: (r) => { G.results.path = r.exp_dir; G.save(); },
  });
  const r = strip.refresh;
  const hemiBox = (k, label) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: R.hemis.includes(k), onChange: (e) => {
    const i = R.hemis.indexOf(k); if (e.target.checked && i < 0) R.hemis.push(k); else if (!e.target.checked && i >= 0) R.hemis.splice(i, 1); G.save(); r();
  } }), label);
  const stepBox = (k, label, help) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: R.steps[k], onChange: (e) => { R.steps[k] = e.target.checked; G.save(); extra.update(); r(); } }), h("span", {}, label, help ? h("div", { class: "help" }, help) : null));
  const extra = slot(() => h("div", { class: "grid" },
    !R.steps.preproc ? h("div", { class: "grid two" },
      field("Left hemisphere data (lh .mgh)", pathInput(R, "y_lh", { exts: ".mgh,.mgz" }, r), "Empty: the file Assemble would have written."),
      field("Right hemisphere data (rh .mgh)", pathInput(R, "y_rh", { exts: ".mgh,.mgz" }, r))) : null,
    R.steps.sim ? h("div", { class: "grid three" },
      field("Cluster-forming threshold", select(R, "sim_threshold", [["1.3", "1.3 (p < .05)"], ["2", "2 (p < .01)"], ["2.3", "2.3 (p < .005)"], ["3", "3 (p < .001)"], ["3.3", "3.3 (p < .0005)"], ["4", "4 (p < .0001)"]], r)),
      field("Sign", seg(R, "sim_sign", [["abs", "Both"], ["pos", "Positive"], ["neg", "Negative"]], r, "Sign")),
      field("Cluster-wise p", numInput(R, "sim_cwp", { step: 0.01, min: 0.001, max: 0.5 }, r)),
      checkbox(R, "sim_2spaces", "Correct across both hemispheres (--2spaces)", r)) : null));
  return [h("div", {},
    section("Data", null, h("div", { class: "grid" },
      field("Hemispheres", h("div", { class: "checks" }, hemiBox("lh", "Left"), hemiBox("rh", "Right"))),
      h("div", { class: "grid three" },
        field("Measure", select(R, "meas", [["thickness", "Thickness"], ["area", "Surface area"], ["volume", "Volume"], ["curv", "Curvature"], ["sulc", "Sulcal depth"]], r)),
        field("Smoothing (FWHM)", select(R, "fwhm", [0, 5, 10, 15, 20, 25].map((v) => [v, v + " mm"]), r)),
        field("Model", seg(G, "mode", [["dods", "DODS"], ["doss", "DOSS"]], r, "Model"))),
      checkbox(R, "cached", "Use data smoothed by recon-all -qcache", r, "Faster; needs subjects processed with -qcache. Otherwise data are resampled and smoothed here."))),
    section("Steps", "Each hemisphere runs as a chain: a step starts only after the one before it succeeds.", h("div", { class: "grid" },
      stepBox("preproc", "Assemble data (mris_preproc)", "Resample every subject onto fsaverage and stack them into one file."),
      stepBox("glmfit", "Fit the model (mri_glmfit)", "Tests every contrast listed below."),
      stepBox("sim", "Correct for multiple comparisons (mri_glmfit-sim)", "Cluster-wise correction using precomputed Monte Carlo simulations."), extra)),
    section("Contrasts", null, contrastList(r))), strip];
}

function groupResults() {
  const st = G.results;
  if (!st.path && DESIGN && SETTINGS.SUBJECTS_DIR) st.path = SETTINGS.SUBJECTS_DIR + "/" + DESIGN.title;
  const out = h("div");
  const thr = { value: "2,5" };
  const go = async () => {
    if (!st.path) return;
    try {
      const r = await api("/api/glm-results?" + qs({ path: st.path }));
      if (!r.results.length) { out.replaceChildren(h("div", { class: "empty" }, "No significance maps found yet. They appear here once mri_glmfit has finished.")); return; }
      out.replaceChildren(h("div", { class: "table-wrap" }, h("table", { class: "data" },
        h("thead", {}, h("tr", {}, h("th", {}, "Hemisphere"), h("th", {}, "Contrast"), h("th", {}, "Map"), h("th", {}, ""))),
        h("tbody", {}, r.results.map((res) => {
          const pick = { map: res.maps.find((m) => m.endsWith("/sig.mgz")) || res.maps[0] };
          return h("tr", {}, h("td", {}, res.hemi), h("td", { class: "mono" }, res.contrast),
            h("td", {}, select(pick, "map", res.maps.map((m) => [m, basename(m)]))),
            h("td", { class: "act" }, h("button", { type: "button", class: "btn small", onClick: async () => {
              try { await api("/api/freeview", { body: { mode: "overlay", hemi: res.hemi, overlay: pick.map, threshold: thr.value } }); toast("Opening Freeview."); } catch (e) { toast(e.message, "error"); }
            } }, "Open in Freeview")));
        })))));
    } catch (e) { out.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  };
  go();
  return section("Results", "Significance maps (-log10 p) from mri_glmfit and cluster-corrected maps from mri_glmfit-sim, shown on fsaverage's inflated surface.",
    h("div", { class: "grid two" },
      field("Analysis folder", pathInput(st, "path", { dir: true }, go), "The experiment folder in SUBJECTS_DIR, or a single .glmdir."),
      field("Display threshold (min,max)", textInput(thr, "value", { placeholder: "2,5" }), "In -log10(p): 1.3 is p = .05, 2 is p = .01.")),
    h("div", { class: "row", style: "margin:12px 0" }, h("button", { type: "button", class: "btn", onClick: go }, "Find results")), out);
}

// ---------- Freeview
function pageFreeview() {
  const st = formState("freeview", { subject: "", files: [""] });
  const open = async (b) => { try { const r = await api("/api/freeview", { body: b }); toast("Opening Freeview."); return r; } catch (e) { toast(e.message, "error"); } };
  const subj = h("select", { "aria-label": "Subject", onChange: (e) => { st.subject = e.target.value; st.save(); cmd(); } });
  const pre = h("pre", { class: "log", style: "height:auto;min-height:0;margin-top:10px" });
  const cmd = debounce(async () => {
    if (!st.subject) { pre.textContent = ""; return; }
    try { const r = await api("/api/freeview", { body: { mode: "subject", subject: st.subject, dry_run: true } }); pre.replaceChildren(...highlight(r.argv.join(" "))); } catch (e) { pre.textContent = e.message; }
  }, 100);
  loadSubjects().then((s) => {
    const list = (s.subjects || []).filter((x) => !x.template);
    subj.replaceChildren(h("option", { value: "" }, list.length ? "Choose a subject" : "No subjects in SUBJECTS_DIR"),
      ...list.map((x) => h("option", { value: x.name, selected: x.name === st.subject }, x.name + "  (" + STATUS_TEXT[x.status] + ")")));
    cmd();
  });
  const files = slot(() => h("div", { class: "grid" }, st.files.map((f, i) => {
    const o = { v: f };
    return h("div", { class: "row" }, h("div", { style: "flex:1" }, pathInput(o, "v", { exts: ".mgz,.mgh,.nii,.nii.gz,.white,.pial,.inflated,.label" }, () => { st.files[i] = o.v; st.save(); })),
      st.files.length > 1 ? h("button", { type: "button", class: "btn", onClick: () => { st.files.splice(i, 1); st.save(); files.update(); } }, "Remove") : null);
  })));
  return [pageShell("Freeview", "Freeview opens in its own window on this computer.",
    section("Check a reconstruction", "Opens T1, brain mask and aseg with the white (blue) and pial (red) surfaces, the standard view for quality control.",
      h("div", { class: "row" }, h("div", { style: "flex:1;min-width:220px" }, subj),
        h("button", { type: "button", class: "btn primary", onClick: () => st.subject ? open({ mode: "subject", subject: st.subject }) : toast("Choose a subject first.") }, "Open in Freeview")), pre),
    section("Open files", "Volumes (.mgz, .nii) and surfaces from anywhere.", files, h("div", { class: "row", style: "margin-top:10px" },
      h("button", { type: "button", class: "btn", onClick: () => { st.files.push(""); st.save(); files.update(); } }, "Add file"),
      h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn primary", onClick: () => open({ mode: "files", files: st.files }) }, "Open files"))),
    section("Empty window", null, h("button", { type: "button", class: "btn", onClick: () => open({ mode: "plain" }) }, "Start Freeview")),
    section("Group results", null, h("p", { class: "lede", style: "margin:0" }, "Significance maps are listed under ",
      h("a", { href: "#/group", onClick: () => { G.tab = "results"; G.save(); } }, "Group analysis, Results"), ".")))];
}

// ---------- Jobs
const JOBVIEW = { selected: store.get("job.selected", null), filter: "all", offset: 0, timer: null };
const STATUS_LABEL = { queued: "Queued", running: "Running", succeeded: "Finished", failed: "Failed", cancelled: "Cancelled", skipped: "Skipped" };

function pageJobs() {
  const listEl = h("ul", { class: "job-list", "aria-label": "Jobs" });
  const detail = h("div");
  const filterSeg = seg(JOBVIEW, "filter", [["all", "All"], ["active", "Active"], ["done", "Finished"]], () => drawList());
  function drawList() {
    const f = JOBVIEW.filter;
    const items = JOBS.filter((j) => f === "all" || (f === "active" ? ["queued", "running"].includes(j.status) : !["queued", "running"].includes(j.status)));
    listEl.replaceChildren(...(items.length ? items.map((j) => h("li", {}, h("button", {
      type: "button", class: "job", "aria-selected": String(j.id === JOBVIEW.selected),
      onClick: () => { JOBVIEW.selected = j.id; store.set("job.selected", j.id); JOBVIEW.offset = 0; drawList(); drawDetail(true); },
    }, h("span", { class: "status " + j.status, title: STATUS_LABEL[j.status] }), h("span", { class: "job-title", title: j.title }, j.title),
      h("span", { class: "job-meta" }, STATUS_LABEL[j.status] + ", " + (j.status === "queued" ? "added " + fmtTime(j.created) : j.started ? "started " + fmtTime(j.started) + (j.status === "running" ? ", " + duration(j.started) : ", took " + duration(j.started, j.finished)) : fmtTime(j.finished)))))) :
      [h("li", { class: "empty" }, JOBS.length ? "Nothing in this view." : "No jobs yet. Jobs you start on any page appear here.")]));
  }
  let logEl = null, follow = true;
  async function drawDetail(fresh) {
    const j = JOBS.find((x) => x.id === JOBVIEW.selected);
    if (!j) { detail.replaceChildren(h("div", { class: "empty" }, JOBS.length ? "Select a job to see its log." : "")); return; }
    if (fresh || !logEl) {
      JOBVIEW.offset = 0;
      logEl = h("pre", { class: "log", tabindex: "0", "aria-label": "Job log", onScroll: (e) => { const el = e.target; follow = el.scrollTop + el.clientHeight >= el.scrollHeight - 30; } });
      follow = true;
    }
    const act = (label, fn, cls = "btn small") => h("button", { type: "button", class: cls, onClick: fn }, label);
    const actions = [];
    if (["queued", "running"].includes(j.status)) actions.push(act("Cancel", async () => { if (confirm("Cancel " + j.title + "?")) { await api("/api/jobs/" + j.id + "/cancel", { method: "POST" }); pollJobs(); } }, "btn small danger"));
    else {
      actions.push(act("Run again", async () => { const n = await api("/api/jobs/" + j.id + "/rerun", { method: "POST" }); JOBVIEW.selected = n.id; pollJobs(true); }));
      actions.push(act("Remove", async () => { await api("/api/jobs/" + j.id, { method: "DELETE" }); JOBVIEW.selected = null; pollJobs(true); }));
    }
    actions.push(act("Show script", async () => {
      const s = await api("/api/jobs/" + j.id + "/script");
      const dlg = h("dialog", { "aria-label": "Job script" }); const close = () => { dlg.close(); dlg.remove(); };
      dlg.append(h("div", { class: "dlg-head" }, h("h3", {}, "Script for " + j.title)), h("div", { class: "dlg-body" }, h("pre", { class: "log", style: "height:auto;min-height:0" }, s)),
        h("div", { class: "dlg-foot" }, h("span", { class: "spacer" }), h("button", { type: "button", class: "btn", onClick: close }, "Close")));
      document.body.append(dlg); dlg.showModal();
    }));
    if (j.cwd) actions.push(act("Open folder", () => api("/api/open", { body: { path: j.cwd } }).catch((e) => toast(e.message, "error"))));
    const extras = [];
    if (j.status === "succeeded" && j.outputs && j.outputs.table) {
      const tbl = h("div");
      extras.push(h("div", { class: "row", style: "margin:8px 0" }, h("span", { class: "mono help" }, j.outputs.table),
        act("Preview table", async () => {
          try {
            const t = await api("/api/table?" + qs({ path: j.outputs.table }));
            tbl.replaceChildren(h("div", { class: "table-wrap", style: "max-height:300px;overflow:auto;margin-top:8px" }, h("table", { class: "data" },
              h("thead", {}, h("tr", {}, t.columns.map((c) => h("th", {}, c)))), h("tbody", {}, t.rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c))))))),
              h("div", { class: "help" }, t.total_rows + " rows"));
          } catch (e) { toast(e.message, "error"); }
        }), act("Open file", () => api("/api/open", { body: { path: j.outputs.table } }).catch((e) => toast(e.message, "error")))), tbl);
    }
    if (j.status === "succeeded" && j.outputs && j.outputs.glmdir) {
      extras.push(h("div", { class: "row", style: "margin:8px 0" }, act("See results", () => { G.tab = "results"; G.results.path = j.outputs.glmdir; G.save(); location.hash = "#/group"; })));
    }
    fill(detail,
      h("div", { class: "row", style: "margin-bottom:6px" }, h("h2", { style: "margin:0;font-size:17px;flex:1;min-width:200px" }, j.title), h("span", { class: "badge " + j.status }, STATUS_LABEL[j.status])),
      h("div", { class: "help", style: "margin-bottom:10px" },
        "Added " + fmtTime(j.created) + (j.started ? ", started " + fmtTime(j.started) : "") + (j.finished ? ", ended " + fmtTime(j.finished) : "") +
        (j.started ? " (" + duration(j.started, j.finished) + ")" : "") + (j.exit_code !== null && j.exit_code !== undefined ? ", exit code " + j.exit_code : "")),
      j.note ? h("div", { class: "notice " + (j.status === "failed" ? "error" : "info") }, j.note) : null,
      j.status === "queued" && j.depends_on && j.depends_on.length ? h("div", { class: "notice info" }, "Waiting for an earlier job in its chain to finish.") : null,
      h("div", { class: "row", style: "margin-bottom:10px" }, actions), extras, logEl);
    await pullLog(j);
  }
  async function pullLog(j) {
    try {
      const r = await api("/api/jobs/" + j.id + "/log?" + qs({ offset: JOBVIEW.offset }));
      if (JOBVIEW.selected !== j.id) return;
      if (logEl.dataset.placeholder && r.text) { logEl.textContent = ""; delete logEl.dataset.placeholder; }
      if (r.truncated) logEl.textContent = "[showing the end of a long log]\n";
      if (r.text) { logEl.append(r.text); JOBVIEW.offset = r.offset; if (follow) logEl.scrollTop = logEl.scrollHeight; }
      if (!logEl.textContent && j.status === "queued") { logEl.textContent = "Waiting to start."; logEl.dataset.placeholder = "1"; }
    } catch (e) { /* job may have been removed */ }
  }
  clearInterval(JOBVIEW.timer);
  let lastStatus = null;
  JOBVIEW.timer = setInterval(() => {
    if (!document.body.contains(listEl)) { clearInterval(JOBVIEW.timer); return; }
    drawList();
    const j = JOBS.find((x) => x.id === JOBVIEW.selected);
    if (j) {
      if (j.status !== lastStatus) { lastStatus = j.status; drawDetail(false); }
      else if (logEl) pullLog(j);
    }
  }, 1500);
  pollJobs().then(() => { if (!JOBVIEW.selected && JOBS[0]) JOBVIEW.selected = JOBS[0].id; drawList(); drawDetail(true); lastStatus = (JOBS.find((x) => x.id === JOBVIEW.selected) || {}).status; });
  return [pageShell("Jobs", "Everything started from this app. Jobs keep running if you close the browser or stop the server.",
    h("div", { class: "row", style: "margin-bottom:12px" }, filterSeg, h("span", { class: "spacer" }),
      h("button", { type: "button", class: "btn", onClick: async () => { const r = await api("/api/jobs/clear", { method: "POST" }); toast("Removed " + r.removed + " finished job(s)."); pollJobs(true); } }, "Remove finished jobs")),
    h("div", { class: "jobs-layout" }, listEl, detail))];
}

async function pollJobs(redraw) {
  try {
    JOBS = (await api("/api/jobs")).jobs;
    const active = JOBS.filter((j) => ["queued", "running"].includes(j.status)).length;
    const badge = document.getElementById("jobs-count");
    if (badge) { badge.textContent = active; badge.hidden = !active; }
    if (redraw && currentPage() === "jobs") render();
  } catch (e) { /* server may be restarting */ }
}

// ---------- Setup
function pageSetup() {
  const st = Object.assign({}, SETTINGS);
  const checkEl = h("div", {}, h("div", { class: "empty" }, "Checking…"));
  const runCheck = async () => {
    try {
      const r = await api("/api/check");
      checkEl.replaceChildren(h("p", { class: "help", style: "margin-top:0" }, r.os + ", " + r.cpus + " CPU threads"),
        h("ul", { class: "checklist" }, r.items.map((i) => h("li", {},
          h("span", { class: "mark " + (i.ok ? "ok" : "no"), "aria-label": i.ok ? "OK" : "Missing" }, i.ok ? "✓" : "✗"),
          h("span", {}, i.name), h("span", {}, h("div", { class: "detail" }, i.detail), !i.ok && i.hint ? h("div", { class: "help" }, i.hint) : null)))));
    } catch (e) { checkEl.replaceChildren(h("div", { class: "notice error" }, e.message)); }
  };
  runCheck();
  const saveSettings = async () => {
    try { SETTINGS = await api("/api/settings", { body: st }); SUBJECTS = null; toast("Settings saved.", "ok"); runCheck(); } catch (e) { toast(e.message, "error"); }
  };
  const fs = formState("install.fs", { option: "", install_dir: "", license: "", subjects_dir: "", bashrc: true, apply: true });
  const fast = formState("install.fast", { install_dir: "", bashrc: true, apply: true });
  const fsScript = h("div"), fastScript = h("div");
  const pkg = h("div", {}, h("div", { class: "empty" }, "Loading packages…"));
  api("/api/setup/options").then((o) => {
    if (!fs.option && o.freesurfer[0]) fs.option = o.freesurfer[0].id;
    pkg.replaceChildren(select(fs, "option", o.freesurfer.map((x) => [x.id,
      "FreeSurfer " + x.version + ", Ubuntu " + x.ubuntu + " (" + (x.kind === "deb" ? ".deb package" : "tar archive") + ")" + (x.match ? ", matches this computer" : "")])),
    h("div", { class: "help" }, "This computer: " + (o.os || "unknown") + ". FreeSurfer 8 is distributed as .deb packages that install to /usr/local/freesurfer/<version>."));
  }).catch((e) => pkg.replaceChildren(h("div", { class: "notice error" }, e.message)));
  const install = async (endpoint, body, out, action) => {
    try {
      const r = await api(endpoint, { body: Object.assign({}, body, { action }) });
      fill(out,
        r.opened ? h("div", { class: "notice ok" }, "Opened a terminal. Enter your password there when sudo asks. Settings were updated; check the environment when it finishes.") : null,
        r.job ? h("div", { class: "notice ok" }, "Started as a job. Follow it in ", h("a", { href: "#/jobs" }, "Jobs"), ".") : null,
        h("p", { class: "help" }, "Script saved to ", h("code", {}, r.path)),
        h("pre", { class: "log", style: "height:auto;max-height:320px;min-height:0" }, r.script));
      if (action !== "script") { SETTINGS = await api("/api/settings"); pollJobs(); }
    } catch (e) { toast(e.message, "error"); }
  };
  const p = (k, opts) => pathInput(st, k, opts);
  return [pageShell("Setup", "Tell the app where FreeSurfer and your data live, check that everything is found, or install what is missing.",
    section("Locations", null, h("div", { class: "grid two" },
      field("SUBJECTS_DIR", p("SUBJECTS_DIR", { dir: true }), "Default output and input folder for subjects."),
      field("FREESURFER_HOME", p("FREESURFER_HOME", { dir: true }), "The folder that contains SetUpFreeSurfer.sh."),
      field("FreeSurfer license", p("FS_LICENSE", { exts: ".txt,.license", start: SETTINGS.FREESURFER_HOME }), "license.txt, free from surfer.nmr.mgh.harvard.edu/registration.html"),
      field("FASTSURFER_HOME", p("FASTSURFER_HOME", { dir: true }), "Optional. The folder that contains run_fastsurfer.sh."),
      field("Jobs at the same time", numInput(st, "max_parallel_jobs", { min: 1 }), "Others wait in the queue. recon-all uses about 4 GB of memory per job."),
      field("Default threads per job", numInput(st, "default_threads", { min: 1 })),
      field("Python for FastSurfer", textInput(st, "python", {}))),
      h("div", { class: "row end", style: "margin-top:14px" }, h("button", { type: "button", class: "btn primary", onClick: saveSettings }, "Save settings"))),
    section("Environment", null, checkEl, h("div", { class: "row", style: "margin-top:10px" }, h("button", { type: "button", class: "btn", onClick: runCheck }, "Check again"))),
    section("Install FreeSurfer", "Downloads about 10 GB and installs the system packages FreeSurfer needs. Installing needs sudo, so it runs in a terminal window where you can type your password.",
      h("div", { class: "grid two" },
        field("Package", pkg),
        field("Download to", pathInput(fs, "install_dir", { dir: true, start: "~" }), "For a tar archive this is also where FreeSurfer is unpacked."),
        field("License file", pathInput(fs, "license", { exts: ".txt" }), "Copied into the installation."),
        field("SUBJECTS_DIR", pathInput(fs, "subjects_dir", { dir: true, placeholder: "Default: FREESURFER_HOME/subjects" }))),
      h("div", { class: "checks", style: "margin-top:12px" }, checkbox(fs, "bashrc", "Add FreeSurfer to ~/.bashrc"), checkbox(fs, "apply", "Use the new location in these settings")),
      h("div", { class: "row end", style: "margin-top:12px" },
        h("button", { type: "button", class: "btn", onClick: () => install("/api/setup/freesurfer", fs, fsScript, "script") }, "Show install script"),
        h("button", { type: "button", class: "btn primary", onClick: () => install("/api/setup/freesurfer", fs, fsScript, "terminal") }, "Install in a terminal")),
      fsScript),
    section("Install FastSurfer", "Clones the stable branch from GitHub, installs its Python packages and downloads the network weights. No sudo needed.",
      field("Install into", pathInput(fast, "install_dir", { dir: true, start: "~" }), "A fastsurfer folder is created here."),
      h("div", { class: "checks", style: "margin-top:12px" }, checkbox(fast, "bashrc", "Add FASTSURFER_HOME to ~/.bashrc"), checkbox(fast, "apply", "Use the new location in these settings")),
      h("div", { class: "row end", style: "margin-top:12px" },
        h("button", { type: "button", class: "btn", onClick: () => install("/api/setup/fastsurfer", fast, fastScript, "script") }, "Show install script"),
        h("button", { type: "button", class: "btn", onClick: () => install("/api/setup/fastsurfer", fast, fastScript, "terminal") }, "Install in a terminal"),
        h("button", { type: "button", class: "btn primary", onClick: () => install("/api/setup/fastsurfer", fast, fastScript, "job") }, "Install as a job")),
      fastScript))];
}

// ------------------------------------------------------------------ router
const PAGES = [
  { id: "recon", name: "Cortical reconstruction", color: "--lut-cortex", lut: "Left-Cerebral-Cortex (205 62 78)", render: pageRecon },
  { id: "fastsurfer", name: "FastSurfer", color: "--lut-thalamus", lut: "Left-Thalamus (0 118 14)", render: pageFastSurfer },
  { id: "long", name: "Longitudinal", color: "--lut-caudate", lut: "Left-Caudate (122 186 220)", render: pageLongitudinal },
  { id: "group", name: "Group analysis", color: "--lut-hippocampus", lut: "Left-Hippocampus (220 216 20)", render: pageGroup },
  { id: "roi", name: "ROI tables", color: "--lut-putamen", lut: "Left-Putamen (236 13 176)", render: pageROI },
  { id: "freeview", name: "Freeview", color: "--lut-ventricle", lut: "Left-Lateral-Ventricle (120 18 134)", render: pageFreeview },
  { id: "jobs", name: "Jobs", color: "--lut-pallidum", lut: "Left-Pallidum (12 48 255)", render: pageJobs },
  { id: "setup", name: "Setup", color: "--lut-wm", lut: "Left-Cerebral-White-Matter (245 245 245)", render: pageSetup },
];
function currentPage() { const id = (location.hash.match(/^#\/(\w+)/) || [])[1]; return PAGES.some((p) => p.id === id) ? id : null; }
function render() {
  const id = currentPage() || (SETTINGS.FREESURFER_HOME ? "recon" : "setup");
  const page = PAGES.find((p) => p.id === id);
  document.querySelectorAll(".nav-item").forEach((b) => { if (b.dataset.page === id) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  const main = document.getElementById("main");
  const scroller = h("div", { class: "page" });
  append(scroller, [page.render()]);
  main.replaceChildren(scroller);
  document.title = page.name + " - FreeSurfer GUI";
}
function buildNav() {
  document.getElementById("nav").replaceChildren(...PAGES.map((p) => h("li", {}, h("a", {
    class: "nav-item", href: "#/" + p.id, "data-page": p.id, style: "text-decoration:none",
  }, h("span", { class: "swatch", style: "background:var(" + p.color + ")", title: "FreeSurferColorLUT: " + p.lut }), p.name,
    p.id === "jobs" ? h("span", { class: "nav-count", id: "jobs-count", hidden: true }, "0") : null))));
}
function initTheme() {
  const sel = document.getElementById("theme");
  sel.value = store.get("theme", "system");
  const apply = () => {
    const t = sel.value;
    const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  };
  sel.addEventListener("change", () => { try { localStorage.setItem("fsgui.theme", sel.value); } catch (e) { /* ignore */ } apply(); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply);
}

(async function start() {
  buildNav();
  initTheme();
  try { SETTINGS = await api("/api/settings"); } catch (e) { toast(e.message, "error"); }
  window.addEventListener("hashchange", render);
  render();
  pollJobs();
  setInterval(pollJobs, 3000);
})();
