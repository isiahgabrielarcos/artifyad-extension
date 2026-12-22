/* TEXT RULES page (under EXTRA).
 *
 * The rules below are a line-for-line port of the text assembly in
 * pilot-system/src/serve.py (compose_texts, compose_summary and the helpers
 * above them). The page uses them for three things: the "Try it" panel, the
 * highlighting of the rules that fired, and the printed catalogue of wordings.
 * Because the catalogue is produced by calling the same functions, it cannot
 * drift from what the page assembles. The port itself was checked against
 * serve.py over every combination of the inputs (see tools/check_text_rules.py).
 *
 * The page never reads a picture. It works on the measurements a result
 * carries: the way each branch leaned, the two agreement values, where each
 * map's evidence sat, and the spectral fade rate against its reference. */
(function (root) {
  'use strict';

  var CLASS = { ai: 'AI-generated', hu: 'human-made' };
  var LABEL = { spatial: 'spatial branch', frequency: 'frequency branch', fusion: 'combined analysis' };
  var WHAT = { edge: 'edges', texture: 'textured areas' };
  var TITLE = { edge: 'Edges', texture: 'Texture', structure: 'Image structural consistency',
                spectral: 'Spectral patterns', fusion: 'Combined analysis' };
  var DIST = { c: 'concentrated in specific regions', d: 'spread across the image' };
  var SPEC = {
    within: 'Fine-detail fade rate within the human-made training range.',
    faster: 'Fine-detail fade rate faster than most human-made training pictures.',
    slower: 'Fine-detail fade rate slower than most human-made training pictures.'
  };

  var cap = function (s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; };
  var low = function (s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; };
  var names = function (xs) {
    return xs.length === 1 ? xs[0] : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  };

  function level(a) {
    var r = Math.round(a * 100) / 100;
    return r >= 0.5 ? 'mostly' : r >= 0 ? 'partly' : 'different';
  }

  function areaPart(name, a) {
    var what = WHAT[name] || 'areas';
    var l = level(a);
    return l === 'mostly' ? 'Both branches marked mostly the same ' + what
         : l === 'partly' ? 'The two branches marked only partly the same ' + what
         : 'The two branches marked different areas';
  }

  /* How the branch(es) a feature comes from leaned against the final result.
   * Returns {text, id}, or null if a head is missing. */
  function connect(sources, leans, final) {
    var ls = sources.map(function (k) { return leans[k]; });
    if (!ls.length || ls.some(function (x) { return !x; })) return null;
    if (sources.length === 2) {
      var same = ls.map(function (x) { return x === final; });
      if (same[0] && same[1]) return { id: 'conn2.both', text: 'both leaned the same way as the final result' };
      if (!same[0] && !same[1]) return { id: 'conn2.neither', text: 'both leaned the other way from the final result' };
      var w = sources[same.indexOf(true)];
      return { id: 'conn2.only-' + w, text: 'only the ' + w + ' branch leaned the same way as the final result' };
    }
    var who = { frequency: 'the frequency branch', spatial: 'the spatial branch', fusion: 'the combined analysis' }[sources[0]];
    return {
      id: ls[0] === final ? 'conn1.same' : 'conn1.other',
      text: 'it comes from ' + who + ', which leaned ' +
            (ls[0] === final ? 'the same way as' : 'the other way from') + ' the final result'
    };
  }

  /* state = {final, S, F, C, edge, texture, dS, dF, dSpec, dFus, slope}
   *   final, S, F, C : 'ai' | 'hu' (C may be null: no combined head)
   *   edge, texture  : agreement value, -1 .. 1
   *   dS dF dSpec dFus : 'c' | 'd' | null (null: no calibration, no sentence)
   *   slope          : 'within' | 'faster' | 'slower' | null (null: no reference) */
  function compose(st) {
    var leans = {};
    if (st.S) leans.spatial = st.S;
    if (st.F) leans.frequency = st.F;
    if (st.C) leans.fusion = st.C;
    var final = st.final;
    var fired = new Set();
    var statements = {};
    var brief = {};
    var split = !!(leans.spatial && leans.frequency && leans.spatial !== leans.frequency);

    function flag(f) { if (f) fired.add('dist.' + f); return f ? DIST[f] : null; }
    function conn(sources) {
      var c = connect(sources, leans, final);
      if (c) fired.add(c.id);
      return c;
    }

    ['edge', 'texture'].forEach(function (n) {
      var a = st[n];
      if (a === null || a === undefined) return;
      fired.add('agree.' + level(a));
      var c = conn(['spatial', 'frequency']);
      var line = areaPart(n, a) + (c ? ', and ' + c.text + '.' : '.');
      statements[n] = line; brief[n] = line;
    });

    (function structure() {
      var ds = flag(st.dS), df = flag(st.dF), d = '';
      if (ds && df && ds === df) { d = 'In both branches the evidence is ' + ds + '.'; fired.add('struct.same'); }
      else if (ds && df) { d = 'The evidence is ' + ds + ' in the spatial branch and ' + df + ' in the frequency branch.'; fired.add('struct.diff'); }
      else if (ds || df) { d = 'The evidence is ' + (ds || df) + '.'; fired.add('struct.one'); }
      var parts = [];
      if (d) parts.push(d);
      var c = conn(['spatial', 'frequency']);
      if (c) parts.push(cap(c.text) + '.');
      statements.structure = parts.join(' '); brief.structure = parts.join(' ');
    })();

    (function spectral() {
      var full = [], b = [];
      if (st.slope) { full.push(SPEC[st.slope]); fired.add('spec.' + st.slope); }
      var d = flag(st.dSpec);
      if (d) { full.push('The evidence is ' + d + '.'); b.push('The evidence is ' + d + '.'); }
      var c = conn(['frequency']);
      if (c) { full.push(cap(c.text) + '.'); b.push(cap(c.text) + '.'); }
      statements.spectral = full.join(' '); brief.spectral = b.join(' ');
    })();

    (function fusion() {
      var parts = [];
      var d = flag(st.dFus);
      if (d) parts.push('The evidence is ' + d + '.');
      var c = conn(['fusion']);
      if (c) parts.push(cap(c.text) + '.');
      statements.fusion = parts.join(' '); brief.fusion = parts.join(' ');
    })();

    // ---- the full reading: the first bullet, then one line per feature
    var first = [];
    var order = ['spatial', 'frequency', 'fusion'].filter(function (k) { return leans[k]; });
    var against = order.filter(function (k) { return leans[k] !== final; });
    if (order.length === 3 && !against.length) {
      fired.add('first.none');
    } else if (split) {
      var c = leans.fusion;
      var m = leans.spatial === c ? 'spatial' : 'frequency';
      fired.add('first.split');
      first.push('The spatial and frequency branches leaned in different directions.' +
                 (c ? ' The combined analysis leaned the same way as the ' + m + ' branch.' : ''));
      if (c && c !== final) {
        fired.add('first.split-other');
        first.push('The combined analysis leaned the other way from the final result.');
      }
    } else if (against.length) {
      fired.add('first.against');
      first.push('The ' + names(against.map(function (k) { return LABEL[k]; })) +
                 ' leaned the other way from the final result.');
    }
    var lines = first.slice();
    ['edge', 'texture', 'structure', 'spectral', 'fusion'].forEach(function (n) {
      var t = brief[n];
      if (t) lines.push(TITLE[n] + ': ' + low(t));
    });

    // ---- the overlay / popup summary: three sentences
    var sum = [];
    if (order.length) {
      var classes = [];
      order.forEach(function (k) { if (classes.indexOf(leans[k]) < 0) classes.push(leans[k]); });
      if (classes.length === 1 && order.length === 3) {
        fired.add('sum1.all');
        sum.push('All three branches leaned ' + CLASS[classes[0]] + '.');
      } else {
        fired.add('sum1.groups');
        var parts = classes.map(function (cl) {
          var g = order.filter(function (k) { return leans[k] === cl; })
                       .map(function (k) { return 'the ' + LABEL[k]; });
          return names(g) + ' leaned ' + CLASS[cl];
        });
        sum.push(cap(parts.join(', and ') + '.'));
      }
    }
    var lv = {};
    ['edge', 'texture'].forEach(function (n) {
      if (st[n] !== null && st[n] !== undefined) lv[n] = level(st[n]);
    });
    var keys = Object.keys(lv);
    if (keys.length) {
      var uniq = keys.map(function (k) { return lv[k]; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
      if (uniq.length === 1) {
        fired.add('sum2.same');
        var whats = keys.map(function (k) { return WHAT[k]; }).join(' and ');
        var subj = keys.map(function (k) { return k === 'edge' ? 'edges' : 'texture'; }).join(' and ');
        sum.push(uniq[0] === 'mostly' ? 'Both branches marked mostly the same ' + whats + '.'
               : uniq[0] === 'partly' ? 'The two branches marked only partly the same ' + whats + '.'
               : 'The two branches marked different areas for ' + subj + '.');
      } else {
        fired.add('sum2.mixed');
        var word = { mostly: 'mostly the same', partly: 'only partly the same', different: 'different' };
        sum.push('The branches marked ' + keys.map(function (k) { return word[lv[k]] + ' ' + WHAT[k]; }).join(' and ') + '.');
      }
    }
    function flagOf() {
      var seen = [];
      Array.prototype.slice.call(arguments).forEach(function (f) { if (f && seen.indexOf(f) < 0) seen.push(f); });
      return seen.length === 1 ? seen[0] : null;
    }
    var groups = { c: [], d: [] };
    var f1 = flagOf(st.dS, st.dF); if (f1) groups[f1].push('image structural consistency');
    var f2 = flagOf(st.dSpec); if (f2) groups[f2].push('spectral patterns');
    var f3 = flagOf(st.dFus); if (f3) groups[f3].push('the combined analysis');
    var gp = [];
    if (groups.c.length) { gp.push('concentrated in specific regions for ' + names(groups.c)); fired.add('sum3.c'); }
    if (groups.d.length) { gp.push('spread across the image for ' + names(groups.d)); fired.add('sum3.d'); }
    if (gp.length) sum.push('The evidence is ' + gp.join(', and ') + '.');

    return {
      statements: statements,
      first: first,
      lines: lines,
      reading: lines.map(function (l) { return '• ' + l; }).join('\n'),
      summaryParts: sum,
      summary: sum.join(' '),
      fired: fired
    };
  }

  var api = { compose: compose, connect: connect, areaPart: areaPart, level: level,
              CLASS: CLASS, LABEL: LABEL, WHAT: WHAT, TITLE: TITLE, DIST: DIST, SPEC: SPEC, cap: cap, low: low, names: names };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TextRules = api;

  if (typeof document === 'undefined') return;

  /* ====================================================================== *
   *  the page
   * ====================================================================== */
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  var DEFAULT = { final: 'ai', S: 'ai', F: 'hu', C: 'ai', edge: 0.72, texture: 0.31,
                  dS: 'c', dF: 'd', dSpec: 'd', dFus: 'c', slope: 'faster' };
  var state = Object.assign({}, DEFAULT);

  var CONTROLS = [
    { group: 'How each branch leaned', items: [
      { k: 'S', label: 'Spatial branch', opts: [['ai', 'AI-generated'], ['hu', 'Human-made']] },
      { k: 'F', label: 'Frequency branch', opts: [['ai', 'AI-generated'], ['hu', 'Human-made']] },
      { k: 'C', label: 'Combined analysis', opts: [['ai', 'AI-generated'], ['hu', 'Human-made'], [null, 'Not available']] },
      { k: 'final', label: 'Final result', opts: [['ai', 'AI-generated'], ['hu', 'Human-made']] }
    ] },
    { group: 'Agreement Value (two branches, same areas)', items: [
      { k: 'edge', label: 'Edges', slider: true },
      { k: 'texture', label: 'Texture', slider: true }
    ] },
    { group: 'Where the evidence sat', more: true, items: [
      { k: 'dS', label: 'Structure, spatial', opts: [['c', 'Concentrated'], ['d', 'Spread'], [null, 'None']] },
      { k: 'dF', label: 'Structure, frequency', opts: [['c', 'Concentrated'], ['d', 'Spread'], [null, 'None']] },
      { k: 'dSpec', label: 'Spectral', opts: [['c', 'Concentrated'], ['d', 'Spread'], [null, 'None']] },
      { k: 'dFus', label: 'Combined analysis', opts: [['c', 'Concentrated'], ['d', 'Spread'], [null, 'None']] }
    ] },
    { group: 'Spectral fade rate', more: true, items: [
      { k: 'slope', label: 'Against human-made range', opts: [['faster', 'Faster'], ['within', 'Within'], ['slower', 'Slower'], [null, 'No reference']] }
    ] }
  ];

  function buildControls() {
    var host = $('tr-controls');
    var more = el('details', 'tr-morectl');
    more.appendChild(el('summary', '', 'More measurements'));
    CONTROLS.forEach(function (g) {
      var box = el('div', 'tr-cgroup');
      box.appendChild(el('div', 'tr-cgroup-h', g.group));
      g.items.forEach(function (it) {
        var row = el('div', 'tr-crow');
        row.appendChild(el('span', 'tr-clabel', it.label));
        if (it.slider) {
          var wrap = el('div', 'tr-slide');
          var r = el('input'); r.type = 'range'; r.min = '-1'; r.max = '1'; r.step = '0.01';
          r.value = String(state[it.k]); r.id = 'ctl-' + it.k;
          r.setAttribute('aria-label', it.label + ' Agreement Value');
          var v = el('output', 'tr-sval'); v.id = 'val-' + it.k;
          r.addEventListener('input', function () { state[it.k] = Number(r.value); update(); });
          wrap.appendChild(r); wrap.appendChild(v); row.appendChild(wrap);
        } else {
          var seg = el('div', 'tr-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', it.label);
          it.opts.forEach(function (o) {
            var b = el('button', 'tr-segb', o[1]); b.type = 'button';
            b.dataset.k = it.k; b.dataset.v = o[0] === null ? '' : o[0];
            b.addEventListener('click', function () { state[it.k] = o[0]; update(); });
            seg.appendChild(b);
          });
          row.appendChild(seg);
        }
        box.appendChild(row);
      });
      (g.more ? more : host).appendChild(box);
    });
    host.appendChild(more);
  }

  function syncControls() {
    document.querySelectorAll('.tr-segb').forEach(function (b) {
      var cur = state[b.dataset.k];
      var on = (cur === null || cur === undefined ? '' : cur) === b.dataset.v;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', on);
    });
    ['edge', 'texture'].forEach(function (k) {
      var r = $('ctl-' + k), v = $('val-' + k);
      if (r) r.value = String(state[k]);
      if (v) {
        var l = level(state[k]);
        v.textContent = Number(state[k]).toFixed(2) + '  ' + (l === 'mostly' ? '≥ 0.50' : l === 'partly' ? '0 to 0.50' : 'below 0');
      }
    });
  }

  function pill(cls, text) { return el('span', 'tr-pill ' + cls, text); }

  function renderOut(res) {
    var st = $('tr-statements'); st.textContent = '';
    ['edge', 'texture', 'structure', 'spectral', 'fusion'].forEach(function (n) {
      var c = el('div', 'tr-stmt');
      c.appendChild(el('div', 'tr-stmt-h', TITLE[n]));
      var t = res.statements[n];
      c.appendChild(el('p', t ? '' : 'tr-none', t || 'No statement is shown'));
      st.appendChild(c);
    });
    var rd = $('tr-reading'); rd.textContent = '';
    if (!res.lines.length) rd.appendChild(el('li', 'tr-none', 'Nothing to show'));
    res.lines.forEach(function (l, i) {
      var li = el('li', i < res.first.length ? 'tr-first' : '', l);
      rd.appendChild(li);
    });
    $('tr-summary').textContent = res.summary || 'Nothing to show';
    var cnt = res.fired.size;
    $('tr-firedcount').textContent = cnt + ' rule' + (cnt === 1 ? '' : 's') + ' used';
  }

  function markFired(res) {
    document.querySelectorAll('[data-rule]').forEach(function (r) {
      // "a b" lights when either fired, "a+b" only when both did
      var all = r.dataset.rule.indexOf('+') >= 0;
      var ids = r.dataset.rule.split(all ? '+' : ' ');
      var on = all ? ids.every(function (id) { return res.fired.has(id); })
                   : ids.some(function (id) { return res.fired.has(id); });
      r.classList.toggle('is-fired', on);
    });
    var cur = [state.S, state.F, state.C || '', state.final].join('|');
    document.querySelectorAll('#tr-combos tbody tr').forEach(function (r) {
      r.classList.toggle('is-fired', r.dataset.combo === cur);
    });
  }

  function update() {
    syncControls();
    var res = compose(state);
    renderOut(res);
    markFired(res);
  }

  /* ---------------------------------------------------------- the catalogue */
  function rule(ids, condNodes, outs) {
    var r = el('div', 'tr-rule'); r.dataset.rule = ids;
    var left = el('div', 'tr-if');
    left.appendChild(el('span', 'tr-kw', 'IF'));
    var cond = el('span', 'tr-cond');
    (Array.isArray(condNodes) ? condNodes : [condNodes]).forEach(function (n) {
      cond.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
    });
    left.appendChild(cond);
    var right = el('div', 'tr-then');
    right.appendChild(el('span', 'tr-arrow', '→'));
    var list = el('div', 'tr-outs');
    outs.forEach(function (o) {
      var q = el('div', 'tr-out');
      if (o.l) q.appendChild(el('span', 'tr-out-l', o.l));
      q.appendChild(el('span', 'tr-out-t', o.t));
      list.appendChild(q);
    });
    right.appendChild(list);
    r.appendChild(left); r.appendChild(right);
    return r;
  }
  var code = function (t) { return el('code', '', t); };
  function fill(id, rules) {
    var h = $(id); if (!h) return;
    rules.forEach(function (r) { h.appendChild(r); });
  }

  function buildCatalogue() {
    // ---- 1. how two branches compare on the same areas
    fill('rules-agree', [
      ['mostly', '≥ 0.50', 0.8], ['partly', '0 to below 0.50', 0.3], ['different', 'below 0', -0.2]
    ].map(function (x) {
      var a = x[2];
      var whats = 'edges and textured areas';
      var sentence = x[0] === 'mostly' ? 'Both branches marked mostly the same ' + whats + '.'
                   : x[0] === 'partly' ? 'The two branches marked only partly the same ' + whats + '.'
                   : 'The two branches marked different areas for edges and texture.';
      return rule('agree.' + x[0], ['Agreement Value ', code(x[1])], [
        { l: 'Edges', t: areaPart('edge', a) },
        { l: 'Texture', t: areaPart('texture', a) },
        { l: 'Overlay, if both are at this level', t: sentence }
      ]);
    }).concat([
      rule('sum2.mixed', 'Edges and Texture are at different levels', [
        { l: 'Overlay', t: 'The branches marked {mostly the same | only partly the same | different} edges and {mostly the same | only partly the same | different} textured areas.' },
        { l: 'For example', t: 'The branches marked mostly the same edges and only partly the same textured areas.' }
      ])
    ]));

    // ---- 2. where the evidence sat
    fill('rules-dist', [
      rule('dist.c', ['The map’s entropy is ', code('below'), ' the validation median for that map'], [{ t: 'concentrated in specific regions' }]),
      rule('dist.d', ['The map’s entropy is ', code('at or above'), ' the validation median for that map'], [{ t: 'spread across the image' }]),
      rule('', 'No calibration file is loaded', [{ t: 'No distribution wording. The part is left out.' }])
    ]);

    // ---- 3. how the source branches leaned against the final result
    var L = function (s, f, c) { return { spatial: s, frequency: f, fusion: c }; };
    fill('rules-conn2', [
      rule('conn2.both', 'Both source branches lean the same way as the final result', [{ t: connect(['spatial', 'frequency'], L('ai', 'ai'), 'ai').text }]),
      rule('conn2.neither', 'Neither source branch leans the way the final result does', [{ t: connect(['spatial', 'frequency'], L('hu', 'hu'), 'ai').text }]),
      rule('conn2.only-spatial', 'Only the spatial branch leans the way the final result does', [{ t: connect(['spatial', 'frequency'], L('ai', 'hu'), 'ai').text }]),
      rule('conn2.only-frequency', 'Only the frequency branch leans the way the final result does', [{ t: connect(['spatial', 'frequency'], L('hu', 'ai'), 'ai').text }])
    ]);
    fill('rules-conn1', [
      rule('conn1.same', 'The one source branch leans the same way as the final result', [
        { l: 'Spectral', t: cap(connect(['frequency'], L('ai', 'ai', 'ai'), 'ai').text) + '.' },
        { l: 'Combined', t: cap(connect(['fusion'], L('ai', 'ai', 'ai'), 'ai').text) + '.' }
      ]),
      rule('conn1.other', 'The one source branch leans the other way from the final result', [
        { l: 'Spectral', t: cap(connect(['frequency'], L('hu', 'hu', 'hu'), 'ai').text) + '.' },
        { l: 'Combined', t: cap(connect(['fusion'], L('hu', 'hu', 'hu'), 'ai').text) + '.' }
      ]),
      rule('', 'A head is missing (an ablation checkpoint)', [{ t: 'The connection is left out' }])
    ]);

    // ---- 4. structure: the distribution sentence
    fill('rules-struct', [
      rule('struct.same', 'Both branches have a flag and the flags are the same', [
        { t: 'In both branches the evidence is concentrated in specific regions.' },
        { t: 'In both branches the evidence is spread across the image.' }
      ]),
      rule('struct.diff', 'Both branches have a flag and the flags differ', [
        { t: 'The evidence is concentrated in specific regions in the spatial branch and spread across the image in the frequency branch.' },
        { t: 'The evidence is spread across the image in the spatial branch and concentrated in specific regions in the frequency branch.' }
      ]),
      rule('struct.one', 'Only one branch has a flag', [
        { t: 'The evidence is concentrated in specific regions.' },
        { t: 'The evidence is spread across the image.' }
      ])
    ]);

    // ---- 5. spectral fade rate
    fill('rules-spec', [
      rule('spec.within', ['Decay slope is inside the human-made training range (', code('5th to 95th percentile'), ')'], [{ t: SPEC.within }]),
      rule('spec.faster', ['Decay slope is below the ', code('5th'), ' percentile (steeper)'], [{ t: SPEC.faster }]),
      rule('spec.slower', ['Decay slope is above the ', code('95th'), ' percentile (shallower)'], [{ t: SPEC.slower }]),
      rule('', 'The calibration file has no spectral reference', [{ t: 'The fade rate phrase is left out' }])
    ]);

    // ---- 6. the reading's first bullet
    fill('rules-first', [
      rule('first.none', 'All the heads lean the way the final result does', [{ t: 'No extra bullet. Every feature line already says so.' }]),
      rule('first.split first.split-other', ['Spatial and frequency lean ', code('different ways')], [
        { l: 'Bullet', t: 'The spatial and frequency branches leaned in different directions. The combined analysis leaned the same way as the {spatial | frequency} branch.' },
        { l: 'Plus a second bullet, if the combined analysis is not with the final result', t: 'The combined analysis leaned the other way from the final result.' }
      ]),
      rule('first.against', ['Spatial and frequency lean the same way, and ', code('some head'), ' is against the final result'], [
        { t: 'The combined analysis leaned the other way from the final result.' },
        { t: 'The spatial branch and frequency branch leaned the other way from the final result.' },
        { t: 'The spatial branch, frequency branch and combined analysis leaned the other way from the final result.' }
      ])
    ]);

    // ---- 7. overlay summary
    fill('rules-sum1', [
      rule('sum1.all', 'All three heads lean to the same class', [
        { t: 'All three branches leaned AI-generated.' }, { t: 'All three branches leaned human-made.' }
      ]),
      rule('sum1.groups', 'The heads lean to more than one class, or one head is missing', [
        { l: 'Pattern', t: 'The {branches that lean to the first class} leaned {class}, and the {the rest} leaned {class}.' },
        { t: 'The spatial branch and the combined analysis leaned AI-generated, and the frequency branch leaned human-made.' },
        { t: 'The spatial branch and the frequency branch leaned AI-generated.' }
      ])
    ]);
    fill('rules-sum3', [
      rule('sum3.c', 'At least one of the three features is concentrated', [
        { t: 'The evidence is concentrated in specific regions for spectral patterns.' }
      ]),
      rule('sum3.d', 'At least one of the three features is spread', [
        { t: 'The evidence is spread across the image for image structural consistency and the combined analysis.' }
      ]),
      rule('sum3.c+sum3.d', 'Both groups are present', [
        { t: 'The evidence is concentrated in specific regions for spectral patterns, and spread across the image for image structural consistency and the combined analysis.' }
      ])
    ]);

    // ---- 8. every lean combination
    var tb = document.querySelector('#tr-combos tbody');
    var base = Object.assign({}, DEFAULT);
    ['ai', 'hu', null].forEach(function (C) {
      ['ai', 'hu'].forEach(function (S) {
        ['ai', 'hu'].forEach(function (F) {
          ['ai', 'hu'].forEach(function (fin) {
            var res = compose(Object.assign({}, base, { S: S, F: F, C: C, final: fin }));
            var tr = el('tr'); tr.dataset.combo = [S, F, C || '', fin].join('|');
            [S, F, C, fin].forEach(function (v) {
              var td = el('td');
              td.appendChild(v ? pill(v, CLASS[v]) : el('span', 'tr-none', 'not available'));
              tr.appendChild(td);
            });
            var tdF = el('td');
            if (res.first.length) res.first.forEach(function (t) { tdF.appendChild(el('div', 'tr-cell-line', t)); });
            else tdF.appendChild(el('span', 'tr-none', 'No extra bullet'));
            tr.appendChild(tdF);
            tr.appendChild(el('td', '', res.summaryParts[0] || ''));
            tb.appendChild(tr);
          });
        });
      });
    });
  }

  function init() {
    buildControls();
    buildCatalogue();
    $('tr-reset').addEventListener('click', function () { state = Object.assign({}, DEFAULT); update(); });
    $('tr-shuffle').addEventListener('click', function () {
      var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
      var ai = function () { return pick(['ai', 'hu']); };
      state = { final: ai(), S: ai(), F: ai(), C: pick(['ai', 'hu', 'ai', 'hu', null]),
                edge: Math.round((Math.random() * 2 - 1) * 100) / 100,
                texture: Math.round((Math.random() * 2 - 1) * 100) / 100,
                dS: pick(['c', 'd', null, 'c', 'd']), dF: pick(['c', 'd', null, 'c', 'd']),
                dSpec: pick(['c', 'd', null, 'c', 'd']), dFus: pick(['c', 'd', null, 'c', 'd']),
                slope: pick(['within', 'faster', 'slower', null]) };
      update();
    });
    update();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis);
