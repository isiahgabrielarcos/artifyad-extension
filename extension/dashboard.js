const BACKEND = ARTIFYAD_SERVER;
const REPORT_URL = 'contact.html';   // the Contact page's feedback form

// The dashboard runs both as an extension page and as a plain page (demos,
// screenshots, testing the detector without loading an unpacked extension).
// Outside the extension `chrome` is undefined, so every use is funnelled
// through these helpers instead of throwing mid-render.
const hasChrome = typeof chrome !== 'undefined';
const store = {
  set(obj){ try { if(hasChrome && chrome.storage) chrome.storage.session.set(obj); } catch(e){} },
  get(keys, cb){
    try {
      if(hasChrome && chrome.storage) return chrome.storage.session.get(keys, cb);
    } catch(e){}
    cb({});
  },
  onChanged(cb){
    try { if(hasChrome && chrome.storage?.onChanged) chrome.storage.onChanged.addListener(cb); }
    catch(e){}
  }
};
/* Keep the last picture and its result for the other ArtifyAD views.
 * chrome.storage.session holds 10 MB in total. A large picture plus its
 * heatmaps can go over that, and a failed write used to leave the Home page
 * with nothing to show. So: try everything; if it does not fit, store a
 * smaller copy of the picture with the result; if that still does not fit,
 * store only the smaller picture, and Home analyses it again on open. */
async function shrinkImage(src, max){
  if(!src || !String(src).startsWith('data:')) return src;
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src; });
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}
async function saveLast(image, result){
  if(!(hasChrome && chrome.storage && chrome.storage.session)) return;
  const S = chrome.storage.session;
  try { await S.set({ lastImage: image, lastResult: result }); return; } catch(e){}
  let small = image;
  try { small = await shrinkImage(image, 1600); } catch(e){}
  try { await S.set({ lastImage: small, lastResult: result }); return; } catch(e){}
  try { await S.remove('lastResult'); await S.set({ lastImage: small }); } catch(e){}
}

function sendMessage(msg){
  try { if(hasChrome && chrome.runtime) chrome.runtime.sendMessage(msg); } catch(e){}
}
function openTab(url){
  try { if(hasChrome && chrome.tabs?.create) return chrome.tabs.create({url}); } catch(e){}
  window.open(url, '_blank');
}

const $ = (id) => document.getElementById(id);
const stage = $('stage'), stagePh = $('stage-ph'), stageSpin = $('stage-spinner');
const stageNote = $('stage-note');

/* Whether to measure the deletion test on the submitted picture. Read per
 * request so the checkbox takes effect on the next analysis without a reload. */
function delOn(){
  const el = $('opt-deletion');
  return !el || el.checked;
}

/* Two per-card items switched off for now but kept, in case they are wanted
 * back: the single-region occlusion check ("On your picture only") and the
 * study-level deletion badge ("Deletion test passed ..."). The deletion
 * panels already show the values those two summarised. The server has its
 * own SELF_VERIFICATION switch for the first. */
const SHOW_SELF_CHECK = false;
const SHOW_STUDY_BADGE = false;

/* The per-picture deletion test runs AFTER the classification is on screen.
 * `del.token` ties a finished measurement to the picture it was started for,
 * so a slow result for an old picture never lands on a new one. */
const del = { token: 0, pending: false, error: '', started: 0, timer: null };
const imgOriginal = $('img-original'), imgHeatmap = $('img-heatmap');
const btnUpload = $('btn-upload'), btnOverlay = $('btn-overlay'), fileInput = $('file-input');
const badge = $('badge'), confPct = $('conf-pct'), confBar = $('conf-bar'), procTime = $('proc-time');
const btnExport = $('btn-export');
const forensicSection = $('forensic-section');
const viewSelect = $('view-select'), viewCaption = $('view-caption');
const summaryText = $('summary-text'), summaryMore = $('summary-more');
const summaryFull = $('summary-full');
const gateBox = $('gate-box'), gateVerdict = $('gate-verdict'),
      gateAgree = $('gate-agree'), gateStory = $('gate-story'),
      gateBars = $('gate-bars');
const detailBlock = $('detail-block'), detailBody = $('detail-body');
let lastResult = null;
let runId = 0;   // a result that lands after Remove or a newer picture is dropped
const identifierList = $('identifier-list'), assemblyText = $('assembly-text');
const brSpatial = $('br-spatial'), brFrequency = $('br-frequency'),
      brFusion = $('br-fusion');

// What each identifier measures, in the model's own terms, so a reader can
// tell what the heatmap is a picture OF rather than guessing.
const FEATURE_TITLE = {
  edge: 'Edges',
  texture: 'Texture',
  structure: 'Image Structural Consistency',
  spectral: 'Spectral Patterns',
  fusion: 'Combined Analysis'
};

const DOMAIN_TITLE = {
  spatial: 'Spatial branch',
  frequency: 'Frequency analysis',
  cross: 'Both analyses together',
  fusion: 'Fusion block'
};

const _UNUSED_IDENTIFIER_INFO = {
  edge: {
    title: 'Edge',
    spatial: 'Mean absolute gradient of the earliest convolutional features.',
    frequency: 'Learnable discrete wavelet transform, high-frequency subbands.',
    cross: 'Per-cell co-activation of the two maps.'
  },
  texture: {
    title: 'Texture',
    spatial: 'Channel-wise variance of mid-level activations.',
    frequency: 'FFT band-energy ratios per cell.',
    cross: 'Per-cell co-activation of the two maps.'
  },
  structure: {
    title: 'Structure',
    spatial: 'Correlation of deep feature vectors with their four neighbours.',
    frequency: 'DCT block-profile consistency across the grid.',
    cross: 'Per-cell co-activation of the two maps.'
  },
  spectral: {
    title: 'Spectral',
    frequency: 'Deviation of the radial Fourier decay from its fitted slope.',
    note: 'Frequency-domain only. There is no pixel-domain counterpart to compare against, so this identifier has no cross-domain view.'
  }
};

function normalize(v){
  if(!v) return '';
  if(v.startsWith('data:')||v.startsWith('http://')||v.startsWith('https://')) return v;
  if(v.startsWith('/9j/')||v.startsWith('iVBOR')||v.startsWith('R0lGOD')) return `data:image/png;base64,${v}`;
  return v;
}


/* The Results card is empty until a picture is being checked. */
function showResults(on){
  $('res-empty').hidden = on;
  $('res-body').hidden = !on;
}

/* While a picture is being classified, the two right-hand cards show
 * shimmering placeholders where their content will appear. */
function setLoading(on){
  document.querySelectorAll('.card.metrics, .card.summary-card')
    .forEach(c => c.classList.toggle('is-loading', on));
}

function setPending(){
  showResults(true);
  badge.textContent = 'Analyzing…'; badge.className = 'verdict-badge';
  confPct.textContent = '-'; confBar.style.width = '0%'; procTime.textContent = '-';
}

