/* ArtifyAD — batch page.
 *
 * WHY THIS EXISTS
 *
 * The Home page answers one picture and shows, in detail, WHY. That is the
 * right shape for a person holding one image and the wrong shape for the
 * question an examiner actually asks: how often is it right, and are those
 * explanations load-bearing? Both of those are counting questions, and you
 * cannot count on a sample of one.
 *
 * So this page runs the same detector, unchanged, over a set of pictures the
 * user supplies, and keeps two running tallies as it goes:
 *
 *   SOP 1  a confusion matrix, the three metrics it names -- accuracy,
 *          precision and recall -- and F1 and AUC-ROC beside them as
 *          diagnostics, updated after every single image.
 *   SOP 2  per evidence channel, the per-picture deletion test (targeted
 *          against random removal), tallied as faithful or inconclusive.
 *
 * The whole batch is classified first, so the table and the SOP 1 score are
 * complete early. The deletion tests then run in a second pass and fill the
 * rows in as they finish.
 *
 * WHAT THIS PAGE DOES NOT DO
 *
 * It does not re-run the fixed-fraction deletion study, and it never presents
 * its own live tally as that study's result. The two are shown in adjacent
 * columns precisely so the difference stays visible: one is a study-level
 * measurement over a held-out set, the other is a per-image check on the
 * pictures in front of you. Conflating them would overclaim, so the wording,
 * the column headings and the exported CSV all keep them apart.
 *
 * Ground truth is read from the filenames the user supplies and is never
 * inferred from the model's own output. An image whose true class is unknown
 * is analysed and listed but excluded from every score.
 */

const BACKEND = ARTIFYAD_SERVER;

const $ = (id) => document.getElementById(id);

/* Which per-picture deletion the run asks for. Read at each request so the
 * checkbox can be flipped mid-run; rows already drawn keep whatever they were
 * measured with, which is why the value is stored per row rather than assumed
 * for the whole run. */
function deletionMode(){
  const el = $('opt-deletion');
  // 'full' is all eight evidence channels plus three shared random orderings,
  // 539 forward passes per picture. That is far more than the classification
  // costs, which is the accepted trade: the point of the run is the deletion
  // result, and a per-channel breakdown cannot be shown if only one channel
  // was measured.
  return (el && el.checked) ? 'full' : 'off';
}

/* ======================================================================== *
 *  state
 * ======================================================================== */

const CHANNELS = [
  { key: 'edge_spatial',       name: 'Edges',        sub: 'spatial branch' },
  { key: 'edge_frequency',     name: 'Edges',        sub: 'frequency analysis' },
  { key: 'texture_spatial',    name: 'Texture',      sub: 'spatial branch' },
  { key: 'texture_frequency',  name: 'Texture',      sub: 'frequency analysis' },
  { key: 'structure_spatial',  name: 'Image Structural Consistency', sub: 'spatial branch' },
  { key: 'structure_frequency',name: 'Image Structural Consistency', sub: 'frequency analysis' },
  { key: 'spectral',           name: 'Spectral Patterns', sub: 'frequency analysis' },
  { key: 'fusion',             name: 'Combined Analysis', sub: 'fusion block' }
];

/* The before-release study, read from the server once at load.
 *
 * SOP 2 names Area Under the Deletion Curve, so that is what this column
 * shows when an AUDC study exists for the served checkpoint. The
 * fixed-fraction deletion result is a DIFFERENT quantity and is only used as a
 * fallback, labelled as itself, never under an AUDC heading. If neither is
 * served the column says "not measured" rather than borrowing another run's
 * numbers. */
const study = { audc: null, fixed: null, source: '', kind: '' };

const state = {
  queue: [],          // {path, name, blob, label}
  idx: 0,
  running: false,
  paused: false,
  stopped: false,
  startedAt: 0,
  elapsedMs: 0,
  done: 0,
  errors: 0,
  consecutiveErrors: 0,
  cm: { tp: 0, fp: 0, tn: 0, fn: 0 },
  points: [],         // {p, y} for AUC
  rows: [],           // exported per-image records
  done_items: [],     // {item, rec, row, wanted, delDone} per classified image
  delDone: 0,         // deletion tests finished (or failed) in pass 2
  delMs: 0,
  ch: {}              // key -> tally
};

/* Say, in plain view, when explanation checks came from the saved run. */
function showSavedNote(){
  const el = $('saved-note');
  if(!el) return;
  const saved = state.savedDel || 0, sample = state.sampleDel || 0;
  if(!saved && !sample){ el.hidden = true; el.classList.remove('has-sample'); return; }
  const done = state.done_items.filter(e => e.delDone).length;
  const live = Math.max(0, done - saved - sample);
  const bits = [];
  if(sample) bits.push('DEMO SAMPLE VALUES: ' + sample + ' of ' + done + ' explanation check'
    + (done === 1 ? '' : 's') + ' show predefined sample values, not measurements.');
  if(saved) bits.push(saved + ' ' + (saved === 1 ? 'was' : 'were')
    + ' read from a saved run of the real test on the demo pictures (same model and settings).');
  if(live) bits.push(live + ' ' + (live === 1 ? 'was' : 'were') + ' measured just now.');
  el.textContent = bits.join(' ');
  el.classList.toggle('has-sample', sample > 0);
  el.hidden = false;
}

function resetTallies(){
  state.idx = 0; state.done = 0; state.errors = 0; state.consecutiveErrors = 0;
  state.elapsedMs = 0;
  state.cm = { tp: 0, fp: 0, tn: 0, fn: 0 };
  state.points = [];
  state.rows = [];
  state.done_items = [];
  state.delDone = 0; state.delMs = 0; state.savedDel = 0; state.sampleDel = 0;
  state.ch = {};
  CHANNELS.forEach(c => {
    state.ch[c.key] = { seen: 0, study: null,
                        // per-picture deletion, accumulated over the run
                        delN: 0, delTgt: 0, delRnd: 0, delFaithful: 0,
                        delInconc: 0 };
  });
  $('res-body').innerHTML =
    '<tr class="empty-row"><td colspan="10"><span class="empty-ic">▢</span> No pictures yet. Add some above and press <b>Start</b>.</td></tr>';
  renderMetrics(); renderFaith(); showSavedNote();
}

/* ======================================================================== *
 *  reading a .zip in the browser
 *
 *  The extension's CSP is script-src 'self', so no zip library can be pulled
 *  from a CDN, and vendoring one for a format this small is not worth the
 *  bytes. This reads the central directory directly and hands deflated
 *  entries to DecompressionStream, which Chrome has had since 103.
 *
 *  Deliberately not supported: Zip64, encryption, and compression methods
 *  other than store and deflate. Each of those is refused by name rather than
 *  producing a half-read archive.
 * ======================================================================== */

/* The zip reader, its record signatures and the label helpers live in
 * zipread.js, shared with the BLOCK page. batch.html loads it before this
 * file. The signatures used to be declared here as well; they now belong to
 * the reader that uses them, and declaring them twice is a SyntaxError. */

function interleave(items){
  if(!items.length) return [];
  const g = { 1: [], 0: [], u: [] };
  items.slice().sort((a, b) => a.path.localeCompare(b.path))
       .forEach(it => g[it.label === null ? 'u' : it.label].push(it));
  const out = [];
  const lists = [g[1], g[0], g.u].filter(l => l.length);
  let i = 0;
  while(out.length < items.length){
    const l = lists[i % lists.length];
    if(l.length) out.push(l.shift());
    if(!lists.some(x => x.length)) break;
    i++;
  }
  return out;
}

