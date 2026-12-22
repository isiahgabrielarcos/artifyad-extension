/* System page.
 *
 * Two things live here.
 *
 * 1. The SOP panel, which reads /metrics off the detection server. Every
 *    number shown is one the evaluation or the deletion study recorded; none
 *    is computed in the page and none is written into it.
 *
 * 2. The architecture explorer. Clicking a block shows what THAT block
 *    produced for the picture most recently analysed on the Home page, taken
 *    from the stored /detect response. A block whose output the response does
 *    not carry says so rather than showing a neighbouring block's picture.
 *
 * The block-to-output mapping below is taken from the implementation, not
 * guessed. In src/models.py, SpatialBranch.forward caches block1, block2 and
 * block4, and spatial_identifier_maps in src/artifyad.py derives edges from
 * block1, texture from block2 and structure from block4. FIGFE.forward
 * returns the edge map from the DWT pathway, the spectral and texture maps
 * from the FFT pathway, and the structure map from the DCT pathway.
 */

const BACKEND_URL = ARTIFYAD_SERVER;
const $ = (id) => document.getElementById(id);

function normalize(v){
  if(!v) return '';
  if(v.startsWith('data:')||v.startsWith('http://')||v.startsWith('https://')) return v;
  if(v.startsWith('/9j/')||v.startsWith('iVBOR')||v.startsWith('R0lGOD')) return 'data:image/png;base64,'+v;
  return v;
}
const pct = (v) => (v === null || v === undefined || isNaN(v))
  ? '-' : (Number(v)*100).toFixed(2) + '%';
const f4 = (v) => (v === null || v === undefined || isNaN(v))
  ? '-' : Number(v).toFixed(4);

/* ===================================================================== SOP */

function sop1Table(split){
  const named = [['Accuracy','accuracy'],['Precision','precision'],['Recall','recall']];
  const diag  = [['F1','f1'],['AUC-ROC','auc']];
  let rows = '';
  named.forEach(([lbl,k]) => {
    rows += '<tr><td>'+lbl+'</td><td class="named">'+pct(split[k])+'</td></tr>';
  });
  diag.forEach(([lbl,k]) => {
    rows += '<tr><td>'+lbl+' <span class="muted">(diagnostic)</span></td>'
          + '<td class="diag">'+pct(split[k])+'</td></tr>';
  });
  return '<table class="sop-table"><thead><tr><th>Metric</th><th>Value</th>'
       + '</tr></thead><tbody>'+rows+'</tbody></table>';
}

function renderSop1(sop1){
  const box = $('sop1-body');
  if(!sop1 || !sop1.splits){ box.innerHTML = '<p class="muted">No evaluation on file for this checkpoint.</p>'; return; }
  let html = '';
  let anyRobust = false;
  // Standard first, then the robustness condition, which the methodology asks
  // for on both evaluation sets. A run that has not been evaluated under it
  // simply has no robust split and nothing is shown for it.
  ['seen_test','unseen','seen_test_robust','unseen_robust'].forEach(k => {
    const s = sop1.splits[k];
    if(!s) return;
    if(s.condition === 'robust') anyRobust = true;
    html += '<div class="sop-split">' + s.label
          + ' <span class="muted">(n = ' + s.n + ')</span></div>'
          + sop1Table(s);
  });
  html += '<p class="sop-legend">Accuracy, precision and recall are the three '
        + 'metrics the Statement of the Problem names. F1 and AUC-ROC are shown '
        + 'beside them as diagnostics, with no hypothesis and no inferential '
        + 'test, not as replacements.</p>';
  if(anyRobust){
    html += '<p class="sop-legend">The transformed-input rows are the same '
          + 'images under the robustness condition: random flip, rotation, '
          + 'crop and downscale, applied at matched levels to both classes. '
          + 'Each pair is scored on the same pictures, so the difference '
          + 'between a row and its transformed counterpart is degradation '
          + 'rather than a different sample.</p>';
  } else {
    html += '<p class="sop-legend muted">No robustness evaluation on file for '
          + 'this checkpoint. Re-run training with --robustness, or score it '
          + 'with tools/evaluate.py --condition both.</p>';
  }
  html += '<p class="sop-legend muted">Whether the difference between this '
        + 'system and each baseline is significant is not decided here. That '
        + 'is Cochran’s Q with a McNemar post-hoc and a paired bootstrap '
        + 'for precision, over all four systems at once: tools/sop1_stats.py.</p>';
  box.innerHTML = html;
}