function renderResult(result){
  if(!result) return;
  showResults(true);
  lastResult = result;
  const isAI = String(result.verdict || result.prediction || '').toLowerCase().includes('ai');
  // The full assembled reading, never a shortened one. It no longer restates
  // the classification and confidence, which are the main output beside it.
  fillReading(summaryText, result.assembly || result.summary || '');
  summaryFull.textContent = '';
  summaryFull.hidden = true;
  summaryMore.hidden = !(result.assembly || result.summary);
  badge.textContent = isAI ? 'AI-generated' : 'Human-made';
  badge.className = 'verdict-badge ' + (isAI ? 'ai':'real');
  const conf = Number(result.confidence ?? 0) * 100;
  confPct.textContent = `${conf.toFixed(0)}%`;
  confBar.style.width = `${Math.max(0,Math.min(100,conf))}%`;
  confBar.style.background = isAI ? 'var(--bad)' : 'var(--good)';
  procTime.textContent = `${Number(result.processing_ms ?? result.processing_time_ms ?? 0).toFixed(0)} ms`;
  // The parameter count comes from the model that answered, not from a number
  // typed into the page. A checkpoint from a different architecture revision
  // has a different count, and the spec panel should say which one is serving.
  const specParams = document.getElementById('spec-params');
  if(specParams && result.model && result.model.params){
    const mb = (result.model.params * 4 / 1048576).toFixed(0);
    specParams.textContent = Number(result.model.params).toLocaleString()
      + ' (~' + mb + ' MB fp32)'
      + (result.model.arch ? ', architecture ' + result.model.arch : '');
  }
  applyView();
  renderForensicPanel(result);
}

/* The reading arrives as one bullet per line; it is shown as a list so wrapped
 * lines stay indented under their bullet. */
function fillReading(el, text){
  el.textContent = '';
  const lines = String(text || '').split('\n')
    .map(l => l.replace(/^\u2022\s*/, '').trim()).filter(Boolean);
  if(!lines.length) return;
  const ul = document.createElement('ul');
  ul.className = 'reading-list';
  lines.forEach(t => {
    const li = document.createElement('li');
    // "Edges: ..." -- the feature name before the colon in bold.
    const m = t.match(/^([A-Z][^:]{1,40}):\s+(.*)$/);
    if(m){ const b = document.createElement('strong'); b.textContent = m[1] + ':';
           li.append(b, ' ' + m[2]); }
    else li.textContent = t;
    ul.append(li);
  });
  el.append(ul);
}

function fmtPct(v){ return Math.round(Number(v)*100) + '%'; }
// AUDC values sit around 0.87 and the differences that decide a channel
// are in the third decimal, so four places is the resolution the result
// actually has. Two would round several passing channels to no difference.
function f4(v){ return (v === null || v === undefined || isNaN(v))
  ? '-' : Number(v).toFixed(4); }

// --- disclosure -----------------------------------------------------------
// The identifier cards carried a lot of standing explanation: what a channel
// measures, what an agreement number means, what the deletion test is. All of
// it is worth having and none of it needs to be on screen at once, so the
// GENERIC text folds behind its own heading while the per-image FINDING stays
// visible. Native <details> keeps the keyboard and screen-reader behaviour
// without a custom widget.
function disclose(headHTML, body, cls){
  const d = document.createElement('details');
  d.className = 'disc' + (cls ? ' ' + cls : '');
  const sum = document.createElement('summary');
  sum.className = 'disc-head';
  sum.innerHTML = headHTML + '<span class="disc-caret" aria-hidden="true"></span>';
  const wrap = document.createElement('div');
  wrap.className = 'disc-body';
  if(body instanceof Node) wrap.append(body); else wrap.textContent = body;
  d.append(sum, wrap);
  return d;
}

// --- validation badges -----------------------------------------------------
// Three different checks, at three different scopes. The UI must not let a
// study-level result read as though it describes the uploaded picture, so the
// wording of each is fixed here and never mixed.
/* The deletion test, shown as the comparison it actually is.
 *
 * SOP 4 asks whether targeted deletion costs more confidence than random
 * deletion of equal area. That is a COMPARISON of two numbers, and showing
 * only the verdict, or only a p-value, hides the one thing a reader can check.
 * So both areas are drawn to scale with the difference between them called
 * out.
 *
 * Lower is better for the targeted bar, which is the opposite of most bars a
 * reader meets, so the panel says so rather than leaving it to be inferred.
 *
 * `scope` distinguishes the two results that can appear here and must never be
 * conflated: "image" is measured on the picture on screen, "study" is the
 * pre-registered result over the evaluation sample. */
function deletionPanel(d, scope){
  if(!d) return null;
  const tgt = Number(scope === 'study' ? d.mean_audc_targeted : d.audc_targeted);
  const rnd = Number(scope === 'study' ? d.mean_audc_random   : d.audc_random);
  const dif = Number(scope === 'study' ? d.mean_difference    : d.difference);
  if(!Number.isFinite(tgt) || !Number.isFinite(rnd)) return null;

  // Two outcomes, as Chapter 3 defines them: faithful, or inconclusive. The
  // verdict pill carries that. The DIFFERENCE keeps its own sign colour, so a
  // channel that fell the wrong way is still visibly negative -- the chapter
  // reads direction off the mean difference, not off a third verdict.
  const verdict = scope === 'study'
    ? (d.passed ? 'faithful' : 'inconclusive')
    : (d.verdict === 'faithful' ? 'faithful' : 'inconclusive');
  const tone = verdict === 'faithful' ? 'pos' : 'neu';
  const dtone = dif > 0 ? 'pos' : dif < 0 ? 'neg' : 'neu';

  const wrap = document.createElement('div');
  wrap.className = 'del-panel ' + tone;

  // Absolute 0-1 axis, not a scale normalised to the larger bar. AUDC is a
  // probability-scale quantity, so the bar length IS the value and the two are
  // comparable both to each other and across channels. Normalising to the
  // larger of the pair made every panel show one full-width bar, which told a
  // reader nothing and made a large difference look identical to a tiny one.
  const bar = (label, v, cls, extra) =>
      '<div class="del-row">'
    +   '<span class="del-label">' + label + '</span>'
    +   '<span class="del-track">'
    +     (extra || '')
    +     '<span class="del-fill ' + cls + '" style="width:'
    +     (Math.max(0, Math.min(1, v)) * 100).toFixed(1) + '%"></span>'
    +   '</span>'
    +   '<span class="del-val">' + v.toFixed(4) + '</span>'
    + '</div>';

  // p0, the confidence on the intact picture, is the reference SOP 3 compares
  // the targeted area against. Drawing it as a tick on the same axis puts both
  // questions in one panel: how far the targeted curve fell below the intact
  // confidence (SOP 3), and how it compares with random (SOP 4).
  const p0 = Number(d.p0);
  const tick = Number.isFinite(p0)
    ? '<span class="del-tick" style="left:' + (p0 * 100).toFixed(1) + '%" '
      + 'title="p0 = ' + p0.toFixed(4) + ', the confidence on the intact '
      + 'picture"></span>'
    : '';

  wrap.innerHTML =
      '<div class="del-head">'
    +   '<span class="del-title">Deletion test, '
    +   (scope === 'study' ? 'across the evaluation sample'
                           : 'measured on this picture') + '</span>'
    +   '<span class="del-verdict ' + tone + '">' + verdict + '</span>'
    + '</div>'
    + bar('Targeted', tgt, 'tgt', tick)
    + bar('Random', rnd, 'rnd', tick)
    + '<div class="del-foot">'
    +   '<span class="del-diff ' + dtone + '">'
    +     (dif >= 0 ? '+' : '') + dif.toFixed(4) + '</span>'
    +   '<span class="del-foot-txt">random &minus; targeted. '
    +   'Lower targeted is better: confidence dropped faster when this '
    +   'feature\'s top areas were removed.'
    +   (Number.isFinite(p0)
        ? ' The mark is the starting confidence, ' + p0.toFixed(4) + '.'
        : '')
    +   '</span>'
    + '</div>';
  return wrap;
}


