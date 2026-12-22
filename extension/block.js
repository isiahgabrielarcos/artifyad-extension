/* BLOCK page (under EXTRA).
 *
 * The BATCH page scores a set and reports one number per metric. One number
 * has no variability and so admits no test. This page runs the same pictures,
 * partitions them into disjoint stratified blocks (k = 20 on the finished
 * dataset), and reports the four specific problems over that partition.
 *
 * WHERE THE STATISTICS RUN, AND WHY NOT HERE
 *
 * The partition, the block metrics and both t-tests run on the detection
 * service, through POST /blocks, against `common/block_tests.py`. They are not
 * reimplemented in JavaScript. A second implementation of a t-test is free to
 * drift from the first, and a drifting t-test is worse than no t-test: the
 * page would keep producing plausible p-values that no longer match what the
 * offline tooling reports for the same run.
 *
 * So this page's job is to collect per-image results, hand them over, and
 * render what comes back.
 *
 * WHAT EACH SOP NEEDS
 *
 *   SOP 1  the run alone.
 *   SOP 2  baseline predictions as well. It is a COMPARISON: without a second
 *          framework there is nothing to compare against, and the page says so
 *          rather than showing an empty table.
 *   SOP 3  the deletion test measured on every picture.
 *   SOP 4  the same, plus the paired test over it.
 *
 * THE DEMO SET
 *
 * "Load the demo set" reads `demo-block/` from inside the extension package:
 * the pictures named in its PROVENANCE.csv, its labels, and the baselines
 * listed in its index.json. Extension pages may fetch their own files, so
 * nothing needs to be chosen by hand.
 */

const BACKEND = ARTIFYAD_SERVER;
const DEMO = 'demo-block/';
const $ = (id) => document.getElementById(id);

const CHANNELS = [
  { key: 'edge_spatial',        name: 'Edges',        sub: 'spatial branch' },
  { key: 'edge_frequency',      name: 'Edges',        sub: 'frequency analysis' },
  { key: 'texture_spatial',     name: 'Texture',      sub: 'spatial branch' },
  { key: 'texture_frequency',   name: 'Texture',      sub: 'frequency analysis' },
  { key: 'structure_spatial',   name: 'Image structural consistency', sub: 'spatial branch' },
  { key: 'structure_frequency', name: 'Image structural consistency', sub: 'frequency analysis' },
  { key: 'spectral',            name: 'Spectral patterns',  sub: 'frequency analysis' },
  { key: 'fusion',              name: 'Combined analysis',  sub: 'fusion block' }
];


const state = {
  queue: [], prov: new Map(), baselines: {},
  items: [], running: false, stopped: false, report: null, source: ''
};
let serverUp = null;

function isBad(v){ return v === null || v === undefined || isNaN(v); }

const esc = (s) => String(s).replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function fmtDur(ms){
  const s = Math.round(ms / 1000);
  if(s < 60) return s + ' s';
  const m = Math.round(s / 60);
  if(m < 60) return m + ' min';
  const h = Math.floor(m / 60), mm = m % 60;
  return h + ' h' + (mm ? ' ' + mm + ' min' : '');
}

/* ======================================================================== *
 *  small UI helpers
 * ======================================================================== */

function setChip(id, kind, text){
  const el = $(id);
  el.className = 'status-chip' + (kind ? ' ' + kind : '');
  el.querySelector('span').textContent = text;
}

/** A message in one of three places: the pictures step, the baselines step,
 *  or the run step. Each has its own element so a load message is never
 *  overwritten by a run message. */
function note(html, kind, where){
  const el = $(where === 'run' ? 'run-error' : where === 'base' ? 'base-note' : 'pics-note');
  el.hidden = false;
  el.className = 'notice ' + (kind === 'err' ? 'err' : kind === 'ok' ? 'ok'
                            : kind === 'warn' ? 'warn' : 'info');
  el.innerHTML = html;
}
function hideNote(where){
  $(where === 'run' ? 'run-error' : where === 'base' ? 'base-note' : 'pics-note').hidden = true;
}

const EMPTY = {
  sop1: '<b>No results yet.</b> Load pictures in step 1, then press Start.',
  sop2: '<b>Needs baselines.</b> SOP 2 is a comparison. Add at least one baseline in step 2 (the demo set loads three), then run.',
  sop3: '<b>Needs the deletion test.</b> Switch it on in step 3 and run. It measures all eight evidence channels on every picture.'
};
EMPTY.sop4 = EMPTY.sop3;
EMPTY.sop2alone = '<b>Skipped.</b> This run is ArtifyAD alone, so there is nothing to compare against. SOP 1, SOP 3 and SOP 4 do not need a baseline. Untick "Run ArtifyAD alone" in step 2 to compare.';

/* Run ArtifyAD on its own: SOP 2 is a comparison, so it is the one problem
 * that is skipped. Baselines that are loaded stay loaded; they are just not
 * sent. */
function aloneMode(){ return $('f-alone').checked; }
function sop2Empty(){ return aloneMode() ? EMPTY.sop2alone : EMPTY.sop2; }
function setAlone(on){ $('f-alone').checked = on; applyAlone(); }
function applyAlone(){
  const on = aloneMode();
  $('step-base').classList.toggle('is-alone', on);
  if(!state.report) $('sop2-body').innerHTML = '<div class="empty-state">' + sop2Empty() + '</div>';
  else note('Run again for the change to apply.', 'info', 'run');
  refreshAll();
}

const TABS = ['sop1', 'blocks', 'sop2', 'sop3', 'sop4', 'method'];

function selectTab(id, focus){
  TABS.forEach(t => {
    const on = t === id;
    const b = $('tab-' + t);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
    $('panel-' + t).hidden = !on;
  });
  if(focus) $('tab-' + id).focus();
}

function setDot(id, kind){ $('dot-' + id).className = 'tab-dot' + (kind ? ' ' + kind : ''); }

function setBusy(on){
  ['btn-demo', 'btn-dir', 'btn-zip', 'btn-files', 'btn-clear', 'btn-base',
   'btn-base-clear'].forEach(id => { $(id).disabled = on || $(id).dataset.off === '1'; });
  $('f-deletion').disabled = on;
  $('f-alone').disabled = on;
  document.querySelectorAll('[data-sample], #btn-sample-all').forEach(b => { b.disabled = on || b.dataset.off === '1'; });
  $('f-k').disabled = on; $('f-seed').disabled = on;
  $('dz-pics').style.pointerEvents = on ? 'none' : '';
  $('dz-base').style.pointerEvents = on ? 'none' : '';
  $('run-track').classList.toggle('live', on);
}

/* The enabled state of the buttons that depend on what is loaded. Kept in one
 * place so every route in (demo, zip, folder, drop) ends the same way. */