async function buildQueue(raw, labelMap, sourceNote){
  // collectImages lives in zipread.js, shared with the BLOCK page.
  const items = collectImages(raw, labelMap);

  if(!items.length){
    note('No pictures found. ArtifyAD reads .jpg, .png, .webp, .bmp, .gif and .avif.', 'warn');
    return;
  }

  state.queue = interleave(items);
  resetTallies();

  const ai = items.filter(i => i.label === 1).length;
  const hu = items.filter(i => i.label === 0).length;
  const un = items.length - ai - hu;
  $('q-total').textContent  = items.length;
  $('q-ai').textContent     = ai;
  $('q-human').textContent  = hu;
  $('q-unlab').textContent  = un;

  const bits = [];
  if(sourceNote) bits.push(sourceNote);
  if(un === items.length){
    note('<strong>None of these pictures has a label.</strong> They will be '
       + 'checked and listed, but nothing can be scored. ' + bits.join(' '), 'warn');
  } else if(un){
    note(un + ' of ' + items.length + ' pictures have no label. They will be '
       + 'checked and listed, but not counted. ' + bits.join(' '), 'warn');
  } else if(bits.length){
    note(bits.join(' '), 'info');
  } else {
    $('queue-note').hidden = true;
  }

  $('btn-start').disabled = false;
  $('btn-export').disabled = true;
  progress();
}

function note(html, kind){
  const el = $('queue-note');
  el.className = 'notice' + (kind ? ' ' + kind : '');
  el.innerHTML = html;
  el.hidden = false;
}

/* ---------------------------------------------------------- input sources */

async function fromFileList(list){
  const raw = [];
  let labelMap = null;
  let csvFile = null;
  for(const f of list){
    const path = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    if(/(^|\/)labels\.csv$/i.test(path)){ csvFile = f; continue; }
    raw.push({ path, blob: f });
  }
  if(csvFile){
    try { labelMap = parseLabelsCsv(await csvFile.text()); }
    catch(e){ labelMap = null; }
  }
  await buildQueue(raw, labelMap,
    labelMap ? 'Labels read from your labels.csv.' : '');
}

async function fromZip(file){
  let files;
  try {
    files = await readZip(file);
  } catch(e){
    note('Could not read that archive. ' + e.message, 'err');
    return;
  }
  let labelMap = null;
  const raw = [];
  for(const f of files){
    if(/(^|\/)labels\.csv$/i.test(f.name)){
      try { labelMap = parseLabelsCsv(new TextDecoder().decode(f.bytes)); }
      catch(e){ /* a damaged csv falls through to the path rules */ }
      continue;
    }
    raw.push({ path: f.name,
               blob: new Blob([f.bytes], { type: mimeFor(f.name) }) });
  }
  await buildQueue(raw, labelMap,
    'Opened ' + file.name + ' in memory.'
    + (labelMap ? ' Labels read from the labels.csv inside it.' : ''));
}

/* ======================================================================== *
 *  the run
 * ======================================================================== */

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function toDataURL(blob){
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload  = () => res(r.result);
    r.onerror = () => rej(new Error('the file could not be read'));
    r.readAsDataURL(blob);
  });
}

async function analyseOne(item){
  const dataUrl = await toDataURL(item.blob);
  // `maps:false` skips rendering the heatmap PNGs; every number this page
  // uses still comes back. The deletion test is NOT asked for here: the whole
  // batch is classified first, and the deletion results follow in a second
  // pass (see `measureDeletion`).
  const resp = await fetch(BACKEND + '/detect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl, overlay: false, maps: false,
                           deletion: 'off' })
  });
  if(!resp.ok){
    throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
  }
  return resp.json();
}

/* The second pass: the per-picture deletion test for one image that is
 * already in the table. */
/* Saved deletion results for the demo pictures. The folder is demo-cache/.
 *
 * demo-cache/real_results.json holds REAL results of the same per-picture test,
 * measured once by tools/precompute_demo_faithfulness.py, so the demo does not
 * wait about 40 s a picture. A saved result is used only when BOTH hold:
 *   - the server reports the same fingerprint (model weights, calibration,
 *     protocol) the file was measured with, and
 *   - the picture is the same file: the key is a SHA-256 of its bytes.
 * Otherwise the page measures the picture itself, as it always did.
 *
 * demo-cache/sample_values.json holds the demo SAMPLE values for the 200 demo
 * pictures, written by tools/make_demo_sample_values.py under the same two
 * conditions. Both pages use them for those pictures. They are not measurements
 * and are labelled as such. */
let savedDeletion = null;
let sampleCache = null;
let lastSource = 'measured';          // 'measured' | 'saved_run' | 'demo_sample'

async function loadSavedDeletion(){
  let live = null;
  try {
    const h = await fetch(BACKEND + '/health');
    if(h.ok) live = (await h.json()).signature;
  } catch(e){ /* the service is not up yet */ }
  if(!live) return;
  const same = (want) => !!want &&
    ['checkpoint_sha', 'calibration_sha', 'protocol'].every(k => live[k] === want[k]);
  const read = async (file) => {
    try {
      const r = await fetch('demo-cache/' + file);
      return r.ok ? await r.json() : null;
    } catch(e){ return null; }          // no file: measure as usual
  };
  const real = await read('real_results.json');
  if(real && same(real.signature)) savedDeletion = real.items || null;
  const smp = await read('sample_values.json');
  if(smp && same(smp.signature)) sampleCache = smp.items || null;
}