function validationBadge(kind, data, ctx){
  const el = document.createElement('div');
  el.className = 'vbadge vbadge-' + kind;
  let title = '', body = '', state = '';
  if(kind === 'accuracy'){
    if(!data || data.passed === null || data.passed === undefined) return null;
    state = data.passed ? 'pass' : 'fail';
    title = data.passed ? 'Checked: this part works as intended'
                        : 'Check did not pass';
    body = data.passed
      ? ('Before release, this was tested against ' + data.reference
         + ' to confirm it responds to what its name says. Result: '
         + Number(data.value).toFixed(2) + '. This is about the tool in general, '
         + 'not about your picture.')
      : ('Tested against ' + data.reference + ' and scored '
         + Number(data.value).toFixed(2) + ', which is not above the '
         + Number(data.chance_level).toFixed(2) + ' expected by chance. '
         + 'Treat this feature with caution. This is about the tool in general, '
         + 'not about your picture.');
  } else if(kind === 'faithful'){
    // Must reflect the recorded outcome. Rendering a pass unconditionally
    // would have claimed all eight channels passed when only one did.
    if(!data || data.passed === undefined || data.passed === null) return null;
    const pv = (data.p_value === null || data.p_value === undefined)
      ? 'not available' : Number(data.p_value).toExponential(1);
    // Which test the served file actually holds. The backend decides this from
    // the file's own recorded metric, so the wording cannot describe an Area
    // Under the Deletion Curve study as a fixed-fraction one or the reverse.
    const isAudc = data.kind === 'audc';
    const frac = (data.deleted_fraction === undefined)
      ? null : Math.round(Number(data.deleted_fraction) * 100) + '%';
    const proto = (isAudc ? 'Area Under the Deletion Curve'
                          : 'Fixed-fraction deletion test')
      + (isAudc && data.removals_per_curve
          ? ', ' + data.removals_per_curve + ' sequential removals per curve'
          : '')
      + (!isAudc && frac ? ', removing ' + frac + ' of the image once' : '')
      + (data.n_images ? ', over ' + data.n_images + ' images' : '')
      + (data.test ? ', ' + data.test : '')
      + (data.correction ? ', ' + data.correction : '')
      + '. Significance threshold after correction: '
      + (data.adjusted_alpha !== undefined
          ? Number(data.adjusted_alpha).toPrecision(3) : 'not stated')
      + '.'
      + (isAudc ? '' : ' It scores a single removed fraction, not an area '
                     + 'under a deletion curve.');
    const diff = Number(data.mean_difference);
    // A channel can clear the threshold in the WRONG direction: removing the
    // highlighted area moved the answer LESS than removing a random area. That
    // is a fail, and saying only "not more than chance" next to a small p-value
    // reads like a display error rather than the result it is.
    const inverted = !data.passed && Number.isFinite(diff) && diff < 0
      && data.adjusted_alpha !== undefined
      && Number(data.p_value) < Number(data.adjusted_alpha);
    state = data.passed ? 'pass' : 'fail';
    // The comparison SOP 2 is built on: the two curves side by side. Without
    // these numbers the badge asserts a pass and shows only a p-value, which
    // is the one thing a reader cannot check. `cmp` is empty for a
    // fixed-fraction file, which records no AUDC pair.
    const cmp = (isAudc && data.mean_audc_targeted !== undefined
                        && data.mean_audc_random !== undefined)
      ? ' Targeted deletion scored ' + f4(data.mean_audc_targeted)
        + ' against ' + f4(data.mean_audc_random) + ' for random deletion of '
        + 'the same area, a difference of '
        + (Number(data.mean_difference) >= 0 ? '+' : '')
        + f4(data.mean_difference)
        + '. The lower score is the better one here: it means confidence '
        + 'collapsed sooner when the regions this feature ranked first were '
        + 'the ones removed.'
      : '';
    if(data.passed){
      title = 'Deletion test passed: this evidence really drives the result';
      body = 'Blanking out the areas this feature highlights changed the '
           + 'result more than blanking out random areas of the same size '
           + '(p = ' + pv + ').' + cmp + ' ' + proto
           + ' This is about the tool in general, not about your picture.';
    } else if(inverted){
      title = 'Deletion test failed: removing this area mattered LESS than '
            + 'removing a random one';
      body = 'The difference cleared the threshold (p = ' + pv + ') but in the '
           + 'opposite direction: blanking the highlighted areas changed the '
           + 'result less than blanking random areas of the same size. So this '
           + 'map does not mark the regions the answer rests on.' + cmp + ' '
           + proto + ' This is about the tool in general, not about your '
           + 'picture.';
    } else {
      title = 'Deletion test failed: this evidence did not change the result '
            + 'more than chance';
      body = 'Blanking out the areas this feature highlights did not change '
           + 'the result more than blanking out random areas of the same size '
           + '(p = ' + pv + ').' + cmp + ' Treat this map as showing where the '
           + 'feature responded, not as proof that those regions decided the '
           + 'answer. ' + proto + ' This is about the tool in general, not '
           + 'about your picture.';
    }
  } else {
    if(!data) return null;
    state = data.outcome === 'asserted' ? 'pass'
          : data.outcome === 'tentative' ? 'warn' : 'fail';
    // The title has to say WHOSE picture and HOW MUCH was covered, because the
    // badge below it reports a study over hundreds of images and the two
    // routinely disagree. They are different measurements at different scopes,
    // not a contradiction, and a reader should not have to work that out.
    title = 'On your picture only: this area ' + data.label.replace(
      / on this image$/, '');
    const before = Math.round(data.confidence_before*100);
    const after = Math.round(data.confidence_after*100);
    body = 'The system covered up the single strongest area this feature '
         + 'points at, on this one picture, and looked again. Its confidence '
         + 'moved from ' + before + '% to ' + after + '%. '
         + (data.outcome === 'asserted'
             ? 'That is a large change, so this finding is stated plainly.'
             : data.outcome === 'tentative'
               ? 'That is a small change, so this finding is treated as tentative.'
               : 'That is almost no change, so nothing is claimed from it here.');
    // Say the relationship out loud when the two results point different ways.
    const st = ctx && ctx.faithfulness;
    if(st && st.passed === true && data.outcome !== 'asserted'){
      body += ' This does not contradict the deletion test below. That test '
            + 'removes all 49 areas in turn, twice over, across '
            + (st.n_images ? st.n_images + ' ' : '') + 'pictures, and asks '
            + 'whether this feature ranks them better than chance overall. '
            + 'This one removes a single area from a single picture. A '
            + 'feature that is reliable on average will still leave plenty of '
            + 'individual pictures where covering one area changes nothing, '
            + 'most obviously when its evidence is spread across the frame '
            + 'rather than sitting in one place.';
    } else if(st && st.passed === false && data.outcome === 'asserted'){
      body += ' The deletion test below did not pass for this feature. That '
            + 'test is the one that generalises: it is measured across '
            + (st.n_images ? st.n_images + ' ' : '') + 'pictures, while this '
            + 'is one area on one picture. Read the study result as the '
            + 'standing one.';
    }
  }
  // The verdict (dot + title) stays visible; the reasoning folds away.
  const d = disclose('<span class="vbadge-dot ' + state + '"></span>'
                     + '<strong>' + title + '</strong>', body);
  el.append(d);
  return el;
}

