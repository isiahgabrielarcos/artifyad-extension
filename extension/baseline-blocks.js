/* BASELINE BLOCKS page (under EXTRA).
 *
 * The Block Evaluation page with a baseline in ArtifyAD's place: the chosen
 * baseline is the system being measured (SOP 1), and it is compared, block by
 * block, with every other loaded system (SOP 2). SOP 3 and SOP 4 are defined
 * on ArtifyAD's evidence channels and do not apply.
 *
 * The baselines cannot run in the browser, so their scores arrive as
 * prediction files (path,label,prob_ai) written by tools/ladevic.py,
 * tools/wolter.py and tools/mancho.py, or the demo set's files. All statistics
 * come from the detector's /blocks service, the same Python the Block
 * Evaluation page and tools/block_report.py use; nothing is computed here
 * except which pictures every chosen file shares.
 */

const BACKEND = ARTIFYAD_SERVER;
const DEMO = 'demo-block/';
const DEMO_FILES = ['baselines/predictions_ladevic2024.csv', 'baselines/predictions_wolter2022.csv',
                    'baselines/predictions_mancho2026.csv', 'baselines/predictions_artifyad.csv',
                    'PROVENANCE.csv'];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const isBad = (v) => v === null || v === undefined || (typeof v === 'number' && isNaN(v));
const pct = (v) => isBad(v) ? '-' : (Number(v) * 100).toFixed(2) + '%';
const METRICS = ['accuracy', 'precision', 'recall'];
const cap = (m) => m.charAt(0).toUpperCase() + m.slice(1);

/* The three thesis baselines, in this order everywhere, and ArtifyAD. */
const KNOWN = {
  ladevic2024: { label: 'Lađević 2024', what: 'CNN on pixels' },
  wolter2022: { label: 'Wolter 2022', what: 'CNN on wavelet packets' },
  mancho2026: { label: 'Man & Cho 2026', what: 'CLIP + DWT + Swin' },
  artifyad: { label: 'ArtifyAD', what: 'the proposed system' },
};
const ORDER = ['ladevic2024', 'wolter2022', 'mancho2026'];

const state = {
  systems: new Map(),       // key -> {key, label, file, rows: Map(base -> {path, label, prob})}
  prov: new Map(),          // lower-cased path and base name -> {cls, generator, category, background}
  subject: null,
  compare: new Set(),
  report: null,             // the run shown in SOP 1 / Blocks / SOP 2
  overview: null,           // {key: report} from "All baselines"
  running: false,
};
let serverUp = null;

/* ======================================================================== *
 *  small helpers
 * ======================================================================== */
function labelOf(key){ return (KNOWN[key] && KNOWN[key].label) || key; }
function isArtify(key){ return key === 'artifyad'; }
function baseName(p){ return String(p).replace(/\\/g, '/').split('/').pop().toLowerCase(); }

function setChip(id, kind, text){
  const el = $(id);
  el.className = 'status-chip' + (kind ? ' ' + kind : '');
  el.querySelector('span').textContent = text;
}
function note(where, html, kind){
  const el = $(where);
  el.hidden = !html;
  el.className = 'notice' + (kind ? ' ' + kind : '');
  el.innerHTML = html || '';
}
function setBar(p){
  $('run-bar').style.width = p.toFixed(1) + '%';
  $('run-track').setAttribute('aria-valuenow', String(Math.round(p)));
  $('run-pct').textContent = Math.round(p) + '%';
}

/** One label as 1 (AI), 0 (human) or null. */
function parseLabel(v){
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if(['1', 'ai', 'fake', 'generated', 'ai-generated'].includes(s)) return 1;
  if(['0', 'human', 'real', 'human-made'].includes(s)) return 0;
  return null;
}

function csvRows(text){
  const lines = text.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
  if(!lines.length) return { head: [], rows: [] };
  const split = (l) => l.split(',').map(c => c.trim().replace(/^"(.*)"$/, '$1'));
  const head = split(lines[0]).map(h => h.toLowerCase());
  return { head, rows: lines.slice(1).map(split) };
}