function refreshAll(){
  const n = state.queue.length;
  const lab = state.queue.filter(i => i.label === 0 || i.label === 1).length;
  const nb = Object.keys(state.baselines).length;

  setChip('chip-pics', n ? 'ok' : '', n ? n + ' pictures' : 'No pictures');
  if(aloneMode()) setChip('chip-base', '', 'ArtifyAD alone');
  else setChip('chip-base', nb ? 'ok' : '', nb ? nb + (nb === 1 ? ' baseline' : ' baselines') : 'No baselines');
  $('step-pics').classList.toggle('is-done', n > 0);
  $('step-base').classList.toggle('is-done', nb > 0);

  $('btn-clear').dataset.off = n ? '0' : '1';
  $('btn-base-clear').dataset.off = nb ? '0' : '1';
  if(!state.running){
    $('btn-clear').disabled = !n;
    $('btn-base-clear').disabled = !nb;
  }

  let why = '';
  if(state.running) why = 'Running.';
  else if(!n) why = 'Load pictures first.';
  else if(!lab) why = 'None of the pictures has a stated class.';
  else if(serverUp === false) why = 'The detector looks offline. Wait a minute, then press the Detector chip.';
  $('btn-start').disabled = state.running || !lab;
  $('start-why').textContent = why;
  updateEstimate();
}

function updateEstimate(){
  const n = state.queue.length;
  const el = $('del-est');
  const base = 'Needed for SOP 3 and SOP 4. All eight evidence channels, about 32 s per picture';
  if(!n){ el.textContent = base + '.'; el.classList.remove('warn'); return; }
  const ms = n * 32000;
  el.textContent = base + ': about ' + fmtDur(ms) + ' for these ' + n + ' pictures.';
  el.classList.toggle('warn', $('f-deletion').checked && ms > 20 * 60 * 1000);
}

/** Back to the empty report. `keepRun` leaves the progress line alone. */
function clearReport(keepRun){
  state.items = []; state.report = null;
  ['sop1', 'sop2', 'sop3', 'sop4'].forEach(k => {
    $(k + '-body').innerHTML = '<div class="empty-state">' + (k === 'sop2' ? sop2Empty() : EMPTY[k]) + '</div>';
    setDot(k, '');
  });
  $('blocks-body').innerHTML = '<tr class="empty-row"><td colspan="7">No run yet.</td></tr>';
  $('blocks-title').textContent = 'The blocks';
  setDot('blocks', '');
  $('k-note').hidden = true;
  ['sum-n', 'sum-k', 'sum-acc', 'sum-prec', 'sum-rec', 'sum-s2', 'sum-s4'].forEach(id => {
    $(id).textContent = '\u2014';
    const s = $(id + '-s'); if(s) s.innerHTML = '&nbsp;';
    $(id).closest('.sum-tile').classList.remove('good', 'dim');
  });
  $('btn-export').disabled = true; $('btn-export-csv').disabled = true;
  if(!keepRun){
    $('progress').textContent = 'No run yet.';
    setBar(0);
    hideNote('run');
  }
}

function setBar(p){
  $('run-bar').style.width = p.toFixed(1) + '%';
  $('run-track').setAttribute('aria-valuenow', String(Math.round(p)));
  const pct = $('run-pct'); if(pct) pct.textContent = Math.round(p) + '%';
}

/* ======================================================================== *
 *  detector status
 * ======================================================================== */

async function checkHealth(){
  setChip('chip-server', 'busy', 'Detector: checking');
  try{
    const r = await fetch(BACKEND + '/health', { signal: AbortSignal.timeout(90000) });
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    serverUp = true;
    setChip('chip-server', 'ok', 'Detector online' + (j.model ? ' \u00b7 ' + j.model : ''));
  }catch(e){
    serverUp = false;
    setChip('chip-server', 'bad', 'Detector offline');
  }
  refreshAll();
  return serverUp;
}

/* ======================================================================== *
 *  inputs
 * ======================================================================== */

const f4 = (v) => (v === null || v === undefined || isNaN(v))
  ? '-' : Number(v).toFixed(4);
const pct = (v) => (v === null || v === undefined || isNaN(v))
  ? '-' : (Number(v) * 100).toFixed(2) + '%';

/** PROVENANCE.csv carries the stratification variables the partition needs:
 *  class, source generator, art category and background type. labels.csv
 *  carries only the class. Whichever is present is used; when neither is, the
 *  partition falls back to stratifying on class alone and says so. */
function parseProvenance(text){
  const out = new Map();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if(!lines.length) return out;
  const head = lines[0].split(',').map(h => h.trim().toLowerCase());
  const ix = (n) => head.indexOf(n);
  const iPath = ix('path'), iCls = ix('label');
  if(iPath < 0) return out;
  const cols = { generator: ix('generator'), category: ix('category'),
                 background: ix('background') };
  for(let i = 1; i < lines.length; i++){
    const c = lines[i].split(',');
    if(c.length <= iPath) continue;
    const rec = { cls: iCls >= 0 ? (c[iCls] || '').trim() : '' };
    for(const k in cols) if(cols[k] >= 0) rec[k] = (c[cols[k]] || '').trim();
    out.set(c[iPath].trim().toLowerCase(), rec);
  }
  return out;
}

/** A baseline predictions.csv as tools/evaluate.py writes it. Keyed on the
 *  basename, because the manifest path and the zip path differ in prefix but
 *  name the same picture. */
function parsePredictions(text){
  const out = new Map();
  const lines = text.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
  if(!lines.length) return out;
  const head = lines[0].split(',').map(h => h.trim().toLowerCase());
  const iP = head.indexOf('path'), iProb = head.indexOf('prob_ai');
  if(iP < 0 || iProb < 0) return out;
  for(let i = 1; i < lines.length; i++){
    const c = lines[i].split(',');
    if(c.length <= Math.max(iP, iProb)) continue;
    const base = c[iP].trim().split(/[\\/]/).pop().toLowerCase();
    out.set(base, Number(c[iProb]));
  }
  return out;
}


/* What was loaded, in terms a viewer can check: the class split, where the
 * pictures came from, and which labels the partition will stratify on. */