function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;',
    '>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

const REF_TEXT = {
  edge: { title: 'Sobel magnitude check',
          what: 'The edge maps are compared with a Sobel magnitude map, a '
              + 'standard edge detector run directly on the picture. A higher '
              + 'value means the edge map follows the edges the Sobel detector '
              + 'finds more closely.' },
  texture: { title: 'Local standard deviation check',
             what: 'The texture maps are compared with a local standard '
                 + 'deviation map, which measures how much the brightness '
                 + 'varies in each small area. A higher value means the texture '
                 + 'map follows that variation more closely.' }
};
const BRANCH_NAME = { spatial: 'Spatial branch', frequency: 'Frequency branch' };

/* The edge (Sobel magnitude) or texture (local standard deviation) check, once
 * per main panel, as a dropdown. The heading carries this picture's values so
 * they are readable without opening it; the explanation and the validation
 * medians sit inside. The subpanels no longer repeat it. */
function referenceInfo(info){
  if(!info || !REF_TEXT[info.kind]) return null;
  const t = REF_TEXT[info.kind];
  const here = info.this_picture || {};
  const head = ['spatial', 'frequency'].filter(d => here[d]).map(d => {
    const st = here[d].level === 'strong' ? 'pass'
             : here[d].level === 'partial' ? 'warn' : 'fail';
    return '<span class="ref-chip"><span class="vbadge-dot ' + st + '"></span>'
      + BRANCH_NAME[d] + ' ρ = ' + Number(here[d].rho).toFixed(2) + '</span>';
  }).join('');
  const rows = ['spatial', 'frequency'].map(d => {
    const h = here[d];
    const typ = (info.typical || {})[d];
    if(!h && typ === undefined) return '';
    const st = !h ? 'idle' : h.level === 'strong' ? 'pass'
             : h.level === 'partial' ? 'warn' : 'fail';
    return '<div class="ref-row">'
      + '<span class="vbadge-dot ' + st + '"></span>'
      + '<span class="ref-branch">' + BRANCH_NAME[d] + '</span>'
      + '<span class="ref-val">' + (h ? 'ρ = ' + Number(h.rho).toFixed(2)
                                        + ' on this picture' : 'not measured')
      + (typ !== undefined ? '<small>validation median ' + Number(typ).toFixed(2)
                             + '</small>' : '') + '</span></div>';
  }).join('');
  const body = document.createElement('div');
  body.innerHTML = '<p class="ref-what">' + t.what + ' Measured as a Spearman rank '
    + 'correlation over the 49 areas of the picture. Green: ρ is 0.50 or more and '
    + 'significant (p < 0.05). Amber: significant but below 0.50. Red: not '
    + 'significant.'
    + (info.typical_n && Object.keys(info.typical || {}).length
        ? ' The validation median is taken over ' + info.typical_n
          + ' validation pictures.' : '') + '</p>'
    + rows;
  const box = document.createElement('div');
  box.className = 'ref-info';
  box.append(disclose('<span class="ref-title">' + t.title + '</span>'
    + '<span class="ref-chips">' + head + '</span>', body, 'ref-disc'));
  return box;
}

const DIST_TEXT = {
  concentrated: 'The evidence is concentrated in specific regions.',
  distributed: 'The evidence is spread across the image.'
};
/* The entropy reading of one map: the value first, then how the evidence is
 * distributed. The distribution label comes from the implemented rule (this
 * channel's entropy against its median over the validation pictures) and says
 * nothing about which class the evidence points to. */
function concLine(c, entropy){
  const wrap = document.createElement('div');
  wrap.className = 'conc-line';
  const e = (entropy !== undefined && entropy !== null) ? entropy
          : (c && c.entropy !== undefined ? c.entropy : null);
  if(e === null || e === undefined) return wrap;
  const val = '<span class="conc-val">Entropy Value: ' + Number(e).toFixed(2) + '</span>';
  if(!c || !c.flag){
    wrap.append(disclose(val, 'Shannon entropy of this map over its 49 areas '
      + '(0 to 3.89). No validation median is available, so it is not described '
      + 'as concentrated or spread.', 'conc-disc'));
    return wrap;
  }
  wrap.append(disclose(
    val + '<span class="conc-flag ' + c.flag + '">' + DIST_TEXT[c.flag] + '</span>',
    'How evenly this map\'s evidence is spread over its 49 areas, from 0 (all in '
      + 'one area) to 3.89 (perfectly even). It is described as concentrated when '
      + 'it is below this feature\'s median over the validation pictures ('
      + (c.entropy_threshold !== null && c.entropy_threshold !== undefined
          ? Number(c.entropy_threshold).toFixed(2) : '-')
      + '), and as spread otherwise. The heatmap is rescaled for every picture so '
      + 'its strongest area is always the warmest, so a map described as spread '
      + 'can still show warm areas.',
    'conc-disc'));
  return wrap;
}