/** A predictions file: tools/*.py --csv, tools/evaluate.py, or a Batch export. */
function parsePredictions(text){
  const { head, rows } = csvRows(text);
  const col = (...names) => names.map(n => head.indexOf(n)).find(i => i >= 0);
  const iP = col('path', 'file', 'filename'), iV = col('prob_ai', 'p_ai', 'probability_ai');
  const iL = col('label', 'truth', 'cls');
  if(iP === undefined || iV === undefined) return null;
  const out = new Map();
  for(const c of rows){
    const prob = Number(c[iV]);
    if(!c[iP] || !Number.isFinite(prob)) continue;
    out.set(baseName(c[iP]), { path: c[iP], label: iL === undefined ? null : parseLabel(c[iL]), prob });
  }
  return out;
}

function parseProvenance(text){
  const { head, rows } = csvRows(text);
  const ix = (n) => head.indexOf(n);
  const out = new Map();
  if(ix('path') < 0) return out;
  for(const c of rows){
    const rec = { cls: (c[ix('label')] || '').trim(), generator: c[ix('generator')] || '',
                  category: c[ix('category')] || '', background: c[ix('background')] || '' };
    out.set(c[ix('path')].replace(/\\/g, '/').toLowerCase(), rec);
    out.set(baseName(c[ix('path')]), rec);
  }
  return out;
}

/** The system a file belongs to, from its name: predictions_wolter2022.csv -> wolter2022. */
function keyFromFile(name){
  let k = name.replace(/\.csv$/i, '').replace(/^predictions[_-]?/i, '').toLowerCase();
  for(const known of Object.keys(KNOWN)) if(k.startsWith(known)) return known;
  if(k.startsWith('artifyad')) return 'artifyad';
  return k || name;
}

/* ======================================================================== *
 *  loading
 * ======================================================================== */
async function ingest(files){
  const added = [], skipped = [];
  for(const f of files){
    const text = await f.text();
    if(/provenance\.csv$/i.test(f.name)){
      state.prov = parseProvenance(text);
      added.push('PROVENANCE.csv');
      continue;
    }
    const rows = parsePredictions(text);
    if(!rows || !rows.size){ skipped.push(f.name); continue; }
    const key = keyFromFile(f.name);
    state.systems.set(key, { key, label: labelOf(key), file: f.name, rows });
    added.push(labelOf(key));
  }
  if(skipped.length){
    note('pred-note', 'Not a predictions file (needs a <code>path</code> and a <code>prob_ai</code> column): '
         + skipped.map(esc).join(', '), 'err');
  } else note('pred-note', '');
  defaultChoice();
  refresh();
  return added;
}

async function loadDemo(){
  const btn = $('btn-demo'), capEl = btn.querySelector('strong');
  btn.disabled = true; capEl.textContent = 'Loading the demo predictions';
  try{
    const files = [];
    for(const rel of DEMO_FILES){
      const r = await fetch(DEMO + rel);
      if(!r.ok) throw new Error(rel + ': HTTP ' + r.status);
      files.push(new File([await r.text()], rel.split('/').pop(), { type: 'text/csv' }));
    }
    state.systems.clear();
    await ingest(files);
    note('pred-note', 'The demo predictions: the 200 demo pictures, scored by the D3-trained models '
       + '(see <code>demo-block/baselines/README.md</code>).', 'ok');
  }catch(e){
    note('pred-note', 'Could not load the demo files: ' + esc(e.message), 'err');
  }finally{
    btn.disabled = false; capEl.textContent = 'Load the demo predictions';
  }
}

/** Measure the first baseline loaded; compare with every other system. */
function defaultChoice(){
  const keys = [...state.systems.keys()];
  const baselines = keys.filter(k => !isArtify(k));
  if(!state.subject || !state.systems.has(state.subject)){
    state.subject = ORDER.find(k => state.systems.has(k)) || baselines[0] || null;
  }
  state.compare = new Set(keys.filter(k => k !== state.subject));
}

/* ======================================================================== *
 *  the controls
 * ======================================================================== */
function sortedKeys(){
  const keys = [...state.systems.keys()];
  const rank = (k) => ORDER.includes(k) ? ORDER.indexOf(k) : isArtify(k) ? 99 : 50;
  return keys.sort((a, b) => rank(a) - rank(b));
}