function renderPicsSummary(source){
  const q = state.queue;
  const ai = q.filter(i => i.label === 1).length;
  const hu = q.filter(i => i.label === 0).length;
  const un = q.length - ai - hu;
  const provOf = (it) => state.prov.get(it.path.toLowerCase())
                      || state.prov.get(baseName(it.path).toLowerCase()) || null;
  const tally = (key) => {
    const m = new Map();
    q.forEach(it => { const p = provOf(it); const v = p && p[key]; if(v) m.set(v, (m.get(v) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const tags = (rows, max) => {
    const shown = rows.slice(0, max).map(([k, v]) =>
      `<span class="tag">${esc(k)}<em>${v}</em></span>`).join('');
    return shown + (rows.length > max ? `<span class="tag"><em>+${rows.length - max} more</em></span>` : '');
  };
  const gens = tally('generator'), bgs = tally('background'), cats = tally('category');
  const strat = state.prov.size
    ? 'class, generator, category and background'
    : 'class only (no <code>PROVENANCE.csv</code> was found)';
  let html = '<div class="loaded-stats">'
    + `<div class="loaded-stat"><b>${ai}</b><span>AI</span></div>`
    + `<div class="loaded-stat"><b>${hu}</b><span>Human</span></div>`
    + `<div class="loaded-stat"><b>${un || q.length}</b><span>${un ? 'No class' : 'Total'}</span></div>`
    + '</div>';
  html += `<div class="loaded-line">From <strong>${esc(source)}</strong>. Blocks will be stratified on <strong>${strat}</strong>.</div>`;
  if(gens.length) html += `<div class="tag-row" title="source generators">${tags(gens, 5)}</div>`;
  if(bgs.length) html += `<div class="tag-row" title="background types">${tags(bgs, 3)}</div>`;
  if(cats.length) html += `<div class="loaded-line">${cats.length} art categories.</div>`;
  $('pics-summary').innerHTML = html;
  $('pics-summary').hidden = false;
}

async function load(raw, source){
  clearReport(false);
  const { labels, provenance, images } = await splitSidecars(raw, parseProvenance);
  state.prov = provenance || new Map();
  state.queue = collectImages(images, labels);
  state.source = source;

  if(!state.queue.length){
    $('pics-summary').hidden = true;
    note('No images found in what you chose. ArtifyAD reads .jpg, .png, '
       + '.webp, .bmp, .gif and .avif.', 'err');
    refreshAll(); renderBaselines();
    return;
  }

  const labelled = state.queue.filter(i => i.label === 0 || i.label === 1).length;
  if(labelled < state.queue.length){
    note(`<strong>${state.queue.length - labelled}</strong> pictures carry no stated class `
       + 'and will be left out of every metric.', labelled ? 'warn' : 'err');
  } else {
    hideNote();
  }
  renderPicsSummary(source);
  refreshAll(); renderBaselines();
}

async function loadZip(file){
  // readZip hands back {name, bytes}; load() takes {path, blob}, the same shape
  // a folder or a loose selection produces.
  const entries = await readZip(file);
  await load(entries.map(e => ({
    path: e.name, blob: new Blob([e.bytes], { type: mimeFor(e.name) }) })), file.name);
}

/** A folder or a loose selection. `webkitRelativePath` carries the folder
 *  structure where the browser has it, which is what lets a nested
 *  ai/ and human/ layout still name its own classes. */
async function loadFiles(list, source){
  const raw = [];
  for(const f of list){
    raw.push({ path: (f.webkitRelativePath || f.name).replace(/\\/g, '/'), blob: f });
  }
  await load(raw, source);
}

async function ingest(list){
  const files = [...list];
  if(!files.length) return;
  if(files.length === 1 && /\.zip$/i.test(files[0].name)) return loadZip(files[0]);
  await loadFiles(files, files.length + ' files');
}

/* ---- baselines ---------------------------------------------------------- */

function matchedCount(m){
  return state.queue.filter(it => m.has(baseName(it.path).toLowerCase())).length;
}

function renderBaselines(){
  const names = Object.keys(state.baselines);
  const n = state.queue.length;
  $('base-chips').innerHTML = names.map(name => {
    const m = state.baselines[name];
    const hit = n ? matchedCount(m) : null;
    const frac = hit === null ? `${m.size} rows` : `${hit}/${n} matched`;
    return `<span class="base-chip">${baseLabel(name)} <small>${frac}</small>`
         + `<button type="button" data-name="${esc(name)}" aria-label="Remove ${esc(name)}">\u2715</button></span>`;
  }).join('');
  // A baseline that names a different set of pictures is the usual way SOP 2
  // goes wrong, so say so here instead of letting the test run on a few rows.
  if(n){
    const poor = names.filter(nm => matchedCount(state.baselines[nm]) < n * 0.5);
    if(poor.length){
      note(`<strong>${poor.map(esc).join(', ')}</strong> match fewer than half of the loaded pictures. `
         + 'Check the file was written for these pictures; rows are matched on the file name.', 'warn', 'base');
    } else hideNote('base');
  } else hideNote('base');
  const SAMPLES = ['ladevic2024', 'wolter2022', 'mancho2026'];
  document.querySelectorAll('[data-sample]').forEach(b => {
    const have = !!state.baselines[b.dataset.sample];
    b.dataset.off = have ? '1' : '0';
    b.disabled = have || state.running;
    b.title = have ? 'Already loaded' : '';
  });
  const all = SAMPLES.every(nm => state.baselines[nm]);
  $('btn-sample-all').dataset.off = all ? '1' : '0';
  $('btn-sample-all').disabled = all || state.running;
  refreshAll();
}

/** One or more of the sample baseline files that ship with the demo set. They
 *  were written for the demo pictures, so against any other set they match
 *  nothing, and the chip says so. */
async function loadSample(names){
  try{
    const idx = await (await fetchOk(DEMO + 'index.json')).json();
    const files = [];
    for(const nm of names){
      const path = (idx.baselines || []).find(b => b.toLowerCase().includes(nm.toLowerCase()));
      if(!path) throw new Error('there is no sample file for ' + nm);
      const t = await (await fetchOk(DEMO + path)).text();
      files.push({ name: path.split('/').pop(), text: async () => t });
    }
    await loadBaselines(files);
  }catch(e){
    note('Could not load the sample: ' + esc(e.message), 'err', 'base');
  }
}

async function loadBaselines(list){
  let added = 0;
  for(const f of list){
    const m = parsePredictions(await f.text());
    // `predictions_ladevic2024.csv` names the baseline `ladevic2024`. The
    // prefix is how the evaluation tooling names its output, not part of the
    // framework's name, and it would otherwise head every comparison table.
    if(m.size){
      const name = f.name.replace(/\.csv$/i, '').replace(/^predictions[_-]?/i, '');
      state.baselines[name || f.name] = m;
      added++;
    }
  }
  renderBaselines();
  if(!added) note('No usable baseline predictions in those files. They need a <code>path</code> '
                + 'and a <code>prob_ai</code> column.', 'err', 'base');
}

/* ---- the demo set ------------------------------------------------------- */

async function fetchOk(url){
  // A dropped connection is retried twice. A 404 is not: that is a missing
  // file, and retrying it would only delay the message.
  let last;
  for(let a = 0; a < 3; a++){
    try{
      const r = await fetch(url);
      if(!r.ok) throw Object.assign(new Error(url + ': HTTP ' + r.status), { final: true });
      return r;
    }catch(e){
      if(e.final) throw e;
      last = e;
      await new Promise(res => setTimeout(res, 250 * (a + 1)));
    }
  }
  throw new Error(url + ': ' + last.message);
}

async function loadDemo(){
  setBusy(true);
  const btn = $('btn-demo');
  // only the caption changes: the button also holds its icon and sub-line
  const cap = btn.querySelector('strong') || btn;
  cap.textContent = 'Loading the demo set';
  try{
    const idx = await (await fetchOk(DEMO + 'index.json')).json();
    const provText = await (await fetchOk(DEMO + idx.pictures)).text();
    const labText = idx.labels ? await (await fetchOk(DEMO + idx.labels)).text() : '';
    const paths = provText.split(/\r?\n/).slice(1)
      .map(l => l.split(',')[0].trim()).filter(Boolean);

    const raw = [];
    const todo = paths.slice();
    const worker = async () => {
      while(todo.length){
        const p = todo.shift();
        raw.push({ path: p, blob: await (await fetchOk(DEMO + p)).blob() });
        note(`Loading the demo set: ${raw.length} of ${paths.length}`, 'info');
      }
    };
    await Promise.all(Array.from({ length: 10 }, worker));
    raw.sort((a, b) => a.path.localeCompare(b.path));
    raw.push({ path: 'PROVENANCE.csv', blob: new Blob([provText], { type: 'text/csv' }) });
    if(labText) raw.push({ path: 'labels.csv', blob: new Blob([labText], { type: 'text/csv' }) });
    await load(raw, 'the bundled demo set');

    state.baselines = {};
    const files = [];
    for(const b of (idx.baselines || [])){
      const t = await (await fetchOk(DEMO + b)).text();
      files.push({ name: b.split('/').pop(), text: async () => t });
    }
    await loadBaselines(files);
  }catch(e){
    note('Could not load the demo set: ' + esc(e.message) + '. It lives in '
       + '<code>demo-block/</code> inside the extension folder.', 'err');
  }finally{
    cap.textContent = 'Load the demo set';
    setBusy(false);
    refreshAll();
  }
}

function clearPictures(){
  state.queue = []; state.prov = new Map(); state.source = '';
  $('pics-summary').hidden = true; hideNote();
  clearReport(false);
  renderBaselines(); refreshAll();
}

/* ---- drag and drop ------------------------------------------------------ */

function entryFile(entry){
  return new Promise((res, rej) => entry.file(res, rej));
}
async function walkEntry(entry, prefix, out){
  if(entry.isFile){
    try { out.push({ path: prefix, blob: await entryFile(entry) }); }
    catch(e){ /* unreadable file: skipped rather than failing the whole drop */ }
    return;
  }
  const reader = entry.createReader();
  // readEntries returns at most 100 at a time and must be called until empty.
  for(;;){
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if(!batch.length) break;
    for(const en of batch) await walkEntry(en, prefix + '/' + en.name, out);
  }
}

function wireDropzone(el, onDrop, onActivate){
  ['dragenter', 'dragover'].forEach(ev => el.addEventListener(ev, e => {
    e.preventDefault(); if(!state.running) el.classList.add('hot');
  }));
  ['dragleave', 'drop'].forEach(ev => el.addEventListener(ev, () => el.classList.remove('hot')));
  el.addEventListener('drop', e => { e.preventDefault(); if(!state.running) onDrop(e); });
  // The picker buttons sit inside the drop box, as on the Batch page; a click on
  // one of them is that button's own action, not a click on the box.
  el.addEventListener('click', e => { if(!e.target.closest('button')) onActivate(); });
  el.addEventListener('keydown', e => {
    if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); onActivate(); }
  });
}

/* ======================================================================== *
 *  the run
 * ======================================================================== */

function toDataURL(blob){
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('could not read the file'));
    r.readAsDataURL(blob);
  });
}