function renderSop2(sop2){
  const box = $('sop2-body');
  if(!sop2){ box.innerHTML = '<p class="muted">Not available.</p>'; return; }
  const a = sop2.audc;
  if(!a){
    // The honest state: the question asks for AUDC and no AUDC study exists
    // for this checkpoint yet. Showing the fixed-fraction numbers under an
    // AUDC heading would answer a different question than the one asked.
    let h = '<div class="sop-warn"><strong>No Area Under the Deletion Curve '
          + 'result yet for this checkpoint.</strong><br>' + (sop2.note || '')
          + '</div>';
    const f = sop2.fixed_fraction_deletion;
    if(f && f.channels){
      const pass = Object.values(f.channels).filter(c => c.passed).length;
      h += '<p class="sop-legend">A different test has been run: a '
         + 'fixed-fraction deletion removing '
         + Math.round((f.deleted_fraction||0)*100) + '% of the image once, over '
         + f.n_images + ' images, ' + pass + ' of '
         + Object.keys(f.channels).length + ' channels significant. It is '
         + 'reported on the Home page beside each heatmap. It is not the '
         + 'quantity Specific Problem 2 asks for.</p>';
    }
    box.innerHTML = h;
    return;
  }
  let rows = '';
  Object.keys(a.channels).forEach(k => {
    const c = a.channels[k];
    rows += '<tr><td>' + k.replace(/_/g,' ') + '</td>'
          + '<td>' + f4(c.mean_audc_targeted) + '</td>'
          + '<td>' + f4(c.mean_audc_random) + '</td>'
          + '<td>' + (c.mean_difference >= 0 ? '+' : '') + f4(c.mean_difference) + '</td>'
          + '<td>' + f4(c.wilcoxon_w) + '</td>'
          + '<td>' + Number(c.p_value).toExponential(1) + '</td>'
          + '<td class="' + (c.passed ? 'sop-pass' : 'sop-fail') + '">'
          + (c.passed ? 'Yes' : 'No') + '</td></tr>';
  });
  const npass = Object.values(a.channels).filter(c => c.passed).length;
  box.innerHTML =
      '<div class="sop-split">Per-channel explanation faithfulness '
    + '<span class="muted">(n = ' + a.n_images + ' images, '
    + a.removals_per_curve + ' sequential removals per curve)</span></div>'
    + '<table class="sop-table"><thead><tr><th>Evidence channel</th>'
    + '<th>AUDC targeted</th><th>AUDC random</th><th>Difference</th>'
    + '<th>Wilcoxon W</th><th>p</th><th>Faithful</th></tr></thead><tbody>'
    + rows + '</tbody></table>'
    + '<p class="sop-legend"><strong>' + npass + ' of '
    + Object.keys(a.channels).length + ' channels faithful.</strong> '
    + a.test + ', ' + a.correction + ', corrected threshold '
    + Number(a.adjusted_alpha).toPrecision(3) + '. A LOWER targeted AUDC means '
    + 'confidence collapsed sooner when the regions that channel ranked first '
    + 'were removed, so the difference tested is random minus targeted and a '
    + 'positive value is the faithful direction.</p>';
}

/* ============================================================ architecture */

/* Each block names where its output comes from in the stored response.
 *   pick(r)  -> {map, rows, missing}  read off the /detect response
 * `novel` marks the parts of the architecture the study contributes, which is
 * what the diagram is meant to make visible. */
const ident = (r, name, dom) => ((r.identifiers || {})[name] || {})[dom] || null;