function renderSystems(){
  const keys = sortedKeys();
  $('sys-list').innerHTML = keys.map(k => {
    const s = state.systems.get(k);
    return `<span class="base-chip${isArtify(k) ? ' art' : ''}">${esc(s.label)} <small>${s.rows.size} rows</small>`
      + `<button type="button" data-remove="${esc(k)}" aria-label="Remove ${esc(s.label)}">✕</button></span>`;
  }).join('');

  const subjects = keys.filter(k => !isArtify(k));
  $('subject-list').innerHTML = subjects.length ? subjects.map(k => {
    const s = state.systems.get(k);
    const on = k === state.subject;
    return `<label class="sys-opt${on ? ' on' : ''}"><input type="radio" name="subject" value="${esc(k)}"${on ? ' checked' : ''} />`
      + `<span class="sys-name">${esc(s.label)}</span>`
      + `<span class="sys-what">${esc((KNOWN[k] || {}).what || s.file)}</span></label>`;
  }).join('') : '<div class="empty-mini">Load a baseline\'s predictions first.</div>';

  const others = keys.filter(k => k !== state.subject);
  $('compare-list').innerHTML = others.length && state.subject ? others.map(k => {
    const s = state.systems.get(k);
    const on = state.compare.has(k);
    return `<label class="sys-check${isArtify(k) ? ' art' : ''}"><input type="checkbox" value="${esc(k)}"${on ? ' checked' : ''} />`
      + `<span>${esc(s.label)}</span></label>`;
  }).join('') : '<div class="empty-mini">The other loaded systems appear here.</div>';
}

function refresh(){
  renderSystems();
  const n = state.systems.size;
  const nb = [...state.systems.keys()].filter(k => !isArtify(k)).length;
  setChip('chip-sys', n ? 'ok' : '', n ? `${n} system${n === 1 ? '' : 's'} loaded` : 'No systems');
  setChip('chip-prov', state.prov.size ? 'ok' : '', state.prov.size ? 'Full strata (provenance)' : 'Class-only strata');
  $('step-pred').classList.toggle('is-done', n > 0);
  $('step-pick').classList.toggle('is-done', !!state.subject);
  $('btn-clear').disabled = state.running || (!n && !state.prov.size);

  let why = '';
  if(state.running) why = 'Running.';
  else if(!nb) why = 'Load at least one baseline\'s predictions.';
  else if(serverUp === false) why = 'The detector looks offline. Wait a minute, then press the Detector chip.';
  $('btn-start').disabled = state.running || !nb || !state.subject;
  $('btn-all').disabled = state.running || !nb;
  $('start-why').textContent = why;
}

async function checkHealth(){
  setChip('chip-server', 'busy', 'Detector: checking');
  try{
    const r = await fetch(BACKEND + '/health', { signal: AbortSignal.timeout(90000) });
    if(!r.ok) throw new Error('HTTP ' + r.status);
    serverUp = true;
    setChip('chip-server', 'ok', 'Detector online (statistics)');
  }catch(e){
    serverUp = false;
    setChip('chip-server', 'bad', 'Detector offline');
  }
  refresh();
  return serverUp;
}

/* ======================================================================== *
 *  building a run
 * ======================================================================== */

/** The pictures every listed system scored, with one agreed class. A picture
 *  missing from any file, or stated as a different class by two files, is left
 *  out of all of them, so every comparison is over the same pictures. */
function sharedPictures(keys){
  const sys = keys.map(k => state.systems.get(k));
  const out = [];
  let missing = 0, clash = 0, unlabelled = 0;
  for(const [base, r0] of sys[0].rows){
    const hits = sys.map(s => s.rows.get(base));
    if(hits.some(h => !h)){ missing++; continue; }
    const labs = new Set(hits.map(h => h.label).filter(l => l === 0 || l === 1));
    if(labs.size > 1){ clash++; continue; }
    if(!labs.size){ unlabelled++; continue; }
    out.push({ base, path: r0.path, label: [...labs][0] });
  }
  // pictures only some files have
  const extra = new Set();
  sys.slice(1).forEach(s => s.rows.forEach((_, b) => { if(!sys[0].rows.has(b)) extra.add(b); }));
  return { pics: out, dropped: missing + extra.size, clash, unlabelled };
}