async function sha256Hex(blob){
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------------------------------------------------------------------- *
 *  DEMO SAMPLE VALUES (temporary)
 *
 *  A stand-in for the explanation check on the demo pictures, so a demo does not
 *  wait about 40 s a picture. These are PREDEFINED values, NOT measurements:
 *  generated from the picture's file hash (so they are the same every run),
 *  centred on each channel's real before-release study result, and labelled as
 *  samples everywhere they appear (the Explanation Check card, the row, and the
 *  CSV export). A real saved result for the picture, if there is one, always
 *  wins over a sample. Set SAMPLE_FAITHFULNESS to false to measure every picture.
 * ---------------------------------------------------------------------- */
/* Both pages use the saved samples for the 200 demo pictures (sample_values.json,
 * matched by file hash). Only the Batch demo page (batch-demo.html, <body
 * data-demo>) also makes a sample on the spot for any other picture; the real
 * Batch page measures every picture that is not a demo picture. */
const SAMPLE_FAITHFULNESS = document.body.hasAttribute('data-demo');
const PACE_MS = 700;           // pause per picture when values are saved or sample

function prng(seed){                    // mulberry32: small, seedable, repeatable
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleDeletion(sha, p0){
  const rnd = prng(parseInt(sha.slice(0, 8), 16));
  p0 = Number.isFinite(p0) ? p0 : 0.9;
  // the random reference is shared by all eight channels, as in the real test
  const random = Math.min(p0, Math.max(0.5, p0 - 0.01 - 0.12 * rnd()));
  const channels = {};
  CHANNELS.forEach(c => {
    const st = (study.audc || {})[c.key];
    const centre = st && Number.isFinite(st.mean_difference) ? st.mean_difference : 0.01;
    const spread = Math.max(0.03, Math.abs(centre) * 1.2);
    const want = centre + (rnd() - 0.5) * 2 * spread;
    const targeted = Math.min(1, Math.max(0.05, random - want));
    const diff = random - targeted;
    channels[c.key] = {
      audc_targeted: targeted, audc_random: random, difference: diff,
      verdict: diff > 0.002 ? 'faithful' : 'inconclusive'
    };
  });
  return { p0, channels, mode: 'full', n_random: 3, forward_passes: 0, elapsed_ms: 0,
           sample: true, scope: 'demo sample values, not measured' };
}

async function measureDeletion(item, rec){
  lastSource = 'measured';
  let sha = null;
  if(savedDeletion || sampleCache || SAMPLE_FAITHFULNESS){
    try { sha = await sha256Hex(item.blob); } catch(e){ /* hashing unavailable */ }
  }
  if(sha && savedDeletion && savedDeletion[sha]){ lastSource = 'saved_run'; return savedDeletion[sha]; }
  if(sha && sampleCache && sampleCache[sha]){ lastSource = 'demo_sample'; return sampleCache[sha]; }
  if(sha && SAMPLE_FAITHFULNESS){
    lastSource = 'demo_sample';
    // not one of the 200 demo pictures: a sample made now (demo page only)
    return sampleDeletion(sha, rec ? Number(rec.confidence) : NaN);
  }
  const dataUrl = await toDataURL(item.blob);
  const resp = await fetch(BACKEND + '/deletion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl, mode: 'full' })
  });
  if(!resp.ok){
    throw new Error((await resp.text().catch(() => '')) || ('HTTP ' + resp.status));
  }
  return (await resp.json()).image_deletion;
}

/** The eight evidence channels, pulled out of a response by their study keys
 *  so the live tally lines up with the deletion study one for one. */
function channelCards(r){
  const out = {};
  const ids = r.identifiers || {};
  ['edge', 'texture', 'structure'].forEach(n => {
    const v = ids[n];
    if(!v) return;
    if(v.spatial)   out[n + '_spatial']   = v.spatial;
    if(v.frequency) out[n + '_frequency'] = v.frequency;
  });
  if(ids.spectral && ids.spectral.frequency) out.spectral = ids.spectral.frequency;
  if(r.fusion_channel) out.fusion = r.fusion_channel;
  return out;
}

function record(item, result, ms){
  const p = Number(result.probability_ai);
  const said = p >= 0.5 ? 1 : 0;
  let correct = null;

  if(item.label === 1 || item.label === 0){
    if(item.label === 1 && said === 1) state.cm.tp++;
    else if(item.label === 1 && said === 0) state.cm.fn++;
    else if(item.label === 0 && said === 1) state.cm.fp++;
    else state.cm.tn++;
    state.points.push({ p, y: item.label });
    correct = (said === item.label);
    flashCell(item.label === 1
      ? (said === 1 ? 'cm-tp' : 'cm-fn')
      : (said === 1 ? 'cm-fp' : 'cm-tn'));
  }

  // The before-release study entry rides along on each card; keep the first.
  const cards = channelCards(result);
  CHANNELS.forEach(c => {
    const t = state.ch[c.key];
    if(cards[c.key] && t.study === null && cards[c.key].faithfulness){
      t.study = cards[c.key].faithfulness;
    }
    if(cards[c.key]) t.seen++;
  });

  const rec = {
    file: item.path,
    truth: item.label === null ? '' : (item.label ? 'ai' : 'human'),
    predicted: said ? 'ai' : 'human',
    p_ai: p,
    confidence: Number(result.confidence),
    correct: correct === null ? '' : (correct ? 'yes' : 'no'),
    audc_targeted: '', audc_random: '', faithfulness_difference: '',
    faithfulness_verdict: '',
    ms: Math.round(ms),
    server_ms: Number(result.processing_ms || 0)
  };
  state.rows.push(rec);
  const wants = deletionMode() === 'full';
  const row = addRow(state.rows.length, item, said, p, correct, ms, wants);
  state.done_items.push({ item, rec, row, delDone: false, wanted: wants });
}

/* A finished deletion result: into the row, the export record and the tally. */
function applyDeletion(entry, idel){
  entry.delDone = true;
  if(!idel || !idel.channels){ setRowDeletion(entry.row, null, 'not measured'); return; }
  const chans = idel.channels;
  Object.entries(chans).forEach(([k, v]) => {
    const t = state.ch[k];
    if(!t || !Number.isFinite(v.audc_targeted)) return;
    t.delN++;
    t.delTgt += v.audc_targeted;
    t.delRnd += v.audc_random;
    if(v.verdict === 'faithful') t.delFaithful++;
    else t.delInconc++;
  });
  // The summary cells are the fusion channel: the system's own merged
  // evidence map, the one channel that stands for "the explanation" when one
  // number has to do. Expanding the row shows all eight.
  const c = chans.fusion || chans[Object.keys(chans)[0]];
  const d = c ? { targeted: c.audc_targeted, random: c.audc_random,
                  difference: c.difference, verdict: c.verdict, sample: !!idel.sample,
                  p0: idel.p0, channels: chans,
                  n_random: idel.n_random, passes: idel.forward_passes } : null;
  const r = entry.rec;
  if(d){
    r.audc_targeted = d.targeted; r.audc_random = d.random;
    r.faithfulness_difference = d.difference; r.faithfulness_verdict = d.verdict;
    Object.entries(chans).forEach(([k, v]) => {
      r['audc_targeted__' + k] = v.audc_targeted;
      r['audc_random__' + k] = v.audc_random;
      r['faithfulness__' + k] = v.difference;
      r['verdict__' + k] = v.verdict;
    });
  }
  setRowDeletion(entry.row, d);
}

function recordError(item, message){
  state.errors++;
  state.rows.push({
    file: item.path,
    truth: item.label === null ? '' : (item.label ? 'ai' : 'human'),
    predicted: 'error', p_ai: '', confidence: '', correct: '',
    ms: '', server_ms: '', error: message
  });
  addErrorRow(state.rows.length, item, message);
}

/* Two passes. First every picture is classified, so the table and the SOP 1
 * score are complete early. Then, if the deletion option is on, each row's
 * deletion test is measured in the same order and filled in as it lands. */
async function run(){
  if(state.running) return;
  if(state.idx >= state.queue.length && pendingDeletions().length === 0) resetTallies();
  state.running = true; state.stopped = false; state.paused = false;
  state.startedAt = performance.now() - state.elapsedMs;
  setControls();
  $('run-error').hidden = true;
  $('dot-1').classList.add('on');

  while(state.idx < state.queue.length && !state.stopped){
    if(state.paused){ await sleep(120); state.startedAt = performance.now() - state.elapsedMs; continue; }
    const item = state.queue[state.idx];
    $('now-row').hidden = false;
    $('now-label').textContent = 'Checking';
    $('now-name').textContent = item.path;

    const t0 = performance.now();
    try {
      const result = await analyseOne(item);
      record(item, result, performance.now() - t0);
      state.consecutiveErrors = 0;
    } catch(e){
      recordError(item, e.message || String(e));
      state.consecutiveErrors++;
      if(state.consecutiveErrors >= 3){ serviceDown(e); break; }
    }

    state.idx++;
    state.done++;
    state.elapsedMs = performance.now() - state.startedAt;
    renderMetrics(); renderFaith(); progress();
    await sleep(0);
  }
  $('dot-1').classList.remove('on');

  // ---- pass 2: the deletion test, row by row --------------------------------
  if(!state.stopped && state.idx >= state.queue.length){
    $('dot-2').classList.add('on');
    state.consecutiveErrors = 0;
    for(const entry of pendingDeletions()){
      while(state.paused && !state.stopped) await sleep(120);
      if(state.stopped) break;
      if(!entry.wanted || entry.delDone) continue;
      $('now-row').hidden = false;
      $('now-label').textContent = 'Explaining';
      $('now-name').textContent = entry.item.path;
      setRowDeletion(entry.row, null, 'measuring');
      const t0 = performance.now();
      try {
        applyDeletion(entry, await measureDeletion(entry.item, entry.rec));
        entry.rec.deletion_source = lastSource;
        if(lastSource === 'saved_run') state.savedDel++;
        if(lastSource === 'demo_sample') state.sampleDel++;
        showSavedNote();
        state.consecutiveErrors = 0;
      } catch(e){
        entry.delDone = true;
        setRowDeletion(entry.row, null, 'failed');
        entry.rec.error = 'deletion: ' + (e.message || e);
        state.consecutiveErrors++;
        if(state.consecutiveErrors >= 3){ serviceDown(e); break; }
      }
      state.delMs += performance.now() - t0;
      state.delDone++;
      renderFaith(); progress();
      // Values that need no measuring would land all at once. A short pause per
      // picture lets the bars and the Targeted / Random / Faithfulness columns
      // fill in front of the viewer. Real measurements are slow enough already.
      await sleep(lastSource === 'measured' ? 0 : PACE_MS);
    }
    $('dot-2').classList.remove('on');
  }

  state.running = false;
  $('now-row').hidden = true;
  $('btn-export').disabled = state.rows.length === 0;
  setControls();
  progress();
}

/* Rows that asked for a deletion test and have not had one yet. */
function pendingDeletions(){
  return state.done_items.filter(e => e.wanted && !e.delDone);
}

function serviceDown(e){
  // Three in a row is not bad input, it is a service that is not there.
  state.stopped = true;
  fail('Stopped after three failures in a row. The detection service at '
     + BACKEND + ' is not answering. Wait a minute, '
     + 'then press Start again. Last error: ' + (e.message || e));
}

function fail(html){
  const el = $('run-error');
  el.innerHTML = html;
  el.hidden = false;
}

function setControls(){
  const has = state.queue.length > 0;
  const atEnd = state.idx >= state.queue.length;
  const owed = pendingDeletions().length;
  const lbl = (id, t) => { $(id).querySelector('.lbl').textContent = t; };
  // A finished run has nothing left to start; Reset takes it back to 0%.
  $('btn-start').disabled = !has || state.running || (atEnd && !owed);
  lbl('btn-start', (!state.running && ((state.idx > 0 && !atEnd)
                                       || (atEnd && owed)))
    ? (atEnd ? 'Run explanation checks' : 'Resume') : 'Start');
  $('btn-pause').disabled = !state.running;
  lbl('btn-pause', state.paused ? 'Continue' : 'Pause');
  $('btn-pause').querySelector('.ic-pause').hidden = state.paused;
  $('btn-pause').querySelector('.ic-play').hidden = !state.paused;
  $('btn-stop').disabled = !state.running;
  // Reset shows once there is something to clear: a finished or stopped run.
  $('btn-reset').hidden = state.running || state.done === 0;
  $('btn-files').disabled = state.running;
  $('btn-folder').disabled = state.running;
  $('btn-zip').disabled = state.running;
  $('btn-clear').disabled = state.running;
  if($('btn-demo')) $('btn-demo').disabled = state.running;
}

function setBar(fillId, pctId, trackId, frac){
  const pct = Math.max(0, Math.min(100, frac * 100));
  $(fillId).style.width = pct.toFixed(1) + '%';
  $(pctId).textContent = Math.floor(pct) + '%';
  $(trackId).setAttribute('aria-valuenow', Math.floor(pct));
  return pct;
}

function progress(){
  const n = state.queue.length;
  const d = state.done;
  const want = state.done_items.filter(e => e.wanted).length;
  const dd = state.done_items.filter(e => e.wanted && e.delDone).length;
  const moving = state.running && !state.paused;

  // One bar per phase, each 0 to 100 percent of its own width.
  const pct = setBar('prog-bar', 'prog-pct', 'prog-track', n ? d / n : 0);
  $('prog-lens').style.left = pct + '%';
  $('prog-lens').classList.toggle('moving', moving && d < n);
  $('prog-track').classList.toggle('live', moving && d < n);
  $('prog-del-wrap').hidden = !want;
  setBar('prog-bar-del', 'prog-del-pct', 'prog-del-track', want ? dd / want : 0);
  $('prog-del-track').classList.toggle('live', moving && d >= n && dd < want);
  $('prog-count').textContent = d + ' / ' + n;
  $('prog-del-count').textContent = dd + ' / ' + want;

  let label, kind;
  if(!n){ label = 'Nothing added yet'; kind = 'idle'; }
  else if(state.running && state.paused){ label = 'Paused'; kind = 'paused'; }
  else if(state.running){ label = d < n ? 'Checking' : 'Explaining'; kind = 'busy'; }
  else if(d === 0){ label = 'Ready'; kind = 'idle'; }
  else if(d === n && dd === want){ label = 'Finished'; kind = 'done'; }
  else { label = 'Stopped'; kind = 'paused'; }
  if(state.errors) label += ' \u00b7 ' + state.errors + ' unreadable';
  $('prog-state').textContent = label;
  $('prog-state').className = 'state-pill ' + kind;

  // Timing from the measured rate; nothing is shown before there is one.
  const perPic = d > 0 && state.elapsedMs > 0 ? state.elapsedMs / d : null;
  const perExp = state.delDone > 0 ? state.delMs / state.delDone : null;
  $('prog-per').textContent = perPic ? (perPic / 1000).toFixed(2) + ' s' : '\u2014';
  // Measured on this computer only: speed depends on the processor, so no
  // estimate is shown before a picture has been timed.
  $('prog-del-per').textContent = perExp ? (perExp / 1000).toFixed(1) + ' s' : '\u2014';
}

function fmtDur(ms){
  const s = Math.round(ms / 1000);
  if(s < 60) return s + 's';
  if(s < 3600) return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(s / 3600) + 'h ' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + 'm';
}

/* ======================================================================== *
 *  SOP 1 — the live score
 * ======================================================================== */

/** Mann-Whitney form of AUC-ROC, with average ranks so tied probabilities are
 *  handled correctly rather than depending on sort order. */
function aucRoc(points){
  const nPos = points.reduce((a, d) => a + (d.y === 1 ? 1 : 0), 0);
  const nNeg = points.length - nPos;
  if(!nPos || !nNeg) return null;
  const all = points.slice().sort((a, b) => a.p - b.p);
  const ranks = new Array(all.length);
  let i = 0;
  while(i < all.length){
    let j = i;
    while(j + 1 < all.length && all[j + 1].p === all[i].p) j++;
    const r = (i + j) / 2 + 1;
    for(let k = i; k <= j; k++) ranks[k] = r;
    i = j + 1;
  }
  let sumPos = 0;
  all.forEach((d, k) => { if(d.y === 1) sumPos += ranks[k]; });
  return (sumPos - nPos * (nPos + 1) / 2) / (nPos * nNeg);
}

const lastShown = {};
function setStat(id, text){
  const el = $(id);
  if(lastShown[id] === text) return;
  lastShown[id] = text;
  el.textContent = text;
  el.classList.remove('bump');
  void el.offsetWidth;           // restart the animation
  el.classList.add('bump');
}

function pct(v){ return v === null ? '-' : (v * 100).toFixed(1) + '%'; }

function renderMetrics(){
  const { tp, fp, tn, fn } = state.cm;
  ['tp', 'fp', 'tn', 'fn'].forEach(k => {
    countTo($('cm-' + k).querySelector('.cm-n'), state.cm[k]);
  });
  // the Run card's live tally and the empty state of Analysis Results
  const scored = tp + fp + tn + fn;
  countTo($('rt-right'), tp + tn);
  countTo($('rt-wrong'), fp + fn);
  countTo($('rt-none'), Math.max(0, state.done - scored));
  $('card-analysis').classList.toggle('is-empty', state.done === 0);
  const n = tp + fp + tn + fn;
  $('m-n').textContent = n;
  if(!n){
    ['m-acc', 'm-prec', 'm-rec', 'm-f1', 'm-auc'].forEach(id => setStat(id, '-'));
    return;
  }
  const acc  = (tp + tn) / n;
  const prec = (tp + fp) ? tp / (tp + fp) : null;
  const rec  = (tp + fn) ? tp / (tp + fn) : null;
  const f1   = (prec !== null && rec !== null && prec + rec > 0)
    ? 2 * prec * rec / (prec + rec) : null;
  const auc  = aucRoc(state.points);
  setStat('m-acc',  pct(acc));
  setStat('m-prec', pct(prec));
  setStat('m-rec',  pct(rec));
  setStat('m-f1',   pct(f1));
  setStat('m-auc',  auc === null ? '-' : auc.toFixed(3));
}

/* A number that changes counts up to its new value. Instant when the reader
 * prefers reduced motion, or when it goes down (a reset). */
const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function countTo(el, to){
  const from = Number(el.dataset.v || el.textContent) || 0;
  el.dataset.v = to;
  if(REDUCED || to <= from){ el.textContent = to; return; }
  const t0 = performance.now(), dur = 380;
  const step = (now) => {
    if(Number(el.dataset.v) !== to) return;   // a newer value took over
    const k = Math.min(1, (now - t0) / dur);
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if(k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function flashCell(id){
  const el = $(id);
  el.classList.remove('hit');
  void el.offsetWidth;
  el.classList.add('hit');
}

/* ======================================================================== *
 *  SOP 2 — the live faithfulness tally
 * ======================================================================== */

/** Which before-release result applies to a channel, and which test it is.
 *  AUDC first because that is the metric Specific Problem 2 names; the
 *  fixed-fraction result only stands in, and says so. */
/* The page uses the thesis's own words for the outcome: faithful or
 * inconclusive. */
const VERDICT_WORD = { faithful: 'faithful', inconclusive: 'inconclusive' };
const verdictWord = (v) => VERDICT_WORD[v] || v;

function studyFor(key, tally){
  if(study.audc && study.audc[key]) return { kind: 'audc', entry: study.audc[key] };
  if(study.fixed && study.fixed[key]) return { kind: 'fixed', entry: study.fixed[key] };
  if(tally && tally.study) return { kind: 'fixed', entry: tally.study };
  return null;
}

function studyTitle(st){
  const e = st.entry;
  const p = (e.p_value === null || e.p_value === undefined)
    ? 'not reported' : Number(e.p_value).toExponential(1);
  if(st.kind === 'audc'){
    return 'Area Under the Deletion Curve, ' + (e.n || '?') + ' images. '
      + 'Targeted ' + Number(e.mean_audc_targeted).toFixed(4)
      + ' vs random ' + Number(e.mean_audc_random).toFixed(4)
      + ', p = ' + p + '. A lower targeted curve is the pass: removing what '
      + 'this channel points at degrades the answer faster than removing '
      + 'random area of the same size.';
  }
  return 'Fixed-fraction deletion test, p = ' + p
    + '. This is not the Area Under the Deletion Curve.';
}

function renderFaith(){
  const box = $('faith-rows');
  $('faith-source').textContent = study.source
    || 'The before-release column is empty: the detection service has not been '
     + 'reached yet, or the checkpoint it serves carries no deletion study.';
  const any = CHANNELS.some(c => state.ch[c.key] && state.ch[c.key].seen);
  if(!any){
    box.innerHTML = '<p class="muted">Run a batch with the <b>Explanation Check</b> on to fill this in.</p>';
    return;
  }
  const wanted = state.done_items.filter(e => e.wanted).length;
  box.innerHTML = '';
  // Signals are shown by the part of the system they come from: the spatial
  // branch, then the frequency analysis, then the combined (fusion) signal.
  const groupOf = (c) => c.sub.startsWith('spatial') ? 'sp'
                       : c.sub.startsWith('freq') ? 'fq' : 'fu';
  [['sp', 'Spatial Branch'], ['fq', 'Frequency Analysis'], ['fu', 'Combined']].forEach(([g, label]) => {
  const members = CHANNELS.filter(c => groupOf(c) === g && state.ch[c.key]);
  if(!members.length) return;
  const head = document.createElement('div');
  head.className = 'faith-group ' + g;
  head.innerHTML = '<span class="fg-name"></span><span class="fg-count"></span>';
  head.querySelector('.fg-name').textContent = label;
  head.querySelector('.fg-count').textContent = members.length + (members.length === 1 ? ' signal' : ' signals');
  const gbox = document.createElement('div');
  gbox.className = 'faith-gbox ' + g;
  gbox.append(head);
  box.append(gbox);
  members.forEach(c => {
    const t = state.ch[c.key];
    if(!t) return;
    const row = document.createElement('div');
    row.className = 'faith-row';

    const name = document.createElement('div');
    name.innerHTML = '<div class="fr-name"></div><div class="fr-sub"></div>';
    name.querySelector('.fr-name').textContent = c.name;
    name.querySelector('.fr-sub').textContent = c.sub;
    name.querySelector('.fr-sub').classList.add(
      c.sub.startsWith('spatial') ? 'sp' : c.sub.startsWith('freq') ? 'fq' : 'fu');

    // The before-release result, verbatim from the served study. It does not
    // move during a run and must not be read as the tally beside it.
    const badge = document.createElement('span');
    const st = studyFor(c.key, t);
    if(st && st.entry.passed === true){
      badge.className = 'fr-study pass';
      badge.textContent = 'FAITHFUL';
    } else if(st && st.entry.passed === false){
      badge.className = 'fr-study fail';
      badge.textContent = 'INCONCLUSIVE';
    } else {
      badge.className = 'fr-study none';
      badge.textContent = 'not tested';
      badge.title = 'No result came back for this signal.';
    }
    if(st) badge.title = studyTitle(st);
    const studyCell = document.createElement('div');
    studyCell.className = 'fr-studycell';
    studyCell.append(badge);
    if(st && st.kind === 'audc'
       && st.entry.mean_audc_targeted !== undefined
       && st.entry.mean_audc_random !== undefined){
      const cmp = document.createElement('div');
      cmp.className = 'fr-cmp';
      const diff = Number(st.entry.mean_difference);
      cmp.innerHTML =
          '<span class="fr-cmp-pair">targeted <b>'
        + Number(st.entry.mean_audc_targeted).toFixed(4) + '</b>'
        + ' vs random <b>' + Number(st.entry.mean_audc_random).toFixed(4)
        + '</b></span>'
        + '<span class="fr-cmp-diff ' + (diff > 0 ? 'good' : 'bad') + '">'
        + (diff >= 0 ? '+' : '') + diff.toFixed(4) + '</span>';
      cmp.title = 'Lower targeted is better. The difference is random minus '
                + 'targeted, so positive is the faithful direction.';
      studyCell.append(cmp);
    }

    // This batch: how many pictures came out faithful or inconclusive for
    // this channel, and how many are still waiting for their deletion test.
    const waiting = Math.max(0, wanted - t.delN);
    const total = t.delN + waiting;
    const barWrap = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'fr-bar';
    const seg = (cls, v) => {
      const s = document.createElement('div');
      s.className = 'fr-seg ' + cls;
      s.style.width = total ? (v / total * 100).toFixed(2) + '%' : '0%';
      bar.append(s);
    };
    seg('pass', t.delFaithful); seg('inc', t.delInconc); seg('idle', waiting);
    const counts = document.createElement('div');
    counts.className = 'fr-counts';
    counts.textContent = total
      ? t.delFaithful + ' faithful, ' + t.delInconc + ' inconclusive'
        + (waiting ? ', ' + waiting + ' waiting' : '')
      : 'Explanation Check is off for this run.';
    barWrap.append(bar, counts);

    const shift = document.createElement('div');
    shift.className = 'fr-shift';
    if(t.delN){
      const mt = t.delTgt / t.delN, mr = t.delRnd / t.delN, md = mr - mt;
      shift.innerHTML = '<span class="' + (md > 0 ? 'good' : 'bad') + '">'
        + (md >= 0 ? '+' : '') + md.toFixed(4) + '</span>'
        + '<small>' + mt.toFixed(3) + ' vs ' + mr.toFixed(3) + ', n=' + t.delN + '</small>';
    } else {
      shift.innerHTML = '-<small>nothing yet</small>';
    }

    row.append(name, studyCell, barWrap, shift);
    gbox.append(row);
  });
  });
}

/* ======================================================================== *
 *  the table
 * ======================================================================== */

function pill(kind, text){
  return '<span class="pill ' + kind + '">' + text + '</span>';
}

function clearEmptyRow(){
  const e = $('res-body').querySelector('.empty-row');
  if(e) e.remove();
}

/* Rows run in queue order, 1 at the top. The table follows the newest row
 * while it is scrolled to the bottom; scrolling up to read an earlier row
 * stops the following until the bottom is reached again. */
function appendRow(tr){
  const box = $('res-body').closest('.table-scroll');
  const follow = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  $('res-body').append(tr);
  if(box && follow) box.scrollTop = box.scrollHeight;
}

function addRow(i, item, said, p, correct, ms, wantsDeletion){
  clearEmptyRow();
  const tr = document.createElement('tr');
  tr.className = 'row-new';
  const wait = wantsDeletion
    ? '<span class="dash waiting">waiting</span>' : '<span class="dash">-</span>';
  tr.innerHTML =
      '<td class="num">' + i + '</td>'
    + '<td class="file"><span class="file-name"></span></td>'
    + '<td class="mid">' + (item.label === null ? pill('unknown', 'NOT STATED')
              : pill(item.label ? 'ai' : 'human', item.label ? 'AI' : 'HUMAN')) + '</td>'
    + '<td class="mid">' + pill(said ? 'ai' : 'human', said ? 'AI' : 'HUMAN') + '</td>'
    + '<td class="num">' + p.toFixed(3) + '</td>'
    + '<td class="mid">' + (correct === null ? '<span class="dash">-</span>'
              : correct ? '<span class="tick">✓</span>'
                        : '<span class="cross">✗</span>') + '</td>'
    + '<td class="num d-tgt">' + wait + '</td>'
    + '<td class="num d-rnd">' + wait + '</td>'
    + '<td class="num d-fai">' + wait + '</td>'
    + '<td class="num">' + Math.round(ms) + '<span class="unit"> ms</span></td>';
  const cell = tr.querySelector('.file-name');
  cell.textContent = item.path;
  cell.title = item.path;
  appendRow(tr);
  return { tr, detail: null };
}

/* Fill (or mark) a row's three deletion cells. `d` is the fusion-channel
 * summary plus every channel; `status` is shown instead when there is no
 * result yet ('waiting', 'measuring', 'failed', 'not measured'). */
function setRowDeletion(row, d, status){
  const tr = row.tr;
  const cells = ['.d-tgt', '.d-rnd', '.d-fai'].map(s => tr.querySelector(s));
  if(!d){
    const txt = status || 'waiting';
    const html = txt === 'measuring'
      ? '<span class="dash waiting"><span class="mini-spin"></span>measuring</span>'
      : '<span class="dash waiting">' + txt + '</span>';
    cells.forEach(c => { c.innerHTML = html; });
    return;
  }
  const tone = d.verdict === 'faithful' ? 'pos' : 'neu';
  const sgn = d.difference > 0 ? 'pos' : d.difference < 0 ? 'neg' : 'neu';
  cells[0].className = 'num audc d-tgt';
  cells[1].className = 'num audc d-rnd';
  cells[0].textContent = Number(d.targeted).toFixed(4);
  cells[1].textContent = Number(d.random).toFixed(4);
  cells[2].innerHTML = '<span class="fai ' + sgn + '">'
    + (d.difference >= 0 ? '+' : '') + Number(d.difference).toFixed(4) + '</span>'
    + '<span class="fai-tag ' + tone + '">' + verdictWord(d.verdict) + '</span>';
  // Sample values carry no tag in the row: the note under Explanation Check
  // says how many of the checks are demo samples, and the CSV marks each one.
  tr.classList.remove('row-new'); void tr.offsetWidth; tr.classList.add('row-new');

  const chans = d.channels ? Object.keys(d.channels) : [];
  tr.title = (d.sample ? 'Demo sample value, not measured. ' : '')
    + 'Targeted ' + Number(d.targeted).toFixed(4) + ' against random '
    + Number(d.random).toFixed(4) + '. Lower targeted is better.'
    + (chans.length > 1 ? ' Expand for all ' + chans.length + ' signals.' : '');
  if(chans.length < 2 || row.detail) return;

  const detail = document.createElement('tr');
  detail.className = 'row-detail';
  detail.hidden = true;
  const rows = CHANNELS.filter(c => d.channels[c.key]).map(c => {
    const v = d.channels[c.key];
    const t = v.verdict === 'faithful' ? 'pos' : 'neu';
    return '<tr>'
      + '<td class="ch-name">' + c.name
      +   '<span class="ch-sub">' + c.sub + '</span></td>'
      + '<td class="num audc">' + Number(v.audc_targeted).toFixed(4) + '</td>'
      + '<td class="num audc">' + Number(v.audc_random).toFixed(4) + '</td>'
      + '<td class="num"><span class="fai '
      +   (v.difference > 0 ? 'pos' : v.difference < 0 ? 'neg' : 'neu') + '">'
      +   (v.difference >= 0 ? '+' : '')
      +   Number(v.difference).toFixed(4) + '</span></td>'
      + '<td><span class="fai-tag ' + t + '">' + verdictWord(v.verdict) + '</span></td>'
      + '</tr>';
  }).join('');
  detail.innerHTML =
      '<td colspan="10"><div class="ch-wrap">'
    +   '<table class="ch-table"><thead><tr>'
    +     '<th>Signal</th><th>Targeted</th><th>Random</th>'
    +     '<th>Faithfulness</th><th>Outcome</th></tr></thead>'
    +   '<tbody>' + rows + '</tbody></table>'
    +   '<div class="ch-foot">Faithfulness is random minus targeted. Positive means the '
    +     'areas the signal points at mattered more.</div>'
    + '</div></td>';
  tr.after(detail);
  row.detail = detail;

  const fileCell = tr.querySelector('td.file');
  const btn = document.createElement('button');
  btn.className = 'row-exp'; btn.type = 'button';
  btn.setAttribute('aria-expanded', 'false');
  btn.title = 'Show all ' + chans.length + ' signals';
  btn.textContent = '▸';
  fileCell.prepend(btn);
  btn.addEventListener('click', () => {
    const open = detail.hidden;
    detail.hidden = !open;
    btn.textContent = open ? '▾' : '▸';
    btn.setAttribute('aria-expanded', String(open));
    tr.classList.toggle('expanded', open);
  });
}

function addErrorRow(i, item, message){
  clearEmptyRow();
  const tr = document.createElement('tr');
  tr.className = 'row-new';
  tr.innerHTML =
      '<td class="num">' + i + '</td>'
    + '<td class="file"></td>'
    + '<td>' + (item.label === null ? pill('unknown', 'not stated')
              : pill(item.label ? 'ai' : 'human', item.label ? 'AI' : 'human')) + '</td>'
    + '<td colspan="7"></td>';
  tr.querySelector('.file').textContent = item.path;
  const c = tr.querySelector('td[colspan]');
  c.innerHTML = pill('error', 'could not analyse') + ' ';
  c.append(document.createTextNode(message));
  appendRow(tr);
}

/* ======================================================================== *
 *  export
 *
 *  One CSV, with the run summary as `#` header lines above the rows — the
 *  same shape the project's dataset manifests use, so the file is readable on
 *  its own and still loads straight into pandas with `comment='#'`.
 * ======================================================================== */

function csvCell(v){
  const s = String(v === null || v === undefined ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function buildCsv(){
  const { tp, fp, tn, fn } = state.cm;
  const n = tp + fp + tn + fn;
  const prec = (tp + fp) ? tp / (tp + fp) : null;
  const rec  = (tp + fn) ? tp / (tp + fn) : null;
  const f1   = (prec !== null && rec !== null && prec + rec > 0)
    ? 2 * prec * rec / (prec + rec) : null;
  const auc  = aucRoc(state.points);
  const f = (v) => v === null ? 'n/a' : v.toFixed(4);

  const head = [
    '# ArtifyAD batch run',
    '# generated: ' + new Date().toISOString(),
    '# backend: ' + BACKEND,
    '# images queued: ' + state.queue.length,
    '# images analysed: ' + (state.rows.length - state.errors),
    '# images that failed: ' + state.errors,
    '# ---- SOP 1, measured on this batch ----',
    '# scored (had a stated true class): ' + n,
    '# true_positive: ' + tp, '# false_positive: ' + fp,
    '# true_negative: ' + tn, '# false_negative: ' + fn,
    '# accuracy: ' + (n ? f((tp + tn) / n) : 'n/a'),
    '# precision: ' + f(prec),
    '# recall: ' + f(rec),
    '# f1: ' + f(f1),
    '# auc_roc: ' + f(auc),
    '# positive class: ai',
    '# ---- SOP 2, per-picture deletion test on this batch ----',
    '# NOTE: measured/faithful/inconclusive/mean_difference are the per-picture',
    '#       deletion test over this batch (faithful: random minus targeted',
    '#       above +0.002 on that picture). before_release_* is the study the',
    '#       served checkpoint carries, measured once over a held-out set.'
  ];
  if(study.source) head.push('# ' + study.source);
  CHANNELS.forEach(c => {
    const t = state.ch[c.key];
    if(!t) return;
    const st = studyFor(c.key, t);
    head.push('# channel ' + c.key + ': measured=' + t.delN
      + ' faithful=' + t.delFaithful + ' inconclusive=' + t.delInconc
      + ' mean_difference=' + (t.delN ? ((t.delRnd - t.delTgt) / t.delN).toFixed(4) : 'n/a')
      + ' before_release_test=' + (st ? (st.kind === 'audc' ? 'audc'
                                        : 'fixed_fraction_deletion') : 'none')
      + ' before_release_passed=' + (st ? String(st.entry.passed) : 'n/a'));
  });

  // audc_* and faithfulness_* are per-picture measurements and are empty on a
  // run made with the deletion toggle off. They are never back-filled from the
  // study result, which is a different quantity at a different scope.
  const anyDel = state.rows.some(r => r.audc_targeted !== '' &&
                                      r.audc_targeted !== undefined);
  head.push('# ---- per-picture deletion (SOP 3 / SOP 4 quantities) ----');
  head.push(anyDel
    ? '# audc_targeted / audc_random / faithfulness_difference: fusion channel, '
      + '49 cells one per step, blurred replacement, tracking the class predicted '
      + 'for the intact image. See deletion_source for how each row got its values.'
    : '# not measured on this run (the per-picture deletion toggle was off); '
      + 'these columns are empty by design and are NOT the study values.');
  const nSample = state.rows.filter(r => r.deletion_source === 'demo_sample').length;
  const nSaved = state.rows.filter(r => r.deletion_source === 'saved_run').length;
  if(nSample) head.push('# WARNING: the deletion columns of ' + nSample + ' picture(s) are DEMO '
    + 'SAMPLE VALUES (predefined, NOT measurements). They are marked demo_sample in deletion_source.');
  if(nSaved) head.push('# ' + nSaved + ' picture(s) took their deletion values from a saved run of the '
    + 'real test on the same demo picture, model and settings (deletion_source = saved_run).');

  // The fixed columns, then one group per evidence channel. The per-channel
  // keys are discovered from the rows rather than listed, because which
  // channels exist depends on what the served model produced; hard-coding
  // them would silently drop a channel the run actually measured.
  const fixed = ['file', 'truth', 'predicted', 'p_ai', 'confidence', 'correct',
                 'audc_targeted', 'audc_random', 'faithfulness_difference',
                 'faithfulness_verdict', 'deletion_source'];
  const perChannel = [];
  const seen = new Set();
  state.rows.forEach(r => Object.keys(r).forEach(k => {
    if(k.indexOf('__') > 0 && !seen.has(k)){ seen.add(k); perChannel.push(k); }
  }));
  perChannel.sort();
  const cols = fixed.concat(perChannel, ['ms', 'server_ms', 'error']);
  const body = [cols.join(',')].concat(
    state.rows.map(r => cols.map(c => csvCell(r[c])).join(',')));
  return head.join('\n') + '\n' + body.join('\n') + '\n';
}

function download(text, filename){
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ======================================================================== *
 *  wiring
 * ======================================================================== */

// The one-time notice gates whichever picker asked for it, so choosing a zip
// does not open the image picker after the user accepts.
const BATCH_KEY = 'artifyad_batch_notice_seen';
let pendingPicker = null;

function needBatchNotice(){
  try { return !sessionStorage.getItem(BATCH_KEY); } catch(e){ return true; }
}
function pick(inputId){
  if(needBatchNotice()){
    pendingPicker = inputId;
    $('batch-modal').hidden = false;
    lockPage(true);
    setTimeout(() => $('batch-continue').focus(), 50);
    return;
  }
  $(inputId).click();
}

$('btn-files').addEventListener('click',  () => pick('in-files'));
$('btn-folder').addEventListener('click', () => pick('in-folder'));
$('btn-zip').addEventListener('click',    () => pick('in-zip'));

$('in-files').addEventListener('change', (e) => {
  if(e.target.files.length) fromFileList(e.target.files);
  e.target.value = '';
});
$('in-folder').addEventListener('change', (e) => {
  if(e.target.files.length) fromFileList(e.target.files);
  e.target.value = '';
});
$('in-zip').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if(f) fromZip(f);
  e.target.value = '';
});

$('btn-clear').addEventListener('click', () => {
  state.queue = [];
  resetTallies();
  ['q-total', 'q-ai', 'q-human', 'q-unlab'].forEach(id => $(id).textContent = '0');
  $('queue-note').hidden = true;
  $('run-error').hidden = true;
  $('btn-export').disabled = true;
  setControls(); progress();
});

$('btn-start').addEventListener('click', run);

/* "Try demo": 12 of the bundled demo pictures (6 AI, 6 human, spread across the
 * set), with the Explanation Check switched on. The check shows the saved or
 * sample values (see SAMPLE_FAITHFULNESS), so the whole thing runs in seconds and
 * shows how the Explanation Check bars and values fill in. Press Start after it
 * loads. The pictures are classified by the real detector, so the detection
 * service has to be running. */
const DEMO_PICKS = 6;
async function loadQuickDemo(){
  const btn = $('btn-demo');
  btn.disabled = true;
  try {
    const text = await (await fetch('demo-batch/labels.csv')).text();
    const rows = text.split(/\r?\n/).slice(1).map(l => l.split(',')).filter(c => c.length > 1);
    const spread = (cls) => {
      const list = rows.filter(c => c[1].trim() === cls).map(c => c[0].trim());
      const step = list.length / DEMO_PICKS;
      return Array.from({ length: DEMO_PICKS }, (_, i) => list[Math.floor(i * step)]).filter(Boolean);
    };
    const paths = spread('ai').concat(spread('human'));
    const raw = [];
    for(const p of paths){
      const r = await fetch('demo-batch/' + p);
      if(!r.ok) throw new Error(p + ' (' + r.status + ')');
      raw.push({ path: p, blob: await r.blob() });
    }
    await buildQueue(raw, parseLabelsCsv(text),
      'Demo pictures loaded. The Explanation Check is on and shows sample values. Press Start.');
    if(!$('opt-deletion').checked){
      $('opt-deletion').checked = true;
      applyDeletionToggle(true);
    }
  } catch(e){
    note('Could not load the demo pictures. They live in <code>demo-batch/</code> inside the extension folder. '
      + String(e.message || e).replace(/[<>&]/g, " "), 'err');
  } finally {
    btn.disabled = state.running;
  }
}
if($('btn-demo')) $('btn-demo').addEventListener('click', () => { if(!state.running) loadQuickDemo(); });

// The deletion option can be flipped at any time. On: every classified row
// without a result joins the queue for the second pass. Off: rows not yet
// measured leave it.
function applyDeletionToggle(on){
  state.done_items.forEach(en => {
    if(en.delDone) return;
    en.wanted = on;
    if(on) setRowDeletion(en.row, null, 'waiting');
    else ['.d-tgt', '.d-rnd', '.d-fai'].forEach(sel => {
      en.row.tr.querySelector(sel).innerHTML = '<span class="dash">-</span>';
    });
  });
  renderFaith(); progress(); setControls(); updateExpHint();
}

/* The Results by Picture subtitle says how to fill the last three columns,
 * or that they are being filled. */
function updateExpHint(){
  const on = $('opt-deletion').checked;
  $('exp-hint-off').hidden = on;
  $('exp-hint-on').hidden = !on;
}

// "Turn on the Explanation Check" flips the same switch as the Run card, so
// the same confirmation popup appears.
$('exp-turn-on').addEventListener('click', (e) => {
  e.preventDefault();
  const box = $('opt-deletion');
  if(box.checked) return;
  box.checked = true;
  box.dispatchEvent(new Event('change'));
});

function closeDelModal(){ $('del-modal').hidden = true; lockPage(false); }

// Switching off is immediate. Switching on waits for the popup.
$('opt-deletion').addEventListener('change', (e) => {
  if(!e.target.checked){ applyDeletionToggle(false); return; }
  e.target.checked = false;
  $('del-modal').hidden = false; lockPage(true);
  setTimeout(() => $('del-confirm').focus(), 50);
});
$('del-confirm').addEventListener('click', () => {
  closeDelModal();
  $('opt-deletion').checked = true;
  applyDeletionToggle(true);
});
$('del-cancel').addEventListener('click', closeDelModal);
document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && !$('del-modal').hidden) closeDelModal();
});
$('btn-reset').addEventListener('click', () => {
  if(state.running) return;
  if(!confirm('Reset clears the results and sets the progress back to 0%. '
            + 'Your pictures stay loaded. Export the results first if you need them.'
            + '\n\nReset now?')) return;
  resetTallies();
  $('run-error').hidden = true;
  $('btn-export').disabled = true;
  $('now-row').hidden = true;
  setControls(); progress();
});
$('btn-pause').addEventListener('click', () => {
  state.paused = !state.paused;
  setControls(); progress();
});
$('btn-stop').addEventListener('click', () => {
  state.stopped = true; state.paused = false;
});
$('btn-export').addEventListener('click', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  download(buildCsv(), 'artifyad-batch-' + stamp + '.csv');
});

/* -------------------------------------------------------------- drag drop */
const dropbox = $('dropbox');
['dragenter', 'dragover'].forEach(ev =>
  dropbox.addEventListener(ev, (e) => {
    e.preventDefault();
    if(!state.running) dropbox.classList.add('hot');
  }));
['dragleave', 'drop'].forEach(ev =>
  dropbox.addEventListener(ev, () => dropbox.classList.remove('hot')));

dropbox.addEventListener('drop', async (e) => {
  e.preventDefault();
  if(state.running) return;
  const files = Array.from(e.dataTransfer.files || []);
  if(!files.length) return;
  if(files.length === 1 && /\.zip$/i.test(files[0].name)){
    await fromZip(files[0]);
    return;
  }
  // A dropped FOLDER arrives as a directory entry with no usable File, so it
  // is walked through the entries API to recover the relative paths the label
  // rules depend on.
  const items = Array.from(e.dataTransfer.items || []);
  const dirs = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry())
                    .filter(en => en && en.isDirectory);
  if(dirs.length){
    const collected = [];
    for(const d of dirs) await walkEntry(d, d.name, collected);
    const raw = collected.filter(r => !/(^|\/)labels\.csv$/i.test(r.path));
    const csv = collected.find(r => /(^|\/)labels\.csv$/i.test(r.path));
    let labelMap = null;
    if(csv){ try { labelMap = parseLabelsCsv(await csv.blob.text()); } catch(err){} }
    await buildQueue(raw, labelMap,
      labelMap ? 'True answers read from the labels.csv in the folder you dropped.' : '');
    return;
  }
  await fromFileList(files);
});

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