function mapOut(r, name, dom, extra){
  const e = ident(r, name, dom);
  if(!e) return {missing: 'The response did not carry this map.'};
  const rows = [];
  if(e.concentration){
    rows.push(['Spread', e.concentration.flag === 'concentrated'
      ? 'concentrated' : 'distributed']);
    rows.push(['Value', f4(e.concentration.value) + ' (typical '
      + f4(e.concentration.threshold) + ')']);
  }
  if(e.faithfulness){
    rows.push(['Deletion test', e.faithfulness.passed ? 'passed' : 'failed']);
    rows.push(['p', Number(e.faithfulness.p_value).toExponential(1)]);
  }
  (extra || []).forEach(x => rows.push(x));
  return {map: e.map, rows: rows, interp: e.interpretation || e.what_it_looks_at};
}

function viewOut(r, key){
  const v = (r.views || {})[key];
  if(!v) return {missing: 'The response did not carry this view.'};
  return {map: v.map, rows: [['Covers', v.covers]],
          interp: v.is_summary ? 'A summary view: the maps it covers are each '
            + 'scaled to the same range and averaged cell by cell.' : ''};
}

function branchOut(r, key, label){
  const b = (r.branch_scores || {})[key];
  const g = (r.gate_weights || {})[key];
  if(!b) return {missing: 'The response did not carry this branch score.'};
  const rows = [['Favours', b.favours],
                ['P(AI-generated)', f4(b.p_ai)],
                ['Confidence', pct(b.confidence)]];
  if(g !== undefined) rows.push(['Share of the final say', pct(g)]);
  return {rows: rows, interp: b.statement || ''};
}