function itemsFor(key, pics){
  const rows = state.systems.get(key).rows;
  return pics.map(p => {
    const pv = state.prov.get(p.path.replace(/\\/g, '/').toLowerCase()) || state.prov.get(p.base) || {};
    return { path: p.path, label: p.label, prob_ai: rows.get(p.base).prob,
             cls: pv.cls || (p.label === 1 ? 'ai' : 'human'),
             generator: pv.generator || '', category: pv.category || '', background: pv.background || '' };
  });
}

function kSetting(){
  const raw = ($('f-k').value || '').trim().toLowerCase();
  if(!raw || raw === 'auto') return 'auto';
  const n = Number(raw);
  return Number.isFinite(n) && n >= 2 ? n : 'auto';
}

async function blocksFor(subject, others, pics){
  const baselines = {};
  for(const o of others){
    const rows = state.systems.get(o).rows;
    const m = {};
    pics.forEach(p => { m[p.path] = rows.get(p.base).prob; });
    baselines[o] = m;
  }
  const resp = await fetch(BACKEND + '/blocks', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: itemsFor(subject, pics), k: kSetting(),
                           seed: Number($('f-seed').value) || 4000, baselines })
  });
  if(!resp.ok) throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
  const r = await resp.json();
  if(r.error) throw new Error(r.error);
  return r;
}

function setRunning(on){
  state.running = on;
  $('run-track').classList.toggle('live', on);
  ['btn-pick', 'btn-demo', 'f-k', 'f-seed'].forEach(id => { $(id).disabled = on; });
  refresh();
}

function sharedNote(info, keys){
  const bits = [];
  if(info.dropped) bits.push(`${info.dropped} picture(s) are not in every chosen file`);
  if(info.clash) bits.push(`${info.clash} carry different classes in different files`);
  if(info.unlabelled) bits.push(`${info.unlabelled} state no class`);
  return bits.length ? `Left out of every system: ${bits.join(', ')}. ${info.pics.length} pictures remain, `
    + `shared by ${keys.map(labelOf).map(esc).join(', ')}.` : '';
}

async function runOne(){
  if(state.running || !state.subject) return;
  if(!(await checkHealth())){
    note('run-error', 'The detector is not reachable at <code>' + BACKEND + '</code>. It computes the statistics. '
       + 'Wait a minute, then press Start again.', 'err');
    return;
  }
  note('run-error', '');
  const others = [...state.compare].filter(k => state.systems.has(k));
  const keys = [state.subject, ...others];
  const info = sharedPictures(keys);
  if(info.pics.length < 4){
    note('run-error', 'Too few pictures are shared by the chosen files to form blocks.', 'err');
    return;
  }
  setRunning(true); setBar(10);
  $('progress').textContent = `Partitioning ${info.pics.length} pictures`;
  try{
    const r = await blocksFor(state.subject, others, info.pics);
    r._subject = state.subject; r._others = others; r._shared = info;
    state.report = r;
    setBar(100);
    renderReport(r);
    $('progress').textContent = `Done. ${labelOf(state.subject)}: ${info.pics.length} pictures in ${r.k} blocks`
      + (others.length ? `, compared with ${others.length} system(s).` : ', measured alone.');
    note('k-note', sharedNote(info, keys), 'info');
    selectTab('sop1');
    scrollToResults();
  }catch(e){
    note('run-error', 'Could not compute the blocks: ' + esc(e.message), 'err');
    $('progress').textContent = 'The blocks could not be computed.';
  }finally{
    setRunning(false);
  }
}

/** Every baseline in turn as the measured system, against every other loaded
 *  system, all on the pictures every file shares (so on identical blocks). */