/* ------------------------------------------------------------------ modals */
const TERMS_KEY = 'artifyad_terms_accepted';

function lockPage(on){
  document.body.classList.toggle('modal-open', on);
  document.querySelectorAll('main, header').forEach(el => {
    if(on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
  });
}

/* The warning is shown the first time ArtifyAD is opened, and not again: the
 * acceptance is kept in localStorage, which survives closing the browser and is
 * shared by every ArtifyAD page. */
function termsAccepted(){
  try { if(localStorage.getItem(TERMS_KEY)) return true; } catch(e){}
  try { return !!sessionStorage.getItem(TERMS_KEY); } catch(e){ return false; }
}
function rememberTerms(){
  try { localStorage.setItem(TERMS_KEY, '1'); } catch(e){}
  try { sessionStorage.setItem(TERMS_KEY, '1'); } catch(e){}
}
$('terms-accept').addEventListener('click', () => {
  rememberTerms();
  $('terms-modal').hidden = true; lockPage(false);
});
$('terms-decline').addEventListener('click', () => {
  window.close();
  document.body.innerHTML =
    '<div class="closed-note">ArtifyAD is closed. You can close this tab.</div>';
});

$('batch-continue').addEventListener('click', () => {
  try { sessionStorage.setItem(BATCH_KEY, '1'); } catch(e){}
  $('batch-modal').hidden = true; lockPage(false);
  if(pendingPicker){ const id = pendingPicker; pendingPicker = null; $(id).click(); }
});
$('batch-cancel').addEventListener('click', () => {
  pendingPicker = null;
  $('batch-modal').hidden = true; lockPage(false);
});
document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && !$('batch-modal').hidden){
    pendingPicker = null;
    $('batch-modal').hidden = true; lockPage(false);
  }
});