const BLOCKS = {
  input: {
    title: 'Input image', kind: 'PRE-PROCESSING',
    desc: 'Resized to 224 x 224 and normalised with the training set channel '
        + 'statistics. The same tensor feeds both branches, so any difference '
        + 'between them comes from the branch and not from the input.',
    next: 'Goes to the spatial branch and, as luminance, to the frequency branch.',
    pick: (r) => ({map: null, rows: [['Result',
      (r.verdict_label || '-') + ' at ' + pct(r.confidence)]], interp: ''})
  },
  conv1: {
    title: 'Conv block 1  (3 -> 64)', kind: 'SPATIAL BRANCH',
    desc: 'Conv-BN-ReLU-Conv-ReLU-MaxPool-Dropout, following Lađević et al. '
        + '(2024). Its activations are the earliest in the network, which is '
        + 'why the EDGE identifier is read here: edges are the mean absolute '
        + 'spatial gradient of these features, pooled to the 7x7 grid.',
    next: 'Feeds conv block 2, and produces the pixel-domain edge map.',
    pick: (r) => mapOut(r, 'edge', 'spatial')
  },
  conv2: {
    title: 'Conv block 2  (64 -> 128)', kind: 'SPATIAL BRANCH',
    desc: 'Mid-level features. The TEXTURE identifier is the variance across '
        + 'channels of these activations, pooled to the 7x7 grid.',
    next: 'Feeds conv block 3, and produces the pixel-domain texture map.',
    pick: (r) => mapOut(r, 'texture', 'spatial')
  },
  conv3: {
    title: 'Conv block 3  (128 -> 256)', kind: 'SPATIAL BRANCH',
    desc: 'No identifier is read from this block. It is depth between the '
        + 'texture read at block 2 and the structure read at block 4, and the '
        + 'implementation caches only blocks 1, 2 and 4.',
    next: 'Feeds conv block 4.',
    pick: () => ({missing: 'This block has no evidence channel of its own. '
      + 'Nothing is read from it, so there is nothing to show.'})
  },
  conv4: {
    title: 'Conv block 4  (256 -> 512)', kind: 'SPATIAL BRANCH',
    desc: 'The deepest spatial features. The STRUCTURE identifier is the '
        + 'correlation of each cell feature vector with its four neighbours, '
        + 'which is the pixel-domain counterpart of what the DCT pathway '
        + 'measures in the frequency domain.',
    next: 'Pooled to a 512-d vector for the spatial head, and to a 512x7x7 map '
        + 'for the fusion block.',
    pick: (r) => mapOut(r, 'structure', 'spatial')
  },
  dwt: {
    title: 'DWT pathway  (learnable wavelet)', kind: 'FREQUENCY, CONTRIBUTION',
    novel: true,
    desc: 'A discrete wavelet transform whose filters are LEARNED rather than '
        + 'fixed, with a penalty that keeps them admissible. Its high-frequency '
        + 'subbands give the frequency-domain EDGE map. This is the '
        + 'frequency-side counterpart of conv block 1, which is what lets the '
        + 'same identifier be compared across the two domains.',
    next: 'One of three pathways mixed into the FIGFE feature map.',
    pick: (r) => mapOut(r, 'edge', 'frequency')
  },
  fft: {
    title: 'FFT pathway', kind: 'FREQUENCY, CONTRIBUTION', novel: true,
    desc: 'Band-energy ratios per cell give the frequency-domain TEXTURE map, '
        + 'and the radial decay of the spectrum gives the SPECTRAL map. '
        + 'Spectral has no pixel-domain counterpart, so it is the one '
        + 'identifier with no cross-domain comparison.',
    next: 'One of three pathways mixed into the FIGFE feature map.',
    pick: (r) => {
      const t = mapOut(r, 'texture', 'frequency');
      const sp = ident(r, 'spectral', 'frequency');
      if(t.missing) return t;
      if(sp) t.rows.push(['Spectral map', 'also produced here']);
      return t;
    }
  },
  dct: {
    title: 'DCT pathway', kind: 'FREQUENCY, CONTRIBUTION', novel: true,
    desc: 'The DC coefficient is discarded and the first fifteen AC '
        + 'coefficients describe each block. The normalised inner product '
        + 'against neighbouring blocks gives the frequency-domain STRUCTURE '
        + 'map. This map takes no part in the cross-domain agreement: it '
        + 'measures a property of the image, while the spatial structure map '
        + 'measures a property of the trained representation.',
    next: 'One of three pathways mixed into the FIGFE feature map.',
    pick: (r) => mapOut(r, 'structure', 'frequency')
  },
  figfe: {
    title: 'Pathway fusion  (softmax path weights)', kind: 'FREQUENCY, CONTRIBUTION',
    novel: true,
    desc: 'The three pathways are weighted by a learned softmax and combined '
        + 'by a 1x1 convolution into a 128-channel 7x7 map. Grounding each '
        + 'frequency pathway in a named forensic identifier, rather than '
        + 'taking one undifferentiated frequency feature, is the contribution '
        + 'this branch makes.',
    next: 'Pooled to a 128-d vector for the frequency head, and passed to the '
        + 'fusion block.',
    pick: (r) => viewOut(r, 'frequency')
  },
  cross: {
    title: 'Cross-domain agreement', kind: 'INTERPRETABILITY',
    novel: true,
    desc: 'For each identifier measured in both branches, that is EDGES and '
        + 'TEXTURE, a per-cell agreement map between the pixel-domain and the '
        + 'frequency-domain reading, plus a scalar index: the cell-by-cell '
        + 'correlation of the two maps, from -1 to 1. It says whether the two '
        + 'analyses marked the same areas; it does not change the decision. '
        + 'Structural consistency and spectral naturalness are '
        + 'excluded: the first compares two quantities that are not the same '
        + 'kind of thing, the second has no pixel-domain counterpart at all. '
        + 'Both are still tested for faithfulness like every other channel.',
    next: 'Reported beside the eight evidence channels. It is a descriptive '
        + 'output; the gate does not read it.',
    pick: (r) => {
      const out = viewOut(r, 'cross_domain');
      const rows = out.missing ? [] : out.rows;
      ['edge','texture'].forEach(n => {
        const v = (r.identifiers || {})[n];
        if(v && v.agreement !== null && v.agreement !== undefined){
          rows.push([n + ' agreement', f4(v.agreement)]);
        }
      });
      if(out.missing && !rows.length) return out;
      return {map: out.map, rows: rows, interp: out.interp};
    }
  },
  fusion: {
    title: 'Fusion block', kind: 'JOINT',
    desc: 'Each branch feature map is batch-normalised and the two are mixed '
        + 'into a 256-d joint representation. Its own activation is the eighth '
        + 'evidence channel, and it is the channel that most consistently '
        + 'passes the deletion test.',
    next: 'Feeds the fusion head.',
    pick: (r) => {
      const v = viewOut(r, 'fusion');
      const fc = r.fusion_channel;
      if(!v.missing && fc && fc.faithfulness){
        v.rows.push(['Deletion test', fc.faithfulness.passed ? 'passed' : 'failed']);
      }
      return v;
    }
  },
  head_a: {
    title: 'Spatial MLP head', kind: 'CLASSIFIER',
    desc: 'A multilayer perceptron over the 512-d spatial vector, producing '
        + 'one logit. Trained under deep supervision, so each branch is '
        + 'pushed to be a competent classifier on its own rather than only '
        + 'useful once fused.',
    next: 'Its score is one of the three the gate weighs.',
    pick: (r) => branchOut(r, 'spatial')
  },
  head_b: {
    title: 'Frequency MLP head', kind: 'CLASSIFIER',
    desc: 'A multilayer perceptron over the 128-d FIGFE vector. Its standalone '
        + 'score is what shows whether the frequency branch carries '
        + 'discriminative signal by itself.',
    next: 'Its score is one of the three the gate weighs.',
    pick: (r) => branchOut(r, 'frequency')
  },
  head_c: {
    title: 'Fusion MLP head', kind: 'CLASSIFIER',
    desc: 'A multilayer perceptron over the 256-d fused vector.',
    next: 'Its score is one of the three the gate weighs.',
    pick: (r) => branchOut(r, 'fusion')
  },
  gate: {
    title: 'Gating network', kind: 'RELIABILITY GATE, CONTRIBUTION',
    novel: true,
    desc: 'Linear(3 -> 16), ReLU, Linear(16 -> 3), softmax. The gate reads a '
        + 'three-dimensional vector holding the three MLP head probabilities '
        + 'and nothing else, so it contains no image features and cannot '
        + 'learn anything from the picture directly. It decides HOW MUCH each '
        + 'head has a say, from how the three heads answered.',
    next: 'The final probability is the weighted sum of the three head '
        + 'scores, thresholded at 0.5.',
    pick: (r) => {
      const g = r.gate_weights;
      if(!g) return {missing: 'The response did not carry gate weights.'};
      const rows = Object.keys(g).map(k => [k + ' head', pct(g[k])]);
      rows.push(['Branches agreed', r.branches_agreed ? 'yes' : 'no']);
      const gi = (r.model || {}).gate_input;
      if(gi) rows.push(['Gate input', gi]);
      return {rows: rows, interp: r.gate_story || ''};
    }
  },
  verdict: {
    title: 'Final answer and written reading', kind: 'OUTPUT',
    desc: 'The gated combination of the three head scores, plus the assembled '
        + 'reading: the three branch results, then for each feature its '
        + 'agreement value (edges, texture) or entropy reading (the rest), and '
        + 'one sentence saying these measurements do not by themselves '
        + 'establish the class.',
    next: 'Shown on the Home page.',
    pick: (r) => ({
      rows: [['Verdict', r.verdict_label || '-'],
             ['Confidence', pct(r.confidence)],
             ['P(AI-generated)', f4(r.probability_ai)],
             ['Processing', (r.processing_ms || 0) + ' ms']],
      interp: r.assembly || r.summary || ''
    })
  }
};