function mapCard(domain, data, opts){
  opts = opts || {};
  const fig = document.createElement('figure');
  fig.className = 'map-pane' + (opts.combined ? ' combined' : '');
  const img = document.createElement('img');
  img.src = normalize(data.map);
  img.alt = DOMAIN_TITLE[domain] || domain;
  const cap = document.createElement('figcaption');
  if(data.what_it_looks_at){
    cap.append(disclose('<span class="pane-title">'
      + (DOMAIN_TITLE[domain] || domain) + '</span>',
      data.what_it_looks_at, 'pane-disc'));
  } else {
    cap.innerHTML = '<span class="pane-title">'
      + (DOMAIN_TITLE[domain] || domain) + '</span>';
  }
  fig.append(img, cap);
  if(data.display_note){
    const dn = document.createElement('p');
    dn.className = 'pane-display-note';
    dn.textContent = data.display_note;
    fig.append(dn);
  }
  // The Combined panel shows the agreement of the two branches, with what it
  // does and does not mean, before anything else.
  if(opts.combined && data.agreement !== null && data.agreement !== undefined){
    const ag = document.createElement('div');
    ag.className = 'agree-box';
    ag.innerHTML = '<div class="agree-val">Agreement Value: '
      + Number(data.agreement).toFixed(2) + '</div>'
      + (data.agreement_note ? '<p class="agree-text">'
          + escapeHtml(data.agreement_note) + '</p>' : '');
    fig.append(ag);
  }
  fig.append(concLine(data.concentration, data.entropy));
  if(data.interpretation){
    const i = document.createElement('p');
    i.className = 'pane-interp';
    i.textContent = data.interpretation;
    fig.append(i);
  }
  // The deletion comparison comes FIRST and in full, because it is what SOP 3
  // and SOP 4 are about. The per-picture measurement leads where one was made,
  // since it is about the image on screen; the study result follows it.
  const dImg = deletionPanel(data.image_deletion, 'image');
  if(dImg) fig.append(dImg);
  else if(!opts.combined && (del.pending || del.error)){
    // The classification is already on screen; this card's own deletion
    // result is still being measured, or could not be.
    const w = document.createElement('div');
    w.className = 'del-panel del-wait' + (del.error ? ' err' : '');
    w.innerHTML = '<div class="del-head"><span class="del-title">Deletion '
      + 'test, measured on this picture</span>'
      + '<span class="del-verdict neu">' + (del.error ? 'not measured'
                                                      : 'measuring') + '</span></div>'
      + '<div class="del-wait-txt">' + (del.error
          ? 'Could not run it: ' + escapeHtml(del.error)
          : '<span class="mini-spin"></span>Working on it. The values will '
            + 'appear here when done.') + '</div>';
    fig.append(w);
  }
  // The evaluation-sample result is not shown by default: it sits behind its
  // own heading and one click opens it.
  const dStudy = deletionPanel(data.faithfulness, 'study');
  if(dStudy) fig.append(disclose(
    '<strong>Deletion test, across the evaluation sample</strong>',
    dStudy, 'study-disc'));

  // The Sobel / local standard deviation checks are shown once, in the main
  // panel (referenceInfo), not repeated in every subpanel.

  const badges = document.createElement('div');
  badges.className = 'vbadges';
  if(SHOW_SELF_CHECK){
    const sv = validationBadge('self', data.self_verification,
                               { faithfulness: data.faithfulness });
    if(sv) badges.append(sv);
  }
  if(SHOW_STUDY_BADGE && data.faithfulness){
    const f = validationBadge('faithful', data.faithfulness);
    if(f) badges.append(f);
  }
  if(badges.children.length) fig.append(badges);
  // A map with no deletion channel of its own says so, rather than showing
  // nothing where the other cards show a result.
  if(data.no_faithfulness){
    const n = document.createElement('p');
    n.className = 'pane-nofaith';
    n.textContent = data.no_faithfulness;
    fig.append(n);
  }
  return fig;
}

function renderIdentifier(name, v){
  const card = document.createElement('div');
  card.className = 'ident-card';

  const h = document.createElement('h4');
  h.className = 'ident-title';
  h.textContent = FEATURE_TITLE[name] || name;
  card.append(h);

  if(v.why_not_compared){
    const w = document.createElement('p');
    w.className = 'ident-why-not';
    w.textContent = v.why_not_compared;
    card.append(w);
  }

  // One page per view, then a side-by-side page last. Every reading here was
  // already computed and is still all present; paging only decides how much of
  // it arrives at once, so a reader takes in one heatmap before the next.
  //
  // Which pages exist is driven by the response, not assumed. Image structural
  // consistency has no cross-domain view, and spectral patterns has neither a
  // pixel-domain view nor a cross-domain one, so those identifiers simply get
  // fewer pages rather than empty ones.
  const build = () => {
    const c = [];
    if(v.spatial)   c.push(['spatial',   mapCard('spatial', v.spatial)]);
    if(v.frequency) c.push(['frequency', mapCard('frequency', v.frequency)]);
    if(v.cross)     c.push(['cross',     mapCard('cross', v.cross, {combined:true})]);
    if(v.fusion)    c.push(['fusion',    mapCard('fusion', v.fusion)]);
    return c;
  };
  const paneGrid = (nodes) => {
    const d = document.createElement('div');
    d.className = 'ident-panes cols-' + nodes.length
      + (nodes.length < 3 ? ' centred' : '');
    nodes.forEach(n => d.append(n));
    return d;
  };

  const TAB = { spatial:'Spatial', frequency:'Frequency', cross:'Combined', fusion:'Combined', all:'Side by Side' };
  const pages = build().map(([k, node]) => ({
    key: k, label: DOMAIN_TITLE[k] || k, node: paneGrid([node])
  }));
  if(pages.length > 1){
    const all = build().map(([, node]) => node);
    pages.push({ key: 'all', label: 'All ' + all.length + ' side by side',
                 node: paneGrid(all) });
  }

  if(pages.length){
    const pager = document.createElement('div');
    pager.className = 'ident-pager';

    const lbl = document.createElement('div');
    lbl.className = 'pg-label';

    // Arrows flank the panel rather than sitting above it, so the control is
    // next to the thing it moves.
    const row = document.createElement('div');
    row.className = 'pager-row';
    const mkBtn = (glyph, label) => {
      const b = document.createElement('button');
      b.className = 'pg-btn'; b.type = 'button';
      b.textContent = glyph; b.setAttribute('aria-label', label);
      return b;
    };
    const prev = mkBtn('‹', 'Previous view');
    const next = mkBtn('›', 'Next view');

    // A sliding track: every page stays laid out side by side at full width and
    // the track is translated, which is what gives the movement a direction
    // instead of one panel blinking out and another blinking in.
    const viewport = document.createElement('div');
    viewport.className = 'pager-viewport';
    const track = document.createElement('div');
    track.className = 'pager-track';
    pages.forEach(pg => {
      const slot = document.createElement('div');
      slot.className = 'pager-slot';
      slot.append(pg.node);
      pg.slot = slot;
      track.append(slot);
    });
    viewport.append(track);
    row.append(prev, viewport, next);
    // Tabs name every view, so a reader can jump straight to one.
    const tabs = document.createElement('div');
    tabs.className = 'pg-tabs';
    tabs.setAttribute('role', 'tablist');
    pages.forEach((pg, k) => {
      const t = document.createElement('button');
      t.type = 'button'; t.className = 'pg-tab'; t.setAttribute('role', 'tab');
      t.textContent = TAB[pg.key] || pg.label;
      t.addEventListener('click', () => show(k));
      pg.tab = t;
      tabs.append(t);
    });
    if(pages.length > 1) pager.append(tabs);
    pager.append(lbl, row);

    let idx = 0;
    // The pages differ in height, so the viewport is sized to the visible one
    // and animates with it. Left to the tallest page it would leave a tall gap
    // under the single-map views.
    const fit = () => {
      const h = pages[idx].slot.firstElementChild.offsetHeight;
      if(h) viewport.style.height = h + 'px';
    };
    const show = (i) => {
      idx = (i + pages.length) % pages.length;
      track.style.transform = 'translateX(' + (-idx * 100) + '%)';
      pages.forEach((pg, k) => {
        // Off-screen pages stay visible so the slide is watchable, but they
        // must not be tabbable or announced. `inert` does both without
        // touching how they render.
        const off = k !== idx;
        pg.slot.classList.toggle('active', !off);
        if('inert' in pg.slot) pg.slot.inert = off;
        pg.slot.setAttribute('aria-hidden', off ? 'true' : 'false');
        if(pg.tab){ pg.tab.classList.toggle('active', !off);
                    pg.tab.setAttribute('aria-selected', String(!off)); }
      });
      lbl.textContent = pages.length > 1
        ? pages[idx].label + ' (' + (idx + 1) + ' of ' + pages.length + ')'
        : pages[idx].label;
      fit();
    };
    prev.addEventListener('click', () => show(idx - 1));
    next.addEventListener('click', () => show(idx + 1));

    // Heatmaps arrive as data URIs that may not have decoded yet, so the first
    // measurement can be short. Re-measure when the content settles.
    if(window.ResizeObserver){
      const ro = new ResizeObserver(() => fit());
      pages.forEach(pg => ro.observe(pg.slot.firstElementChild));
    }
    track.querySelectorAll('img').forEach(im => {
      im.addEventListener('load', fit);
    });

    show(0);
    // A single view has nothing to page between.
    if(pages.length === 1){
      prev.style.visibility = 'hidden';
      next.style.visibility = 'hidden';
    }

    card.append(pager);
  }

  // No "strengthens / neutral / set aside" chip: the agreement index and the
  // entropy flag are descriptive and the decision does not read either. The
  // agreement value is in the Combined panel and in the closing statement.

  // Edges and texture: what their maps are checked against, stated at the
  // identifier level, with this picture's value for each branch.
  const ri = referenceInfo(v.reference_info);
  if(ri) card.append(ri);
  else {
    const ia = validationBadge('accuracy', v.identifier_accuracy);
    if(ia){ const b = document.createElement('div'); b.className='vbadges wide'; b.append(ia); card.append(b); }
  }

  if(v.text){
    const p2 = document.createElement('div');
    p2.className = 'ident-why';
    p2.innerHTML = '<span class="why-label">What this shows</span>'
      + '<span class="why-text">' + highlightWhy(v.text) + '</span>';
    card.append(p2);
  }
  return card;
}

