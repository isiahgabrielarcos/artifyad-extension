/* BLOCK page: block processing, ArtifyAD only.
 *
 * The lean version of the block evaluation that lives under EXTRA. It scores a
 * labelled set with ArtifyAD, partitions it into disjoint stratified blocks on
 * the detection service (POST /blocks, `common/block_tests.py`), and shows two
 * things: SOP 1 (accuracy, precision and recall as block mean, SD and 95% CI)
 * and the blocks themselves.
 *
 * Deliberately absent: baselines and SOP 2, the deletion test and SOP 3 and
 * SOP 4. They are on the full page. Nothing is sent to /blocks that would make
 * the service attempt them.
 *
 * "Load the demo set" reads `demo-block/` from inside the extension package.
 */

const BACKEND = ARTIFYAD_SERVER;
const DEMO = 'demo-block/';
const $ = (id) => document.getElementById(id);

const state = {
  queue: [], prov: new Map(),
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
function note(html, kind, where){
  const el = $(where === 'run' ? 'run-error' : 'pics-note');
  el.hidden = false;
  el.className = 'notice ' + (kind === 'err' ? 'err' : kind === 'ok' ? 'ok'
                            : kind === 'warn' ? 'warn' : 'info');
  el.innerHTML = html;
}
function hideNote(where){ $(where === 'run' ? 'run-error' : 'pics-note').hidden = true; }

const TABS = ['sop1', 'blocks'];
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
  ['btn-demo', 'btn-dir', 'btn-zip', 'btn-files', 'btn-clear'].forEach(id => {
    $(id).disabled = on || $(id).dataset.off === '1';
  });
  $('f-k').disabled = on; $('f-seed').disabled = on;
  $('dz-pics').style.pointerEvents = on ? 'none' : '';
}

function refreshAll(){
  const n = state.queue.length;
  const lab = state.queue.filter(i => i.label === 0 || i.label === 1).length;
  setChip('chip-pics', n ? 'ok' : '', n ? n + ' pictures' : 'No pictures');
  $('step-pics').classList.toggle('is-done', n > 0);
  $('btn-clear').dataset.off = n ? '0' : '1';
  if(!state.running) $('btn-clear').disabled = !n;

  let why = '';
  if(state.running) why = 'Running.';
  else if(!n) why = 'Load pictures first.';
  else if(!lab) why = 'None of the pictures has a stated class.';
  else if(serverUp === false) why = 'The detector looks offline. Wait a minute, then press the Detector chip.';
  $('btn-start').disabled = state.running || !lab;
  $('start-why').textContent = why;
  const est = $('run-est');
  est.textContent = n ? 'About ' + fmtDur(n * 120) + ' for ' + n + ' pictures at roughly 0.1 s each.' : '';
}

function setBar(p){
  $('run-bar').style.width = p.toFixed(1) + '%';
  $('run-track').setAttribute('aria-valuenow', String(Math.round(p)));
}

const EMPTY = '<b>No results yet.</b> Load pictures in step 1, then press Start.';

function clearReport(keepRun){
  state.items = []; state.report = null;
  $('sop1-body').innerHTML = '<div class="empty-state">' + EMPTY + '</div>';
  setDot('sop1', '');
  $('blocks-body').innerHTML = '<tr class="empty-row"><td colspan="7">No run yet.</td></tr>';
  $('blocks-title').textContent = 'The blocks';
  setDot('blocks', '');
  $('k-note').hidden = true;
  ['sum-n', 'sum-k', 'sum-acc', 'sum-prec', 'sum-rec'].forEach(id => {
    $(id).textContent = '\u2014';
    const s = $(id + '-s'); if(s) s.innerHTML = '&nbsp;';
  });
  $('btn-export').disabled = true; $('btn-export-csv').disabled = true;
  if(!keepRun){
    $('progress').textContent = 'No run yet.';
    setBar(0);
    hideNote('run');
  }
}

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
    refreshAll();
    return;
  }
  const labelled = state.queue.filter(i => i.label === 0 || i.label === 1).length;
  if(labelled < state.queue.length){
    note(`<strong>${state.queue.length - labelled}</strong> pictures carry no stated class `
       + 'and will be left out of every metric.', labelled ? 'warn' : 'err');
  } else hideNote();
  renderPicsSummary(source);
  refreshAll();
}