async function analyseOne(item, deletion){
  const dataUrl = await toDataURL(item.blob);
  const resp = await fetch(BACKEND + '/detect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl, overlay: false, maps: false,
                           deletion: deletion })
  });
  if(!resp.ok) throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
  return resp.json();
}


async function run(){
  if(state.running) return;
  hideNote('run');
  if(!(await checkHealth())){
    note('The detector is not reachable at <code>' + BACKEND + '</code>. It may be waking up. Wait a minute, press the '
       + 'Detector chip to check, then Start again.', 'err', 'run');
    return;
  }
  clearReport(true);
  state.running = true; state.stopped = false; state.items = [];
  setBusy(true); $('btn-stop').disabled = false;
  refreshAll();
  const deletion = $('f-deletion').checked ? 'full' : 'off';
  const t0 = performance.now();
  const total = state.queue.length;
  setBar(0);

  for(let i = 0; i < total && !state.stopped; i++){
    const it = state.queue[i];
    const done = i + 1;
    const el = performance.now() - t0;
    const left = (total - done) * el / done;
    $('progress').textContent =
      `${done} of ${total} \u00b7 ${(el / done / 1000).toFixed(1)} s each`
      + (done > 2 ? ` \u00b7 about ${fmtDur(left)} left` : '');
    setBar(i / total * 100);
    try{
      const r = await analyseOne(it, deletion);
      const audc = {};
      const idl = r.image_deletion;
      if(idl && idl.channels){
        for(const c in idl.channels){
          audc[c] = { targeted: idl.channels[c].audc_targeted,
                      random: idl.channels[c].audc_random };
        }
      }
      const pv = state.prov.get(it.path.toLowerCase())
              || state.prov.get(baseName(it.path).toLowerCase()) || {};
      state.items.push({
        path: it.path,
        label: it.label,
        prob_ai: Number(r.probability_ai),
        cls: pv.cls || (it.label === 1 ? 'ai' : it.label === 0 ? 'human' : ''),
        generator: pv.generator || '', category: pv.category || '',
        background: pv.background || '',
        audc: Object.keys(audc).length ? audc : undefined
      });
    }catch(e){
      note(`Stopped at <code>${esc(it.path)}</code>: ${esc(e.message)}`, 'err', 'run');
      break;
    }
  }

  const finished = state.items.length === total;
  state.running = false;
  $('btn-stop').disabled = true;
  setBusy(false); refreshAll();
  if(state.items.length){
    setBar(finished ? 100 : state.items.length / total * 100);
    await computeBlocks(finished);
  }
}