/* The panel statement, with its key phrases marked so the reader catches the
 * point at a glance. The marks follow the statement's own neutral wording
 * (FORENSIC_TEXT_REFERENCE.md): where the evidence sat in bold, and how the
 * branches leaned in a soft highlight. Nothing is coloured as supporting a
 * class. */
function highlightWhy(text){
  let h = escapeHtml(text);
  const mark = (re, cls) => { h = h.replace(re, m => '<mark class="' + cls + '">' + m + '</mark>'); };
  mark(/leaned in different directions/gi, 'hl-split');
  mark(/leaned the other way from the final result/gi, 'hl-other');
  mark(/leaned the same way as the final result/gi, 'hl-same');
  h = h.replace(/(mostly the same (?:edges|textured areas)|only partly the same (?:edges|textured areas)|marked different areas|concentrated in specific regions|spread across the image|within the human-made training range|faster than most human-made training pictures|slower than most human-made training pictures)/gi,
                '<strong>$1</strong>');
  return h;
}

function renderGate(result){
  const b = result.branch_scores || {};
  const set = (el, k) => { el.textContent = b[k] ? b[k].statement : 'not yet run'; };
  set(brSpatial, 'spatial'); set(brFrequency, 'frequency'); set(brFusion, 'fusion');

  const g = result.gate_weights;
  if(!g){ gateBox.hidden = true; return; }
  gateBox.hidden = false;
  // The classification and confidence are the main output above; not repeated.
  gateVerdict.textContent = '';
  gateVerdict.hidden = true;
  gateAgree.textContent = result.branches_agreed
    ? 'All three branches reached the same conclusion.'
    : 'The three branches did not all agree.';
  gateAgree.className = 'gate-agree ' + (result.branches_agreed ? 'pos' : 'warn');
  // No sentence about which analysis was trusted more: only the weights.
  gateStory.textContent = '';
  gateStory.hidden = true;

  const NAMES = {spatial:'Spatial branch', frequency:'Frequency analysis',
                 fusion:'Combined analysis'};
  gateBars.innerHTML = '';
  ['spatial','frequency','fusion'].forEach(k => {
    if(g[k] === undefined) return;
    const row = document.createElement('div');
    row.className = 'gbar-row';
    row.innerHTML = '<span class="gbar-name">' + NAMES[k] + '</span>'
      + '<span class="gbar-track"><span class="gbar-fill" style="width:'
      + (g[k]*100).toFixed(1) + '%"></span></span>'
      + '<span class="gbar-val">' + fmtPct(g[k]) + '</span>';
    gateBars.append(row);
  });
}

function renderDetails(result){
  // Everything numeric that does not belong on a card. Agreement appears here
  // only for the identifiers the architecture actually compares across
  // domains, which is edges and texture; structural consistency and spectral
  // naturalness have no agreement value to report because none is computed.
  // Entropy is shown beside the clustering figure it is derived from, because
  // entropy is the quantity the methodology names.
  const rows = [];
  Object.keys(result.identifiers || {}).forEach(n => {
    const v = result.identifiers[n];
    // Only for identifiers the architecture actually compares. A pre-revision
    // checkpoint still computes a structure agreement internally, and printing
    // it here would put a number in the raw-values table for the one feature
    // whose panel says it is not compared.
    if(v.show_agreement && v.agreement !== null && v.agreement !== undefined){
      rows.push([ (FEATURE_TITLE[n]||n) + ': Agreement Value (correlation, -1 to 1)',
                  Number(v.agreement).toFixed(3) ]);
    }
    if(v.neighbour_similarity){
      Object.entries(v.neighbour_similarity).forEach(([d, m]) => rows.push([
        (FEATURE_TITLE[n]||n) + ', ' + (DOMAIN_TITLE[d]||d)
          + ': average neighbour similarity (-1 to 1)', Number(m).toFixed(3) ]));
    }
    if(v.decay_slope !== undefined && v.decay_slope !== null){
      const ref = v.spectral_reference;
      rows.push([ 'Spectral patterns: decay slope'
        + (ref && ref.p05 !== undefined ? ' (human-made training pictures, 5th to 95th '
           + 'percentile: ' + Number(ref.p05).toFixed(2) + ' to '
           + Number(ref.p95).toFixed(2) + ')' : ''), Number(v.decay_slope).toFixed(3) ]);
    }
    ['spatial','frequency','cross'].forEach(d => {
      if(v[d] && v[d].concentration){
        rows.push([ (FEATURE_TITLE[n]||n) + ', ' + (DOMAIN_TITLE[d]||d)
                    + ': how clustered the evidence was',
                    Number(v[d].concentration.value).toFixed(3) ]);
        const e = v[d].entropy;
        if(e !== null && e !== undefined){
          rows.push([ (FEATURE_TITLE[n]||n) + ', ' + (DOMAIN_TITLE[d]||d)
                      + ': evidence spread (Shannon entropy)',
                      Number(e).toFixed(3) ]);
        }
      }
    });
  });
  detailBody.innerHTML = rows.length
    ? '<table class="detail-table">' + rows.map(r =>
        '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>').join('') + '</table>'
      + '<p class="detail-note">These are the raw values behind the panels above. '
      + 'They are shown for completeness and are not needed to read the result.</p>'
    : '';
  detailBlock.hidden = !rows.length;
}