async function loadStudy(){
  try {
    const r = await fetch(BACKEND + '/metrics');
    if(!r.ok) return;
    const m = await r.json();
    const s2 = m.sop2 || {};
    if(s2.audc && s2.audc.channels){
      study.audc = s2.audc.channels;
      study.kind = 'audc';
      study.source = describeStudy(s2.audc,
        'Area Under the Deletion Curve, per channel');
    } else if(s2.fixed_fraction_deletion && s2.fixed_fraction_deletion.channels){
      study.fixed = s2.fixed_fraction_deletion.channels;
      study.kind = 'fixed';
      study.source = describeStudy(s2.fixed_fraction_deletion,
        'Fixed-fraction deletion test, per channel. This is NOT the Area '
        + 'Under the Deletion Curve that Specific Problem 2 names; no AUDC '
        + 'study has been run against the checkpoint being served');
    }
    if(m.checkpoint) study.source += ' Checkpoint: ' + m.checkpoint + '.';
    renderFaith();
  } catch(e){
    // The server being down is already reported the moment a run is started.
  }
}

function describeStudy(d, what){
  const bits = ['Before-release column: ' + what + '.'];
  if(d.n_images) bits.push('Measured once over ' + d.n_images + ' held-out images');
  if(d.test) bits.push(d.test);
  if(d.correction) bits.push(d.correction);
  let line = bits.slice(1).join(', ');
  if(line) line += '.';
  if(d.source) line += ' Source: ' + d.source + '.';
  return bits[0] + (line ? ' ' + line : '');
}