async function computeBlocks(finished){
  $('progress').textContent = 'Partitioning and testing';
  const alone = aloneMode();
  const baselines = {};
  for(const name in (alone ? {} : state.baselines)){
    const m = state.baselines[name];
    const o = {};
    // Matched on the basename: the manifest path and the zip path differ in
    // prefix but name the same picture.
    state.items.forEach(it => {
      const b = baseName(it.path).toLowerCase();
      if(m.has(b)) o[it.path] = m.get(b);
    });
    if(Object.keys(o).length) baselines[name] = o;
  }
  try{
    const resp = await fetch(BACKEND + '/blocks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // "auto" lets the service pick k from the set size. Chapter 3's k = 20
      // assumes the finished dataset; a demo set would give blocks of ten, so
      // the choice and its cost come back with the report and are shown.
      body: JSON.stringify({ items: state.items,
                             k: kSetting(),
                             seed: Number($('f-seed').value) || 4000,
                             baselines })
    });
    if(!resp.ok) throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
    state.report = await resp.json();
    if(state.report.error) throw new Error(state.report.error);
    state.report._alone = alone;
    render(state.report);
    $('btn-export').disabled = false; $('btn-export-csv').disabled = false;
    $('progress').textContent = (finished ? 'Done. ' : 'Stopped early. ')
      + `${state.items.length} pictures in ${state.report.k} blocks`
      + (alone ? ', ArtifyAD alone.' : '.');
    selectTab('sop1');
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('card-results').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }catch(e){
    note('Could not compute the blocks: ' + esc(e.message), 'err', 'run');
    $('progress').textContent = 'The pictures were scored but the blocks could not be computed.';
  }
}

/* ======================================================================== *
 *  rendering
 * ======================================================================== */

function kSetting(){
  const raw = ($('f-k').value || '').trim().toLowerCase();
  if(!raw || raw === 'auto') return 'auto';
  const n = Number(raw);
  return Number.isFinite(n) && n >= 2 ? n : 'auto';
}

/* The k the run actually used, and what that choice cost. A run at k = 8 is
 * not the test Chapter 3 describes, so the page says so rather than printing
 * a number that looks like the specified one. */
function renderKChoice(r){
  const c = r.k_choice || {};
  const el = $('k-note');
  if(!c.note){ el.hidden = true; return; }
  el.hidden = false;
  el.className = 'notice ' + (c.usable === false ? 'err'
                            : c.reduced ? 'info' : 'ok');
  el.innerHTML = `<strong>k = ${r.k}</strong>, blocks of about `
    + `${c.block_size} pictures. ${c.note}`;
}

function statRow(label, d){
  if(!d || d.mean === null) return `<tr><td>${label}</td><td colspan="4" class="muted">not available</td></tr>`;
  return `<tr><td>${label}</td>`
    + `<td class="num">${pct(d.mean)}</td>`
    + `<td class="num">${d.sd === null ? '-' : d.sd.toFixed(4)}</td>`
    + `<td class="num">${d.ci_low === null ? '-'
        : '(' + pct(d.ci_low) + ', ' + pct(d.ci_high) + ')'}</td>`
    + `<td class="num">${d.n_blocks}</td></tr>`;
}

function renderSop1(r){
  const m = (r.sop1 || {}).metrics || {};
  $('sop1-body').innerHTML =
      '<table class="sop-table"><thead><tr><th>Metric</th><th>Block mean</th>'
    + '<th>SD</th><th>95% CI</th><th>Blocks</th></tr></thead><tbody>'
    + statRow('Accuracy', m.accuracy)
    + statRow('Precision', m.precision)
    + statRow('Recall', m.recall)
    + '</tbody></table>'
    + `<p class="sop-legend">Stratified on <strong>`
    + (r.stratified_on || []).join(', ') + `</strong>. `
    + `${r.n_labelled} of ${r.n_items} pictures carried a stated class and `
    + `entered the metrics. The confidence interval describes the precision of `
    + `the mean; it is not a test against any reference value.</p>`;
}


function mcell(v, why){
  if(v === null || v === undefined || isNaN(v)){
    return '<td class="num"><span class="undef"'
      + (why ? ` title="${why}"` : '') + '>undefined</span></td>';
  }
  const w = Math.max(0, Math.min(1, v)) * 100;
  return `<td class="num"><span class="mv">${pct(v)}</span>`
       + `<span class="mbar"><i style="width:${w.toFixed(1)}%"></i></span></td>`;
}

function renderBlocks(r){
  const rows = [];
  const pb = r.per_block || {};
  for(let b = 0; b < r.k; b++){
    const n = r.block_sizes[b], ai = r.ai_per_block[b];
    rows.push('<tr>'
      + `<td class="num">${b + 1}</td>`
      + `<td class="num">${n}</td><td class="num">${ai}</td>`
      + `<td class="num">${n - ai}</td>`
      + mcell(pb.accuracy && pb.accuracy[b])
      + mcell(pb.precision && pb.precision[b],
          'no image in this block was predicted AI-generated, so Precision has no denominator')
      + mcell(pb.recall && pb.recall[b])
      + '</tr>');
  }
  $('blocks-body').innerHTML = rows.join('');
  $('blocks-title').textContent = `The ${r.k} blocks`;
}

function tile(id, value, sub, cls){
  $(id).textContent = value;
  const s = $(id + '-s'); if(s && sub !== undefined) s.textContent = sub;
  const t = $(id).closest('.sum-tile');
  t.classList.toggle('good', cls === 'good');
  t.classList.toggle('dim', cls === 'dim');
}

/* The one-glance strip above the tabs. Everything in it is read off the same
 * report the tabs render, so the two cannot disagree. */
function renderSummary(r){
  const c = r.k_choice || {};
  tile('sum-n', r.n_labelled, `of ${r.n_items} loaded`);
  tile('sum-k', r.k, c.reduced ? `of about ${c.block_size} each, reduced from ${c.specified_k}`
                               : `of about ${c.block_size} each`);
  const m = (r.sop1 || {}).metrics || {};
  tile('sum-acc', m.accuracy && m.accuracy.mean !== null ? pct(m.accuracy.mean) : '\u2014');
  tile('sum-prec', m.precision && m.precision.mean !== null ? pct(m.precision.mean) : '\u2014');
  tile('sum-rec', m.recall && m.recall.mean !== null ? pct(m.recall.mean) : '\u2014');

  const s2 = r.sop2 || {};
  if(r._alone){
    tile('sum-s2', 'skipped', 'ArtifyAD alone', 'dim');
  } else if(s2.comparisons){
    let sig = 0, tot = 0;
    for(const b in s2.comparisons) for(const k in s2.comparisons[b]){
      tot++; if(s2.comparisons[b][k].significant) sig++;
    }
    tile('sum-s2', `${sig}/${tot}`, 'tests significant');
  } else tile('sum-s2', 'needs baselines', 'step 2', 'dim');

  const s4 = r.sop4 || {};
  if(s4.channels){
    const keys = Object.keys(s4.channels);
    const nf = keys.filter(k => s4.channels[k].outcome === 'faithful').length;
    tile('sum-s4', `${nf}/${keys.length}`, 'channels faithful', nf ? 'good' : undefined);
  } else tile('sum-s4', 'needs deletion', 'step 3', 'dim');
}