function renderForensicPanel(result){
  const ids = result.identifiers;
  if(!ids){ forensicSection.hidden = true; return; }
  forensicSection.hidden = false;
  renderGate(result);
  identifierList.innerHTML = '';
  ['edge','texture','structure','spectral'].forEach(n => {
    if(ids[n]) identifierList.append(renderIdentifier(n, ids[n]));
  });
  // The fusion block's own activation is the EIGHTH evidence channel. It is
  // tested for faithfulness like the other seven and it is the one that most
  // consistently passes, and it had no card on this page at all -- so the
  // channel with the strongest deletion result was the one a reader could not
  // see. It has no spatial/frequency pair, because it is the merged reading
  // rather than either domain, so it gets a single pane.
  if(result.fusion_channel){
    identifierList.append(renderIdentifier('fusion', {
      name: 'fusion',
      has_cross_domain: false, agreement: null, show_agreement: false,
      fusion: result.fusion_channel,
      text: result.fusion_channel.text
    }));
  }
  fillReading(assemblyText, result.assembly || '');
  renderDetails(result);
}

// --- top-level view selector ----------------------------------------------
function applyView(){
  const v = viewSelect.value;
  if(v === 'original' || !lastResult){
    imgHeatmap.style.display = 'none';
    imgOriginal.style.display = imgOriginal.src ? 'block' : 'none';
    viewCaption.hidden = true;
    stagePh.style.display = imgOriginal.src ? 'none' : 'block';
    return;
  }
  const view = (lastResult.views || {})[v];
  if(!view){ viewCaption.hidden = true; return; }
  imgHeatmap.src = normalize(view.map);
  imgHeatmap.style.display = 'block';
  imgOriginal.style.display = 'none';
  stagePh.style.display = 'none';
  viewCaption.hidden = false;
  viewCaption.className = 'view-caption' + (view.is_summary ? ' summary' : '');
  viewCaption.innerHTML =
    (view.is_summary ? '<span class="summary-tag">Summary view</span>' : '')
    + '<strong>' + view.label + '</strong> Covers ' + view.covers + '. '
    + view.rule;
}

/* Put a finished per-picture deletion result onto the cards it belongs to,
 * the same way the server does when it measures everything in one call. */
function mergeDeletion(result, idel){
  result.image_deletion = idel;
  Object.entries((idel && idel.channels) || {}).forEach(([chan, res]) => {
    let tgt = null;
    if(chan === 'spectral') tgt = result.identifiers?.spectral?.frequency;
    else if(chan === 'fusion') tgt = result.fusion_channel;
    else {
      const i = chan.indexOf('_');
      tgt = result.identifiers?.[chan.slice(0, i)]?.[chan.slice(i + 1)];
    }
    if(tgt) tgt.image_deletion = res;
  });
}

function delStatus(){
  const el = $('del-status');
  if(!el) return;
  if(del.pending){
    const s = Math.round((Date.now() - del.started) / 1000);
    el.hidden = false;
    el.className = 'del-status';
    el.innerHTML = '<span class="mini-spin"></span>Explanation check running on '
      + 'this picture, ' + s + ' s so far.';
  } else if(del.error){
    el.hidden = false;
    el.className = 'del-status err';
    el.textContent = 'Explanation check could not run: ' + del.error;
  } else {
    el.hidden = true;
  }
}

/* Measure the deletion test for the picture on screen and fill it into the
 * result already shown. Nothing else on the page waits for it. */
async function runDeletion(src, result){
  if(!src || !result || !result.identifiers) return;
  const token = ++del.token;
  del.pending = true; del.error = ''; del.started = Date.now();
  clearInterval(del.timer);
  del.timer = setInterval(delStatus, 1000);
  delStatus();
  renderForensicPanel(result);
  try{
    const resp = await fetch(`${BACKEND}/deletion`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ image: await artifyadAsData(src), mode: 'full' })
    });
    if(!resp.ok) throw new Error((await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
    const r = await resp.json();
    if(token !== del.token) return;          // a newer picture took over
    mergeDeletion(result, r.image_deletion);
    del.pending = false;
    saveLast(src, result);
  }catch(e){
    if(token !== del.token) return;
    del.pending = false;
    del.error = e.message || String(e);
  }finally{
    if(token === del.token){
      clearInterval(del.timer);
      delStatus();
      if(lastResult === result) renderForensicPanel(result);
    }
  }
}

/* Called whenever a result is shown: if it has no per-picture deletion yet,
 * and the option is on, start one. Covers results that came from the popup
 * or the on-page overlay, which only classify. */
function ensureDeletion(src, result){
  if(!delOn() || !result || result.image_deletion) return;
  if(del.pending && del.for === result._rid) return;
  del.for = result._rid;
  runDeletion(src, result);
}

function stampResult(result){
  if(result && !result._rid){
    result._rid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  return result;
}

async function analyze(src){
  const id = ++runId;
  $('btn-remove').hidden = false;
  setPending();
  del.token++; del.pending = false; del.error = ''; clearInterval(del.timer);
  delStatus();
  imgOriginal.src = normalize(src); imgOriginal.style.display='block';
  imgHeatmap.src=''; imgHeatmap.style.display='none'; stagePh.style.display='none'; stageSpin.classList.add('active');
  stageNote.hidden = false;
  stageNote.textContent = 'Classifying…';
  setLoading(true);
  let result = null;
  try{
    // Classification first, with no deletion, so the answer and the heatmaps
    // are on screen in about a second. The deletion test follows on its own.
    const resp = await fetch(`${BACKEND}/detect`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ image: await artifyadAsData(imgOriginal.src), overlay: true, deletion: 'off' })
    });
    if(!resp.ok) throw new Error((await resp.text().catch(()=>'')) || `HTTP ${resp.status}`);
    result = stampResult(await resp.json());
    if(id !== runId) return;
    renderResult(result);
    saveLast(imgOriginal.src, result);
  }catch(e){
    if(id !== runId) return;
    badge.textContent = 'Error'; badge.className = 'verdict-badge err';
    procTime.textContent = e.message;
  }finally{
    if(id === runId) setLoading(false);
    stageNote.hidden = true;
    stageSpin.classList.remove('active');
  }
  if(result) ensureDeletion(imgOriginal.src, result);
}

// ── interactions ──────────────────────────────────────────────
btnUpload.addEventListener('click', () => {
  if(needUploadNotice()){ pendingUpload = true; showUploadNotice(); return; }
  fileInput.click();
});
btnOverlay.addEventListener('click', () => sendMessage({ action:'open_overlay' }));
$('report-link').addEventListener('click', () => openTab(REPORT_URL));
btnExport.addEventListener('click', () => window.print());