/* The diagram. Plain SVG so it needs no library and stays inspectable. */
function archSVG(){
  const B = (id, x, y, w, h, label, sub, tone) => {
    const fill = tone === 'novel' ? '#14343a' : tone === 'io' ? '#2a2f3e' : '#232a38';
    const stroke = tone === 'novel' ? '#39d3c0' : '#3a4152';
    return '<g class="blk" id="blk-' + id + '" data-blk="' + id + '" tabindex="0" role="button">'
      + '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h
      + '" rx="8" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.4"/>'
      + '<text x="' + (x + w/2) + '" y="' + (y + (sub ? h/2 - 3 : h/2 + 4))
      + '" text-anchor="middle" fill="#e8edf5" font-size="11.5" font-weight="700">'
      + label + '</text>'
      + (sub ? '<text x="' + (x + w/2) + '" y="' + (y + h/2 + 12)
          + '" text-anchor="middle" fill="#9aa6bb" font-size="9.5">' + sub + '</text>' : '')
      + '</g>';
  };
  const A = (x1,y1,x2,y2) => '<path d="M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2
    + '" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>';

  return '<svg viewBox="0 0 470 610" xmlns="http://www.w3.org/2000/svg" '
    + 'role="group" aria-label="ArtifyAD architecture">'
    + '<defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" '
    + 'markerHeight="6" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="#4a5468"/>'
    + '</marker></defs>'

    + B('input', 155, 8, 160, 34, 'Input image', '224 x 224, normalised', 'io')
    + A(120, 60, 120, 74) + A(350, 60, 350, 74)
    + '<path d="M235 42 L235 52 L120 52 L120 74" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M235 42 L235 52 L350 52 L350 74" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'

    + '<text class="lane-label" x="20" y="70" fill="#9aa6bb">SPATIAL BRANCH</text>'
    + '<text class="lane-label" x="262" y="70" fill="#39d3c0">BLOCK-WISE FREQUENCY BRANCH</text>'

    + B('conv1', 40, 78, 160, 32, 'Conv block 1', 'edges', 'plain')
    + A(120, 110, 120, 124)
    + B('conv2', 40, 124, 160, 32, 'Conv block 2', 'texture', 'plain')
    + A(120, 156, 120, 170)
    + B('conv3', 40, 170, 160, 32, 'Conv block 3', 'no identifier', 'plain')
    + A(120, 202, 120, 216)
    + B('conv4', 40, 216, 160, 32, 'Conv block 4', 'structure', 'plain')

    + B('dwt', 270, 78, 160, 32, 'DWT pathway', 'learnable, edges', 'novel')
    + B('fft', 270, 124, 160, 32, 'FFT pathway', 'texture + spectral', 'novel')
    + B('dct', 270, 170, 160, 32, 'DCT pathway', 'structure', 'novel')
    + A(350, 202, 350, 216)
    + B('figfe', 270, 216, 160, 32, 'Pathway fusion', 'softmax path weights', 'novel')

    + A(120, 248, 120, 268) + A(350, 248, 350, 268)
    + B('cross', 130, 268, 210, 30, 'Cross-domain agreement', '', 'novel')
    + '<path d="M120 248 L120 258 L235 258" stroke="#4a5468" stroke-width="1.3" fill="none"/>'
    + '<path d="M350 248 L350 258 L235 258 L235 268" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'

    + B('fusion', 155, 312, 160, 32, 'Fusion block', '640 -> 1x1 -> 256 -> 3x3', 'plain')
    + '<path d="M120 248 L120 300 L235 300 L235 312" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M350 248 L350 300 L235 300" stroke="#4a5468" stroke-width="1.3" fill="none"/>'

    + B('head_a', 15, 372, 130, 30, 'Spatial head', '', 'plain')
    + B('head_c', 170, 372, 130, 30, 'Fusion head', '', 'plain')
    + B('head_b', 325, 372, 130, 30, 'Frequency head', '', 'plain')
    + '<path d="M235 344 L235 358 L80 358 L80 372" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M235 344 L235 372" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M235 344 L235 358 L390 358 L390 372" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'

    + B('gate', 130, 442, 210, 38, 'Gating network', '3-d: the three head scores', 'novel')
    + '<path d="M80 402 L80 424 L235 424 L235 442" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M235 402 L235 442" stroke="#4a5468" stroke-width="1.3" fill="none" marker-end="url(#ah)"/>'
    + '<path d="M390 402 L390 424 L235 424" stroke="#4a5468" stroke-width="1.3" fill="none"/>'
    + '<path d="M340 283 L418 283 L418 519 L340 519" stroke="#4a5468" stroke-width="1.1" fill="none" stroke-dasharray="4 3" marker-end="url(#ah)"/>'
    + '<text x="428" y="360" fill="#9aa6bb" font-size="9" transform="rotate(90 428 360)">reported, not gated</text>'

    + A(235, 480, 235, 500)
    + B('verdict', 130, 500, 210, 38, 'Answer + written reading', '', 'io')
    + '</svg>';
}