function render(r){
  $('k-echo').textContent = r.k;
  renderKChoice(r);
  renderSop1(r); renderBlocks(r); renderSop2(r); renderSop3(r); renderSop4(r);
  if(r._alone) $('sop2-body').innerHTML = '<div class="empty-state">' + EMPTY.sop2alone + '</div>';
  renderSummary(r);
  setDot('sop1', r.sop1 ? 'ok' : 'warn');
  setDot('blocks', 'ok');
  setDot('sop2', r._alone ? '' : (r.sop2 || {}).comparisons ? 'ok' : 'warn');
  setDot('sop3', (r.sop3 || {}).channels ? 'ok' : 'warn');
  setDot('sop4', (r.sop4 || {}).channels ? 'ok' : 'warn');
}

/* ======================================================================== *
 *  export
 * ======================================================================== */

function download(text, name, type){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function blocksCsv(r){
  const pb = r.per_block || {};
  const v = (x) => (x === null || x === undefined || isNaN(x)) ? '' : Number(x).toFixed(6);
  const lines = ['block,images,ai,human,accuracy,precision,recall'];
  for(let b = 0; b < r.k; b++){
    const n = r.block_sizes[b], ai = r.ai_per_block[b];
    lines.push([b + 1, n, ai, n - ai,
      v(pb.accuracy && pb.accuracy[b]), v(pb.precision && pb.precision[b]),
      v(pb.recall && pb.recall[b])].join(','));
  }
  return lines.join('\n') + '\n';
}

function testRow(label, t){
  const sig = t.significant;
  const tone = sig ? (t.mean_difference > 0 ? 'pos' : 'neg') : 'neu';
  const fell = t.test && t.test.indexOf('Wilcoxon') >= 0;
  return '<tr>'
    + `<td>${label}${fell ? '<span class="fallback-tag" title="'
        + (t.normality || '')
        + (isBad(t.p_value) ? '. Fewer than six differences are non-zero, so the signed-rank test cannot be computed and no p-value is reported.' : '') + '">Wilcoxon fallback' + (isBad(t.p_value) ? ', not computable' : '') + '</span>' : ''}</td>`
    + `<td class="num">${pct(t.mean_a)}</td>`
    + `<td class="num">${pct(t.mean_b)}</td>`
    + `<td class="num"><span class="fai ${tone}">`
    + `${t.mean_difference >= 0 ? '+' : ''}${(t.mean_difference * 100).toFixed(2)}pp</span></td>`
    + `<td class="num">${t.t === undefined || isBad(t.t) ? '-' : t.t.toFixed(3)}</td>`
    + `<td class="num">${t.p_value === undefined || isBad(t.p_value)
        ? '-' : Number(t.p_value).toExponential(2)}</td>`
    + `<td class="num">${t.cohens_d === undefined || isBad(t.cohens_d)
        ? '-' : t.cohens_d.toFixed(3)}</td>`
    + `<td class="num">${t.ci_low === undefined || isBad(t.ci_low) ? '-'
        : '(' + (t.ci_low * 100).toFixed(2) + ', ' + (t.ci_high * 100).toFixed(2) + ')'}</td>`
    + `<td><span class="sig-tag ${sig ? 'yes' : 'no'}">${sig ? 'significant' : 'ns'}</span></td>`
    + '</tr>';
}

/** How a baseline is named on the page. A file named after one of the three
 *  thesis baselines gets the paper's name; any other keeps its own. */
const BASE_NAMES = { ladevic2024: 'Lađević 2024', wolter2022: 'Wolter 2022',
                     mancho2026: 'Man & Cho 2026' };
function baseLabel(name){ return esc(BASE_NAMES[name] || name); }

function renderSop2(r){
  const s = r.sop2 || {};
  if(s.unavailable){
    $('sop2-body').innerHTML = `<div class="sop-warn">${s.unavailable}</div>`;
    return;
  }
  let html = '';
  for(const base in s.comparisons){
    html += `<div class="sop-split">ArtifyAD vs <strong>${baseLabel(base)}</strong></div>`
      + '<table class="sop-table"><thead><tr><th>Metric</th><th>ArtifyAD</th>'
      + `<th>${baseLabel(base)}</th><th>Difference</th><th>t</th><th>p</th>`
      + '<th>Cohen’s d</th><th>95% CI (pp)</th><th></th></tr></thead><tbody>';
    for(const m of ['accuracy', 'precision', 'recall']){
      const t = s.comparisons[base][m];
      if(t) html += testRow(m.charAt(0).toUpperCase() + m.slice(1), t);
    }
    html += '</tbody></table>';
  }
  html += `<p class="sop-legend">Two-sided, so a baseline outperforming `
       + `ArtifyAD is detectable and is reported as found. Bonferroni across `
       + `${Object.keys(s.comparisons).length} baseline comparison(s): `
       + `&alpha; = ${Number(s.alpha_adjusted).toFixed(5)}. Differences are in `
       + `percentage points.</p>`;
  $('sop2-body').innerHTML = html;
}

function renderSop3(r){
  const s = r.sop3 || {};
  if(s.unavailable){
    $('sop3-body').innerHTML = `<div class="sop-warn">${s.unavailable}</div>`;
    return;
  }
  let rows = '';
  CHANNELS.forEach(c => {
    const v = s.channels[c.key];
    if(!v) return;
    rows += '<tr>'
      + `<td>${c.name}<span class="ch-sub">${c.sub}</span></td>`
      + `<td class="num">${f4(v.audc_targeted.mean)}</td>`
      + `<td class="num">${v.audc_targeted.sd === null ? '-' : v.audc_targeted.sd.toFixed(4)}</td>`
      + `<td class="num">${f4(v.audc_random.mean)}</td>`
      + `<td class="num">${v.audc_random.sd === null ? '-' : v.audc_random.sd.toFixed(4)}</td>`
      + `<td class="num">${v.n_images}</td></tr>`;
  });
  $('sop3-body').innerHTML =
      '<table class="sop-table"><thead><tr><th>Evidence channel</th>'
    + '<th>AUDC targeted</th><th>SD</th><th>AUDC random</th><th>SD</th>'
    + '<th>Images</th></tr></thead><tbody>' + rows + '</tbody></table>'
    + '<p class="sop-legend">Reported, not tested. A lower targeted area is '
    + 'the faithful direction; whether the gap is significant is SOP 4.</p>';
}

function renderSop4(r){
  const s = r.sop4 || {};
  if(s.unavailable){
    $('sop4-body').innerHTML = `<div class="sop-warn">${s.unavailable}</div>`;
    return;
  }
  // Two outcomes, faithful or inconclusive. The difference and its 95%
  // interval carry the direction of an inconclusive channel; there is no third
  // verdict. SOP 4 always runs the t-test and reports skewness beside it --
  // the Shapiro-Wilk check and Wilcoxon fallback belong to SOP 2 only.
  let rows = '', nFaithful = 0;
  CHANNELS.forEach(c => {
    const t = s.channels[c.key];
    if(!t) return;
    if(t.outcome === 'faithful') nFaithful++;
    const sgn = t.mean_difference > 0 ? 'pos' : t.mean_difference < 0 ? 'neg' : 'neu';
    const ci = (t.ci_low === undefined || isBad(t.ci_low)) ? '-'
      : '(' + (t.ci_low >= 0 ? '+' : '') + t.ci_low.toFixed(4) + ', '
      + (t.ci_high >= 0 ? '+' : '') + t.ci_high.toFixed(4) + ')';
    rows += '<tr>'
      + `<td>${c.name}<span class="ch-sub">${c.sub}</span></td>`
      + `<td class="num">${f4(t.mean_b)}</td>`
      + `<td class="num">${f4(t.mean_a)}</td>`
      + `<td class="num"><span class="fai ${sgn}">`
      + `${t.mean_difference >= 0 ? '+' : ''}${f4(t.mean_difference)}</span></td>`
      + `<td class="num">${ci}</td>`
      + `<td class="num">${isBad(t.t) ? '-' : t.t.toFixed(3)}</td>`
      + `<td class="num">${isBad(t.p_value) ? '-' : Number(t.p_value).toExponential(2)}</td>`
      + `<td class="num">${isBad(t.cohens_d) ? '-' : t.cohens_d.toFixed(3)}</td>`
      + `<td class="num">${t.skewness === undefined || isBad(t.skewness) ? '-' : t.skewness.toFixed(3)}</td>`
      + `<td><span class="sig-tag ${t.outcome === 'faithful' ? 'yes' : 'no'}">`
      + `${t.outcome}</span>`
      + (t.direction ? `<span class="ch-sub">${t.direction}</span>` : '')
      + `</td></tr>`;
  });
  $('sop4-body').innerHTML =
      '<table class="sop-table"><thead><tr><th>Evidence channel</th>'
    + '<th>Targeted</th><th>Random</th><th>Random &minus; targeted</th>'
    + '<th>95% CI</th><th>t</th><th>p</th><th>Cohen’s d</th><th>Skewness</th>'
    + '<th>Outcome</th></tr></thead><tbody>' + rows + '</tbody></table>'
    + `<p class="sop-legend"><strong>${nFaithful} of `
    + `${Object.keys(s.channels).length} channels faithful.</strong> `
    + `One-sided, Bonferroni across the channels: &alpha; = `
    + `${Number(s.alpha_adjusted).toFixed(5)}. A channel whose difference is `
    + `not significantly positive is inconclusive; the interval shows whether `
    + `it sits near zero or below it.</p>`;
}


function exampleReport(){
  const mk = (mean, sd) => ({ n_blocks: 20, mean, sd,
    ci_low: mean - 2.093 * sd / Math.sqrt(20),
    ci_high: mean + 2.093 * sd / Math.sqrt(20), ci_level: 0.95 });
  const t = (a, b, d, tv, p, dz) => ({
    n_pairs: 20, pairs_dropped: 0, mean_a: a, mean_b: b, mean_difference: d,
    t: tv, df: 19, p_value: p, cohens_d: dz, significant: p < 0.01667,
    ci_low: d - 0.012, ci_high: d + 0.012, test: 'paired-samples t-test' });
  const ch = {};
  const vals = [[0.842, 0.871], [0.851, 0.871], [0.838, 0.871], [0.847, 0.871],
                [0.869, 0.871], [0.844, 0.871], [0.868, 0.871], [0.827, 0.871]];
  CHANNELS.forEach((c, i) => {
    const tt = vals[i][0], rr = vals[i][1], dd = rr - tt;
    ch[c.key] = {
      mean_a: rr, mean_b: tt, mean_difference: dd, t: dd / 0.004,
      df: 19, p_value: Math.max(1e-30, Math.exp(-dd * 900)),
      cohens_d: dd / 0.03, n_pairs: 200,
      significant: dd > 0.004, test: 'paired-samples t-test',
      ci_low: dd - 0.0019, ci_high: dd + 0.0019, skewness: 0.08 - 0.02 * i,
      outcome: dd > 0.004 ? 'faithful' : 'inconclusive',
      direction: dd > 0.004 ? undefined
               : (dd + 0.0019 < 0 ? 'below zero' : 'spans zero') };
  });
  return {
    k: 20, n_items: 200, n_labelled: 200,
    stratified_on: ['cls', 'generator', 'category', 'background'],
    block_sizes: Array(20).fill(10), ai_per_block: Array(20).fill(5),
    per_block: {
      accuracy: Array.from({length: 20}, (_, i) => 0.87 + 0.05 * Math.sin(i)),
      precision: Array.from({length: 20}, (_, i) => i === 7 ? null : 0.89 + 0.05 * Math.cos(i)),
      recall: Array.from({length: 20}, (_, i) => 0.85 + 0.06 * Math.sin(i + 1))
    },
    sop1: { metrics: { accuracy: mk(0.8740, 0.0412),
                       precision: mk(0.8905, 0.0501),
                       recall: mk(0.8520, 0.0587) } },
    sop2: { alpha_adjusted: 0.01667, comparisons: {
      'ladevic2024': { accuracy: t(0.874, 0.712, 0.162, 9.41, 1.2e-8, 2.10),
                       precision: t(0.891, 0.740, 0.151, 7.88, 2.3e-7, 1.76),
                       recall: t(0.852, 0.694, 0.158, 6.02, 8.1e-6, 1.35) },
      'mancho2026': { accuracy: t(0.874, 0.921, -0.047, -3.11, 5.7e-3, -0.70),
                      precision: t(0.891, 0.918, -0.027, -1.84, 8.2e-2, -0.41),
                      recall: t(0.852, 0.925, -0.073, -4.02, 7.4e-4, -0.90) } } },
    sop3: { channels: Object.fromEntries(CHANNELS.map((c, i) => [c.key, {
      audc_targeted: mk(vals[i][0], 0.031), audc_random: mk(vals[i][1], 0.028),
      n_images: 200 }])) },
    sop4: { alpha_adjusted: 0.00625, channels: ch }
  };
}


/* ======================================================================== *
 *  wiring
 * ======================================================================== */

// pictures
wireDropzone($('dz-pics'), async (e) => {
  // The entries must be read before the first await: the browser clears the
  // drag data once the handler yields.
  const items = [...(e.dataTransfer.items || [])];
  const dirs = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry())
                    .filter(en => en && en.isDirectory);
  const files = [...(e.dataTransfer.files || [])];
  try{
    if(dirs.length){
      const collected = [];
      for(const d of dirs) await walkEntry(d, d.name, collected);
      await load(collected, dirs.map(d => d.name).join(', ') + '/');
    } else if(files.length){
      await ingest(files);
    }
  }catch(err){ note(esc(err.message), 'err'); }
}, () => $('f-files').click());