/* The measured-performance panel is closed until the rule above it is clicked. */
$('perf-toggle').addEventListener('click', () => {
  const box = $('perf-panel'), t = $('perf-toggle');
  box.hidden = !box.hidden;
  t.setAttribute('aria-expanded', String(!box.hidden));
  t.setAttribute('aria-label',
    box.hidden ? 'Show measured performance' : 'Hide measured performance');
});

fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => analyze(ev.target.result);
  reader.readAsDataURL(file);
});

/* Remove: back to the empty drop box. The stored picture goes too, so the
 * popup and overlay do not bring it back. */
function clearPicture(){
  runId++;
  del.token++; del.pending = false; del.error = ''; clearInterval(del.timer);
  delStatus();
  lastResult = null;
  imgOriginal.removeAttribute('src'); imgOriginal.style.display = 'none';
  imgHeatmap.removeAttribute('src');  imgHeatmap.style.display = 'none';
  stagePh.style.display = ''; stageSpin.classList.remove('active'); stageNote.hidden = true;
  viewSelect.value = 'original';
  showResults(false);
  setLoading(false);
  confPct.textContent = '-'; confBar.style.width = '0%'; procTime.textContent = '-';
  summaryText.textContent = 'Analyse a picture to see a summary here.';
  summaryFull.hidden = true; summaryMore.hidden = true;
  forensicSection.hidden = true;
  $('btn-remove').hidden = true;
  try { if(hasChrome && chrome.storage) chrome.storage.session.remove(['lastImage', 'lastResult']); } catch(e){}
}
$('btn-remove').addEventListener('click', (e) => { e.stopPropagation(); clearPicture(); });

// an empty stage is the drop box: clicking it opens the picker
stage.addEventListener('click', () => {
  if(imgOriginal.getAttribute('src')) return;
  btnUpload.click();
});

// drag-drop onto the stage
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.style.outline='2px dashed var(--accent)'; });
stage.addEventListener('dragleave', () => stage.style.outline='none');
stage.addEventListener('drop', (e) => {
  e.preventDefault(); stage.style.outline='none';
  const file = e.dataTransfer?.files?.[0];
  if(file){ const r=new FileReader(); r.onload=(ev)=>analyze(ev.target.result); r.readAsDataURL(file); return; }
  const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
  if(url) analyze(url);
});

// ── restore last state + live sync with popup/overlay ─────────
// Opening the dashboard on a result that has no per-picture deletion yet (it
// came from the popup or the overlay, which only classify) starts one.
store.get(['lastImage','lastResult'], ({lastImage,lastResult}) => {
  if(lastImage){ imgOriginal.src = normalize(lastImage); imgOriginal.style.display='block'; stagePh.style.display='none'; $('btn-remove').hidden = false; }
  if(lastResult){
    stampResult(lastResult);
    renderResult(lastResult);
    if(lastImage) ensureDeletion(normalize(lastImage), lastResult);
  } else if(lastImage){
    // Only the picture was kept (the result did not fit in session storage),
    // so classify it again here.
    analyze(normalize(lastImage));
  }
});
store.onChanged((changes, area) => {
  if(area!=='session') return;
  if(changes.lastImage?.newValue){ imgOriginal.src = normalize(changes.lastImage.newValue); imgOriginal.style.display='block'; stagePh.style.display='none'; }
  const nv = changes.lastResult?.newValue;
  if(!nv) return;
  // This page's own write-back (the deletion filling in) is already on screen.
  if(lastResult && nv._rid && nv._rid === lastResult._rid) return;
  stampResult(nv);
  renderResult(nv);
  ensureDeletion(imgOriginal.src, nv);
});

// ── feedback form ─────────────────────────────────────────────
const fbForm = $('fb-form'), fbStatus = $('fb-status');
fbForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = $('fb-type').value, email = $('fb-email').value, message = $('fb-msg').value.trim();
  if(!type || !message){ fbStatus.textContent='Please fill out the required fields.'; fbStatus.className='fb-status err'; return; }
  fbStatus.textContent='Submitting…'; fbStatus.className='fb-status';
  try{
    const r = await fetch(`${BACKEND}/feedback`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ type, email: email||null, message })
    });
    if(!r.ok) throw new Error(`HTTP ${r.status}`);
    fbStatus.textContent='✓ Thank you! Your feedback was submitted.'; fbStatus.className='fb-status ok';
    fbForm.reset();
    setTimeout(()=> fbStatus.textContent='', 5000);
  }catch(err){
    fbStatus.textContent='✗ Failed to submit feedback. Please try again.'; fbStatus.className='fb-status err';
  }
});

// --------------------------------------------------------------- modals
// Two separate consents, deliberately never shown together.
//
//   1. Terms, on load, blocking. The page behind cannot be scrolled, clicked
//      or tabbed into until the user decides.
//   2. The one-time analysis notice, shown only when a file is first chosen
//      from this computer. It is a different promise about a different thing,
//      so stacking it behind the terms would make both easy to dismiss unread.
const TERMS_KEY = 'artifyad_terms_accepted';
const UPLOAD_KEY = 'artifyad_upload_notice_seen';
const termsModal = $('terms-modal'), uploadModal = $('upload-modal');
let pendingUpload = false;

function lockPage(on){
  document.body.classList.toggle('modal-open', on);
  // Keep focus inside the dialog: without this, tabbing reaches the dashboard
  // behind the backdrop, which is exactly what a blocking overlay must prevent.
  document.querySelectorAll('main, header').forEach(el => {
    if(on) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  });
}

function showTerms(){ termsModal.hidden = false; lockPage(true);
  setTimeout(() => $('terms-accept').focus(), 50); }
function hideTerms(){ termsModal.hidden = true; lockPage(false); }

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
  hideTerms();
});
$('terms-decline').addEventListener('click', () => {
  // Closing a tab the script did not open is blocked by browsers, so fall back
  // to a plain page that cannot be used rather than pretending it closed.
  window.close();
  document.body.innerHTML =
    '<div class="closed-note">ArtifyAD is closed. You can close this tab.</div>';
});

function needUploadNotice(){
  try { return !sessionStorage.getItem(UPLOAD_KEY); } catch(e){ return true; }
}
function showUploadNotice(){
  uploadModal.hidden = false; lockPage(true);
  setTimeout(() => $('upload-continue').focus(), 50);
}
function hideUploadNotice(){ uploadModal.hidden = true; lockPage(false); }

$('upload-continue').addEventListener('click', () => {
  try { sessionStorage.setItem(UPLOAD_KEY, '1'); } catch(e){}
  hideUploadNotice();
  if(pendingUpload){ pendingUpload = false; fileInput.click(); }
});
$('upload-cancel').addEventListener('click', () => {
  pendingUpload = false; hideUploadNotice();
});

document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && !uploadModal.hidden){ pendingUpload = false; hideUploadNotice(); }
});

viewSelect.addEventListener('change', applyView);
// Turning the deletion option on after a result is shown measures it then.
$('opt-deletion')?.addEventListener('change', () => {
  if(delOn() && lastResult && imgOriginal.src) ensureDeletion(imgOriginal.src, lastResult);
});

if(!termsAccepted()) showTerms();