/* ------------------------------------------------------------------ wiring */
let lastResult = null;
let selected = null;

function renderBlock(id){
  const b = BLOCKS[id];
  const pane = $('out-pane');
  if(!b) return;
  document.querySelectorAll('.blk').forEach(g => g.classList.toggle('sel', g.dataset.blk === id));
  selected = id;

  let html = '<div class="out-kind' + (b.novel ? ' novel' : '') + '">' + b.kind + '</div>'
           + '<div class="out-title">' + b.title + '</div>'
           + '<p class="out-desc">' + b.desc + '</p>';

  if(!lastResult){
    html += '<div class="out-empty">No analysed picture yet. Analyse one on the '
          + 'Home page and this panel will show what this block produced for it.</div>';
  } else {
    const o = b.pick(lastResult) || {};
    if(o.missing){
      html += '<div class="out-empty">' + o.missing + '</div>';
    } else {
      if(o.map) html += '<img src="' + normalize(o.map) + '" alt="' + b.title + ' output" />';
      if(o.rows && o.rows.length){
        html += '<div class="out-rows">' + o.rows.map(r =>
          '<div class="out-row"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>'
        ).join('') + '</div>';
      }
      if(o.interp) html += '<p class="out-desc" style="margin-top:12px">' + o.interp + '</p>';
    }
  }
  html += '<div class="out-next"><strong>Goes to:</strong> ' + b.next + '</div>';
  pane.innerHTML = html;
}