$('btn-demo').addEventListener('click', () => loadDemo());
$('btn-dir').addEventListener('click', () => $('f-dir').click());
$('btn-zip').addEventListener('click', () => $('f-zip').click());
$('btn-files').addEventListener('click', () => $('f-files').click());
$('btn-clear').addEventListener('click', () => clearPictures());

$('f-zip').addEventListener('change', e => {
  const f = e.target.files[0]; e.target.value = '';
  if(f) loadZip(f).catch(err => note(esc(err.message), 'err'));
});
$('f-dir').addEventListener('change', e => {
  const list = [...e.target.files]; e.target.value = '';
  if(!list.length) return;
  const root = (list[0].webkitRelativePath || '').split('/')[0] || 'folder';
  loadFiles(list, root + '/').catch(err => note(esc(err.message), 'err'));
});
$('f-files').addEventListener('change', e => {
  const list = [...e.target.files]; e.target.value = '';
  if(list.length) ingest(list).catch(err => note(esc(err.message), 'err'));
});

// baselines
wireDropzone($('dz-base'), (e) => {
  const files = [...(e.dataTransfer.files || [])].filter(f => /\.csv$/i.test(f.name));
  if(files.length) loadBaselines(files).catch(err => note(esc(err.message), 'err', 'base'));
  else note('Drop <code>predictions_*.csv</code> files here.', 'err', 'base');
}, () => $('f-base').click());
$('btn-base').addEventListener('click', () => $('f-base').click());
$('f-base').addEventListener('change', e => {
  const list = [...e.target.files]; e.target.value = '';
  if(list.length) loadBaselines(list).catch(err => note(esc(err.message), 'err', 'base'));
});
$('btn-base-clear').addEventListener('click', () => { state.baselines = {}; renderBaselines(); });
// Choosing or adding baselines on purpose means the run should compare them.
document.querySelectorAll('[data-sample]').forEach(b =>
  b.addEventListener('click', () => { setAlone(false); loadSample([b.dataset.sample]); }));