async function runAll(){
  if(state.running) return;
  if(!(await checkHealth())){
    note('run-error', 'The detector is not reachable at <code>' + BACKEND + '</code>. Wait a minute, '
       + 'then try again.', 'err');
    return;
  }
  note('run-error', '');
  const keys = sortedKeys();
  const subjects = keys.filter(k => !isArtify(k));
  const measured = keys.includes('artifyad') ? [...subjects, 'artifyad'] : subjects;
  const info = sharedPictures(keys);
  if(info.pics.length < 4){
    note('run-error', 'Too few pictures are shared by every loaded file to form blocks.', 'err');
    return;
  }
  setRunning(true); setBar(0);
  const out = {};
  try{
    for(let i = 0; i < measured.length; i++){
      const s = measured[i];
      $('progress').textContent = `Measuring ${labelOf(s)} (${i + 1} of ${measured.length})`;
      // ArtifyAD is measured for the SOP 1 row only; its SOP 2 lives on the Block Evaluation page.
      const others = isArtify(s) ? [] : keys.filter(k => k !== s);
      out[s] = await blocksFor(s, others, info.pics);
      out[s]._subject = s; out[s]._others = others; out[s]._shared = info;
      setBar((i + 1) / measured.length * 100);
    }
    state.overview = { reports: out, keys, shared: info };
    renderOverview();
    const pick = out[state.subject] ? state.subject : subjects[0];
    state.subject = pick; state.compare = new Set(keys.filter(k => k !== pick));
    state.report = out[pick];
    renderReport(state.report);
    renderSystems();
    $('progress').textContent = `Done. ${measured.length} systems on the same ${info.pics.length} pictures, `
      + `${out[pick].k} blocks.`;
    note('k-note', sharedNote(info, keys), 'info');
    selectTab('overview');
    scrollToResults();
  }catch(e){
    note('run-error', 'Could not compute the blocks: ' + esc(e.message), 'err');
    $('progress').textContent = 'The blocks could not be computed.';
  }finally{
    setRunning(false);
  }
}