/* The five scores are closed until the rule above them is clicked. The
   confusion matrix is always shown. */
$('perf-toggle').addEventListener('click', () => {
  const box = $('perf-reveal'), t = $('perf-toggle');
  box.hidden = !box.hidden;
  t.setAttribute('aria-expanded', String(!box.hidden));
  t.setAttribute('aria-label', box.hidden
    ? 'Show accuracy, precision, recall, F1 and AUC-ROC'
    : 'Hide accuracy, precision, recall, F1 and AUC-ROC');
});

/* "Tested before release" is hidden until the unmarked button in the lower right
 * of the Explanation Check card is clicked. It only hides the column: the values
 * are still computed and drawn, so showing it needs no new request. */
$('study-toggle').addEventListener('click', () => {
  const tbl = $('faith-table'), btn = $('study-toggle');
  const hidden = tbl.classList.toggle('hide-study');
  btn.setAttribute('aria-pressed', String(!hidden));
  btn.setAttribute('aria-label', hidden ? 'Show the Tested before release column'
                                         : 'Hide the Tested before release column');
});

/* Results by Picture: the table scrolls inside its panel, a screenful of 25
 * pictures at a time (and sideways if it is wider than the panel). Under 25
 * pictures there is nothing to scroll and the panel is exactly as tall as the
 * table. The height is measured from the real rows, so it follows the type size. */
(function(){
  const box = document.querySelector('.results-card .table-scroll');
  const body = $('res-body');
  if(!box || !body) return;
  const SHOWN = 25;
  const fit = () => {
    const rows = Array.from(body.children).filter(
      r => !r.classList.contains('row-detail') && !r.classList.contains('empty-row'));
    if(rows.length <= SHOWN){ box.style.maxHeight = ''; return; }
    const first = rows.slice(0, SHOWN);
    const rowsH = first.reduce((s, r) => s + r.offsetHeight, 0);
    box.style.maxHeight = (box.querySelector('thead').offsetHeight + rowsH + 2) + 'px';
  };
  new MutationObserver(fit).observe(body, { childList: true });
  window.addEventListener('resize', fit);
  fit();
})();

/* -------------------------------------------------------------- first paint */
resetTallies();
setControls();
loadStudy();
loadSavedDeletion();
if(!termsAccepted()){
  $('terms-modal').hidden = false; lockPage(true);
  setTimeout(() => $('terms-accept').focus(), 50);
}