$('btn-sample-all').addEventListener('click', () => {
  setAlone(false); loadSample(['ladevic2024', 'wolter2022', 'mancho2026']);
});
$('f-alone').addEventListener('change', () => applyAlone());
$('base-chips').addEventListener('click', e => {
  const b = e.target.closest('button[data-name]');
  if(!b) return;
  delete state.baselines[b.dataset.name];
  renderBaselines();
});

// settings and run
$('f-k').addEventListener('input', () => {
  const v = kSetting();
  $('k-echo').textContent = v === 'auto' ? 'k' : v;
});
$('f-deletion').addEventListener('change', () => updateEstimate());
$('btn-start').addEventListener('click', () => run());
$('btn-stop').addEventListener('click', () => { state.stopped = true; });
$('chip-server').addEventListener('click', () => checkHealth());

// export
$('btn-export').addEventListener('click', () => {
  const mode = state.report && state.report._alone ? 'ArtifyAD alone' : 'compared with baselines';
  download(JSON.stringify({ mode, report: state.report, items: state.items }, null, 2),
           'artifyad-blocks-' + stamp() + '.json', 'application/json');
});
$('btn-export-csv').addEventListener('click', () => {
  if(state.report) download(blocksCsv(state.report),
           'artifyad-blocks-' + stamp() + '.csv', 'text/csv');
});

// tabs and summary tiles
document.querySelectorAll('.tab').forEach(b =>
  b.addEventListener('click', () => selectTab(b.dataset.tab)));
$('card-results').querySelector('.tabs').addEventListener('keydown', e => {
  const cur = TABS.indexOf(document.activeElement && document.activeElement.dataset.tab);
  if(cur < 0) return;
  const to = e.key === 'ArrowRight' ? (cur + 1) % TABS.length
           : e.key === 'ArrowLeft' ? (cur + TABS.length - 1) % TABS.length
           : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
  if(to >= 0){ e.preventDefault(); selectTab(TABS[to], true); }
});
document.querySelectorAll('.sum-tile').forEach(t =>
  t.addEventListener('click', () => {
    selectTab(t.dataset.tab);
    $('card-results').querySelector('.tabs').scrollIntoView({ block: 'nearest' });
  }));

/* -------------------------------------------------------------- first paint */
clearReport(false);
renderBaselines();
refreshAll();
selectTab('sop1');
checkHealth();
// A detector started after the page opened should turn the chip green without
// a reload. Not while a run is going, which proves the detector is up anyway.
setInterval(() => { if(!state.running && !document.hidden) checkHealth(); }, 20000);

$('btn-example').addEventListener('click', () => {
  const box = $('example-body');
  if(!box.hidden){ box.hidden = true; $('btn-example').textContent = 'Show the worked example'; return; }
  const r = exampleReport();
  box.innerHTML =
      '<div class="example-warn">Invented numbers. Nothing below was measured; '
    + 'it shows what each table looks like and how a verdict is '
    + 'reached.</div>'
    + '<div class="ex-block"><h4>SOP 1 (reported)</h4><div id="ex1"></div></div>'
    + '<div class="ex-block"><h4>SOP 2 (Ha1, two-sided)</h4><div id="ex2"></div></div>'
    + '<div class="ex-block"><h4>SOP 3 (reported)</h4><div id="ex3"></div></div>'
    + '<div class="ex-block"><h4>SOP 4 (Ha2, one-sided)</h4><div id="ex4"></div></div>';
  // Rendered through the real renderers, into the example's own containers.
  const swap = (fn, from, to) => {
    const real = document.getElementById(from);
    const tmp = document.getElementById(to);
    const keep = real.innerHTML;
    fn(r);
    tmp.innerHTML = real.innerHTML;
    real.innerHTML = keep;
  };
  swap(renderSop1, 'sop1-body', 'ex1');
  swap(renderSop2, 'sop2-body', 'ex2');
  swap(renderSop3, 'sop3-body', 'ex3');
  swap(renderSop4, 'sop4-body', 'ex4');
  box.hidden = false;
  $('btn-example').textContent = 'Hide the worked example';
});