function initArch(){
  $('arch-pane').innerHTML = archSVG();
  document.querySelectorAll('.blk').forEach(g => {
    g.addEventListener('click', () => renderBlock(g.dataset.blk));
    g.addEventListener('keydown', (e) => {
      if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); renderBlock(g.dataset.blk); }
    });
  });
  renderBlock('input');
}

function loadStored(){
  const done = (v) => { lastResult = v || null; if(selected) renderBlock(selected); };
  try{
    if(typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session){
      chrome.storage.session.get(['lastResult'], (o) => done(o && o.lastResult));
      chrome.storage.onChanged.addListener((ch, area) => {
        if(area === 'session' && ch.lastResult) done(ch.lastResult.newValue);
      });
      return;
    }
  }catch(e){ /* not running as an extension */ }
  done(null);
}

async function loadMetrics(){
  try{
    const r = await fetch(BACKEND_URL + '/metrics', { signal: AbortSignal.timeout(90000) });
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const m = await r.json();
    $('sop-source').textContent = 'Measured on ' + (m.run || 'the served model')
      + ', checkpoint ' + (m.checkpoint || '?')
      + '. Every number below is read from the recorded evaluation, not computed here.';
    renderSop1(m.sop1);
    renderSop2(m.sop2);
  }catch(e){
    $('sop-source').textContent = 'Detection server not reachable, so no measured '
      + 'numbers can be shown. Wait a minute and reload.';
    $('sop1-body').innerHTML = '<p class="muted">Unavailable.</p>';
    $('sop2-body').innerHTML = '<p class="muted">Unavailable.</p>';
  }
}

initArch();
loadStored();
loadMetrics();