function scrollToResults(){
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('card-results').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

/* ======================================================================== *
 *  rendering
 * ======================================================================== */
const TABS = ['overview', 'sop1', 'blocks', 'sop2', 'sop34', 'method'];
function selectTab(id, focus){
  TABS.forEach(t => {
    const on = t === id;
    $('tab-' + t).setAttribute('aria-selected', on ? 'true' : 'false');
    $('tab-' + t).tabIndex = on ? 0 : -1;
    $('panel-' + t).hidden = !on;
  });
  if(focus) $('tab-' + id).focus();
}
function setDot(id, kind){ const d = $('dot-' + id); if(d) d.className = 'tab-dot' + (kind ? ' ' + kind : ''); }

function statRow(label, d){
  if(!d || isBad(d.mean)) return `<tr><td>${label}</td><td colspan="4" class="muted">not available</td></tr>`;
  return `<tr><td>${label}</td><td class="num">${pct(d.mean)}</td>`
    + `<td class="num">${isBad(d.sd) ? '-' : d.sd.toFixed(4)}</td>`
    + `<td class="num">${isBad(d.ci_low) ? '-' : '(' + pct(d.ci_low) + ', ' + pct(d.ci_high) + ')'}</td>`
    + `<td class="num">${d.n_blocks}</td></tr>`;
}

function mcell(v, why){
  if(isBad(v)) return `<td class="num"><span class="undef"${why ? ` title="${why}"` : ''}>undefined</span></td>`;
  const w = Math.max(0, Math.min(1, v)) * 100;
  return `<td class="num"><span class="mv">${pct(v)}</span><span class="mbar"><i style="width:${w.toFixed(1)}%"></i></span></td>`;
}

function testRow(label, t){
  const sig = t.significant;
  const fell = t.test && t.test.indexOf('Wilcoxon') >= 0;
  return '<tr>'
    + `<td>${label}${fell ? '<span class="fallback-tag">Wilcoxon fallback' + (isBad(t.p_value) ? ', not computable' : '') + '</span>' : ''}</td>`
    + `<td class="num">${pct(t.mean_a)}</td><td class="num">${pct(t.mean_b)}</td>`
    + `<td class="num">${isBad(t.mean_difference) ? '-' : (t.mean_difference >= 0 ? '+' : '') + (t.mean_difference * 100).toFixed(2) + 'pp'}</td>`
    + `<td class="num">${isBad(t.t) ? '-' : t.t.toFixed(3)}</td>`
    + `<td class="num">${isBad(t.p_value) ? '-' : Number(t.p_value).toExponential(2)}</td>`
    + `<td class="num">${isBad(t.cohens_d) ? '-' : t.cohens_d.toFixed(3)}</td>`
    + `<td class="num">${isBad(t.ci_low) ? '-' : '(' + (t.ci_low * 100).toFixed(2) + ', ' + (t.ci_high * 100).toFixed(2) + ')'}</td>`
    + `<td><span class="sig-tag ${sig ? 'yes' : 'no'}">${sig ? 'significant' : 'ns'}</span></td></tr>`;
}

function tile(id, value, sub, cls){
  $(id).textContent = value;
  const s = $(id + '-s'); if(s && sub !== undefined) s.textContent = sub;
  const t = $(id).closest('.sum-tile');
  t.classList.toggle('good', cls === 'good');
  t.classList.toggle('dim', cls === 'dim');
}

function renderReport(r){
  const who = labelOf(r._subject);
  $('subject-tag').textContent = who;
  const m = (r.sop1 || {}).metrics || {};
  // SOP 1
  $('sop1-body').innerHTML = `<div class="sop-split">${esc(who)}</div>`
    + '<table class="sop-table"><thead><tr><th>Metric</th><th>Block mean</th><th>SD</th><th>95% CI</th><th>Blocks</th></tr></thead><tbody>'
    + statRow('Accuracy', m.accuracy) + statRow('Precision', m.precision) + statRow('Recall', m.recall)
    + '</tbody></table>'
    + `<p class="sop-legend">Stratified on <strong>${esc((r.stratified_on || []).join(', '))}</strong>. `
    + `${r.n_labelled} pictures entered the metrics. The interval describes how precisely the mean is pinned down; `
    + 'it is not a test against any reference value.</p>';
  // Blocks
  const pb = r.per_block || {};
  const rows = [];
  for(let b = 0; b < r.k; b++){
    const n = r.block_sizes[b], ai = r.ai_per_block[b];
    rows.push(`<tr><td class="num">${b + 1}</td><td class="num">${n}</td><td class="num">${ai}</td><td class="num">${n - ai}</td>`
      + mcell(pb.accuracy && pb.accuracy[b])
      + mcell(pb.precision && pb.precision[b], 'no image in this block was predicted AI-generated, so Precision has no denominator')
      + mcell(pb.recall && pb.recall[b]) + '</tr>');
  }
  $('blocks-body').innerHTML = rows.join('');
  $('blocks-title').textContent = `${who} in the ${r.k} blocks`;
  // SOP 2
  const s2 = r.sop2 || {};
  if(s2.comparisons && Object.keys(s2.comparisons).length){
    let html = '';
    for(const o in s2.comparisons){
      html += `<div class="sop-split">${esc(who)} vs <strong>${esc(labelOf(o))}</strong></div>`
        + `<table class="sop-table"><thead><tr><th>Metric</th><th>${esc(who)}</th><th>${esc(labelOf(o))}</th>`
        + '<th>Difference</th><th>t</th><th>p</th><th>Cohen’s d</th><th>95% CI (pp)</th><th></th></tr></thead><tbody>';
      METRICS.forEach(mm => { const t = s2.comparisons[o][mm]; if(t) html += testRow(cap(mm), t); });
      html += '</tbody></table>';
    }
    html += `<p class="sop-legend">Two-sided. Bonferroni within this baseline's family: &alpha; = `
      + `${Number(s2.alpha_adjusted).toFixed(5)}. Differences are ${esc(who)} minus the other system, in percentage points.</p>`;
    $('sop2-body').innerHTML = html;
  } else {
    $('sop2-body').innerHTML = '<div class="empty-state"><b>Measured alone.</b> Tick at least one system under '
      + '"Compared with" in step 2 to test SOP 2.</div>';
  }
  // summary strip
  const c = r.k_choice || {};
  tile('sum-n', r.n_labelled, `shared by ${1 + (r._others || []).length} system(s)`);
  tile('sum-k', r.k, c.reduced ? `about ${c.block_size} each, reduced from ${c.specified_k}` : `about ${c.block_size} each`);
  tile('sum-acc', m.accuracy && !isBad(m.accuracy.mean) ? pct(m.accuracy.mean) : '—');
  tile('sum-prec', m.precision && !isBad(m.precision.mean) ? pct(m.precision.mean) : '—');
  tile('sum-rec', m.recall && !isBad(m.recall.mean) ? pct(m.recall.mean) : '—');
  if(s2.comparisons && Object.keys(s2.comparisons).length){
    let sig = 0, tot = 0;
    for(const o in s2.comparisons) for(const mm in s2.comparisons[o]){ tot++; if(s2.comparisons[o][mm].significant) sig++; }
    tile('sum-s2', `${sig}/${tot}`, 'tests significant');
  } else tile('sum-s2', 'alone', 'nothing compared', 'dim');
  setDot('sop1', 'ok'); setDot('blocks', 'ok');
  setDot('sop2', s2.comparisons && Object.keys(s2.comparisons).length ? 'ok' : '');
  $('btn-export').disabled = false; $('btn-export-csv').disabled = false;
}

let ovMetric = 'accuracy';
function renderOverview(){
  const ov = state.overview;
  if(!ov) return;
  const reps = ov.reports;
  const measured = Object.keys(reps);
  const any = reps[measured[0]];
  // SOP 1, every system
  let html = '<div class="sop-split">SOP 1, every system on the same blocks</div>'
    + '<table class="sop-table ov-table"><thead><tr><th>System</th><th>Accuracy</th><th>Precision</th><th>Recall</th>'
    + '<th>Accuracy 95% CI</th></tr></thead><tbody>';
  const best = {};
  METRICS.forEach(mm => {
    best[mm] = Math.max(...measured.map(s => ((reps[s].sop1 || {}).metrics || {})[mm]).filter(d => d && !isBad(d.mean)).map(d => d.mean));
  });
  measured.forEach(s => {
    const m = (reps[s].sop1 || {}).metrics || {};
    const cell = (mm) => {
      const d = m[mm];
      if(!d || isBad(d.mean)) return '<td class="num">-</td>';
      const top = Math.abs(d.mean - best[mm]) < 1e-12;
      return `<td class="num${top ? ' top' : ''}">${pct(d.mean)}</td>`;
    };
    html += `<tr class="${isArtify(s) ? 'art-row' : ''}"><td>${esc(labelOf(s))}${isArtify(s) ? ' <span class="ref-tag">reference</span>' : ''}</td>`
      + cell('accuracy') + cell('precision') + cell('recall')
      + `<td class="num">${m.accuracy && !isBad(m.accuracy.ci_low) ? '(' + pct(m.accuracy.ci_low) + ', ' + pct(m.accuracy.ci_high) + ')' : '-'}</td></tr>`;
  });
  html += '</tbody></table>'
    + `<p class="sop-legend">Block means over ${any.k} blocks of the same ${any.n_labelled} pictures (seed ${any.seed}). `
    + 'The highest value in each column is marked.</p>';

  // SOP 2 matrix
  const cols = ov.keys;
  html += '<div class="ov-head"><div class="sop-split">SOP 2, row against column</div><div class="ov-metric" role="group" aria-label="Metric">'
    + METRICS.map(mm => `<button type="button" class="chip${mm === ovMetric ? ' primary' : ''}" data-ovm="${mm}">${cap(mm)}</button>`).join('')
    + '</div></div>'
    + `<div class="table-scroll"><table class="sop-table ov-matrix"><thead><tr><th>Measured ↓ / against →</th>`
    + cols.map(c => `<th>${esc(labelOf(c))}</th>`).join('') + '</tr></thead><tbody>';
  measured.filter(s => !isArtify(s)).forEach(s => {
    const comp = ((reps[s].sop2 || {}).comparisons) || {};
    html += `<tr><td>${esc(labelOf(s))}</td>` + cols.map(c => {
      if(c === s) return '<td class="num self">&mdash;</td>';
      const t = comp[c] && comp[c][ovMetric];
      if(!t || isBad(t.mean_difference)) return '<td class="num">-</td>';
      const d = t.mean_difference * 100;
      const tone = !t.significant ? 'ns' : d > 0 ? 'up' : 'down';
      return `<td class="num cell-${tone}" title="p = ${isBad(t.p_value) ? 'not computable' : Number(t.p_value).toExponential(2)}">`
        + `${d >= 0 ? '+' : ''}${d.toFixed(2)}pp<small>${t.significant ? 'significant' : 'ns'}</small></td>`;
    }).join('') + '</tr>';
  });
  html += '</tbody></table></div>'
    + '<p class="sop-legend">Each cell is the row baseline minus the column system, in percentage points, averaged over '
    + 'the blocks. Green: the row baseline is significantly higher; red: significantly lower; grey: no difference detected. '
    + 'Two-sided paired t-test, Bonferroni within each row (&alpha; = 0.01667). ArtifyAD\'s own SOP 2 is on the Block '
    + 'Evaluation page.</p>';
  $('overview-body').innerHTML = html;
  setDot('overview', 'ok');
}

/* ======================================================================== *
 *  export
 * ======================================================================== */
function download(text, name, type){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/* ======================================================================== *
 *  wiring
 * ======================================================================== */
const dz = $('dz-pred');
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); if(!state.running) dz.classList.add('hot'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, () => dz.classList.remove('hot')));
dz.addEventListener('drop', e => {
  e.preventDefault();
  if(state.running) return;
  const files = [...(e.dataTransfer.files || [])].filter(f => /\.csv$/i.test(f.name));
  if(files.length) ingest(files); else note('pred-note', 'Drop <code>.csv</code> files.', 'err');
});
dz.addEventListener('click', e => { if(!e.target.closest('button')) $('f-pred').click(); });
dz.addEventListener('keydown', e => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); $('f-pred').click(); } });
$('btn-pick').addEventListener('click', () => $('f-pred').click());
$('f-pred').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if(f.length) ingest(f); });
$('btn-clear').addEventListener('click', () => {
  state.systems.clear(); state.prov = new Map(); state.subject = null; state.compare.clear();
  note('pred-note', ''); refresh();
});
$('btn-demo').addEventListener('click', () => loadDemo());
$('sys-list').addEventListener('click', e => {
  const b = e.target.closest('[data-remove]'); if(!b || state.running) return;
  state.systems.delete(b.dataset.remove);
  if(state.subject === b.dataset.remove) state.subject = null;
  defaultChoice(); refresh();
});
$('subject-list').addEventListener('change', e => {
  if(e.target.name !== 'subject') return;
  state.subject = e.target.value;
  state.compare = new Set([...state.systems.keys()].filter(k => k !== state.subject));
  // show the overview's run for this baseline straight away, when there is one
  if(state.overview && state.overview.reports[state.subject]){
    state.report = state.overview.reports[state.subject]; renderReport(state.report);
  }
  refresh();
});
$('compare-list').addEventListener('change', e => {
  if(e.target.type !== 'checkbox') return;
  if(e.target.checked) state.compare.add(e.target.value); else state.compare.delete(e.target.value);
});
$('btn-start').addEventListener('click', () => runOne());
$('btn-all').addEventListener('click', () => runAll());
$('chip-server').addEventListener('click', () => checkHealth());
$('overview-body').addEventListener('click', e => {
  const b = e.target.closest('[data-ovm]'); if(!b) return;
  ovMetric = b.dataset.ovm; renderOverview();
});
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => selectTab(b.dataset.tab)));
document.querySelectorAll('.sum-tile[data-tab]').forEach(b => b.addEventListener('click', () => selectTab(b.dataset.tab)));
$('btn-export').addEventListener('click', () => {
  if(!state.report) return;
  download(JSON.stringify({ page: 'baseline-blocks', measured: state.report._subject,
    compared_with: state.report._others, report: state.report,
    overview: state.overview ? state.overview.reports : null }, null, 2),
    `baseline-blocks-${state.report._subject}-${stamp()}.json`, 'application/json');
});
$('btn-export-csv').addEventListener('click', () => {
  const r = state.report; if(!r) return;
  const pb = r.per_block || {};
  const v = (x) => isBad(x) ? '' : Number(x).toFixed(6);
  const lines = ['system,block,images,ai,human,accuracy,precision,recall'];
  for(let b = 0; b < r.k; b++){
    const n = r.block_sizes[b], ai = r.ai_per_block[b];
    lines.push([r._subject, b + 1, n, ai, n - ai, v(pb.accuracy[b]), v(pb.precision[b]), v(pb.recall[b])].join(','));
  }
  download(lines.join('\n') + '\n', `baseline-blocks-${r._subject}-${stamp()}.csv`, 'text/csv');
});

refresh();
checkHealth();