async function loadZip(file){
  // readZip hands back {name, bytes}; load() takes {path, blob}.
  const entries = await readZip(file);
  await load(entries.map(e => ({
    path: e.name, blob: new Blob([e.bytes], { type: mimeFor(e.name) }) })), file.name);
}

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
  btn.textContent = 'Loading';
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
  }catch(e){
    note('Could not load the demo set: ' + esc(e.message) + '. It lives in '
       + '<code>demo-block/</code> inside the extension folder.', 'err');
  }finally{
    btn.textContent = 'Load the demo set';
    setBusy(false);
    refreshAll();
  }
}

function clearPictures(){
  state.queue = []; state.prov = new Map(); state.source = '';
  $('pics-summary').hidden = true; hideNote();
  clearReport(false); refreshAll();
}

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
  el.addEventListener('click', onActivate);
  el.addEventListener('keydown', e => {
    if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); onActivate(); }
  });
}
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



/* ======================================================================== *
 *  the run
 * ======================================================================== */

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
      const r = await analyseOne(it, 'off');
      const pv = state.prov.get(it.path.toLowerCase())
              || state.prov.get(baseName(it.path).toLowerCase()) || {};
      state.items.push({
        path: it.path,
        label: it.label,
        prob_ai: Number(r.probability_ai),
        cls: pv.cls || (it.label === 1 ? 'ai' : it.label === 0 ? 'human' : ''),
        generator: pv.generator || '', category: pv.category || '',
        background: pv.background || ''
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
  $('progress').textContent = 'Partitioning';
  try{
    const resp = await fetch(BACKEND + '/blocks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // No baselines and no deletion values: this page asks for SOP 1 and the
      // partition only. "auto" lets the service pick k from the set size.
      body: JSON.stringify({ items: state.items, k: kSetting(),
                             seed: Number($('f-seed').value) || 4000, baselines: {} })
    });
    if(!resp.ok) throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
    state.report = await resp.json();
    if(state.report.error) throw new Error(state.report.error);
    render(state.report);
    $('btn-export').disabled = false; $('btn-export-csv').disabled = false;
    $('progress').textContent = (finished ? 'Done. ' : 'Stopped early. ')
      + `${state.items.length} pictures in ${state.report.k} blocks.`;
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


function tile(id, value, sub){
  $(id).textContent = value;
  const s = $(id + '-s'); if(s && sub !== undefined) s.textContent = sub;
}

function renderSummary(r){
  const c = r.k_choice || {};
  tile('sum-n', r.n_labelled, `of ${r.n_items} loaded`);
  tile('sum-k', r.k, c.reduced ? `of about ${c.block_size} each, reduced from ${c.specified_k}`
                               : `of about ${c.block_size} each`);
  const m = (r.sop1 || {}).metrics || {};
  tile('sum-acc', m.accuracy && m.accuracy.mean !== null ? pct(m.accuracy.mean) : '\u2014');
  tile('sum-prec', m.precision && m.precision.mean !== null ? pct(m.precision.mean) : '\u2014');
  tile('sum-rec', m.recall && m.recall.mean !== null ? pct(m.recall.mean) : '\u2014');
}

function render(r){
  renderKChoice(r);
  renderSop1(r); renderBlocks(r);
  renderSummary(r);
  setDot('sop1', r.sop1 ? 'ok' : 'warn');
  setDot('blocks', 'ok');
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

/* ======================================================================== *
 *  wiring
 * ======================================================================== */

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

$('btn-start').addEventListener('click', () => run());
$('btn-stop').addEventListener('click', () => { state.stopped = true; });
$('chip-server').addEventListener('click', () => checkHealth());

$('btn-export').addEventListener('click', () => {
  download(JSON.stringify({ report: state.report, items: state.items }, null, 2),
           'artifyad-block-processing-' + stamp() + '.json', 'application/json');
});
$('btn-export-csv').addEventListener('click', () => {
  if(state.report) download(blocksCsv(state.report),
           'artifyad-blocks-' + stamp() + '.csv', 'text/csv');
});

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
  t.addEventListener('click', () => selectTab(t.dataset.tab)));

/* -------------------------------------------------------------- first paint */
clearReport(false);
refreshAll();
selectTab('sop1');
checkHealth();
setInterval(() => { if(!state.running && !document.hidden) checkHealth(); }, 20000);
