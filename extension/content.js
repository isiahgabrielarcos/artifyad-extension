// ArtifyAD content script: a dark tab on the right edge (closed) and the
// analysis panel (open). The panel styles are shared with popup.html.
const BACKEND_URL = ARTIFYAD_SERVER;

if (!chrome.runtime?.id) {
  console.warn('ArtifyAD: extension context invalidated. Refresh the page.');
} else {
  // Fonts declared inside a shadow root are ignored, so they are registered on
  // the page under ArtifyAD-only names that no site will be using.
  try {
    [['ArtifyAD Inter', 'fonts/InterVariable.woff2'],
     ['ArtifyAD Grotesk', 'fonts/SpaceGrotesk.woff2'],
     ['ArtifyAD Mono', 'fonts/JetBrainsMono.woff2']].forEach(([family, file]) => {
      const face = new FontFace(family, `url(${chrome.runtime.getURL(file)})`, { weight: '100 900' });
      face.load().then(f => document.fonts.add(f)).catch(() => {});
    });
  } catch(e) {}

  const host = document.createElement('div');
  host.id = 'ArtifyAD-overlay-root';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
.ap{
  --panel:#252b39; --panel-2:#2c3342; --sunk:#1b2230; --line:#3a4152; --text:#e8edf5;
  --soft:#c3cbda; --muted:#9aa6bb; --accent:#2bb6e6;
  font-family:'ArtifyAD Inter','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
  color:var(--text); font-size:13px; line-height:1.4; text-align:left;
}
.ap *, .ap *::before, .ap *::after{ box-sizing:border-box; margin:0; padding:0; font-family:inherit; }
.ap [hidden]{ display:none !important; }
.ap button{ font:inherit; }

.ap-panel{ background:var(--panel); border:1px solid var(--line); border-radius:16px; padding:14px; }

/* header: logo and name on the left, close on the right */
.ap-head{ display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; }
.ap-brand{ display:flex; align-items:center; gap:9px; font-weight:700; font-size:20px; letter-spacing:-.01em;
  font-family:'ArtifyAD Grotesk','Space Grotesk','ArtifyAD Inter',sans-serif; color:var(--text); }
.ap-logo{ height:22px; width:auto; color:var(--text); flex:none; }
.ap-x{ width:28px; height:28px; border-radius:50%; flex:none; cursor:pointer;
  display:inline-flex; align-items:center; justify-content:center;
  background:transparent; border:1.6px solid var(--muted); color:var(--muted); transition:.15s; }
.ap-x:hover{ border-color:var(--text); color:var(--text); background:rgba(255,255,255,.06); }
.ap-x svg{ width:11px; height:11px; fill:none; stroke:currentColor; stroke-width:2.4; stroke-linecap:round; }

/* two actions side by side */
.ap-actions{ display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:12px; }
.ap-btn{ height:38px; border-radius:9px; font-size:13px; font-weight:650; cursor:pointer; transition:.15s; }
.ap-btn.solid{ background:var(--accent); color:#06222e; border:1px solid var(--accent); }
.ap-btn.solid:hover{ filter:brightness(1.08); }
.ap-btn.outline{ background:transparent; color:var(--text); border:1px solid #8a93a6; }
.ap-btn.outline:hover{ background:rgba(232,237,245,.07); border-color:var(--text); }

/* empty state: one big upload box */
.ap-drop{ height:244px; border:2px dashed #4a5266; border-radius:12px; background:var(--sunk);
  display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px;
  cursor:pointer; text-align:center; color:var(--soft); font-size:13px; transition:.15s; }
.ap-drop svg{ width:34px; height:34px; fill:none; stroke:var(--accent); stroke-width:1.8;
  stroke-linecap:round; stroke-linejoin:round; }
.ap-drop u{ color:var(--text); text-underline-offset:2px; }
.ap-drop:hover, .ap-drop.hover{ border-color:var(--accent); background:rgba(43,182,230,.07); }

/* after a picture: view picker, picture, verdict */
.ap-select-wrap{ position:relative; }
.ap-select{ width:100%; height:36px; padding:0 36px 0 12px; border-radius:9px; cursor:pointer;
  background:var(--panel-2); color:var(--text); border:1px solid var(--line);
  font-size:13px; font-weight:600; -webkit-appearance:none; appearance:none; }
.ap-select option{ background:var(--panel); color:var(--text); }
.ap-chev{ position:absolute; right:12px; top:50%; width:14px; height:14px; margin-top:-7px; pointer-events:none;
  fill:none; stroke:var(--soft); stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.ap-stage{ margin-top:10px; height:244px; border-radius:12px; background:var(--sunk);
  border:1px solid var(--line); display:flex; align-items:center; justify-content:center;
  overflow:hidden; position:relative; }
.ap-stage.hover{ border-color:var(--accent); }
.ap-stage img{ max-width:100%; max-height:100%; object-fit:contain; display:none; }
.ap-ph svg{ width:40px; height:40px; fill:none; stroke:var(--muted); stroke-width:1.6;
  stroke-linecap:round; stroke-linejoin:round; display:block; }
.ap-spin{ position:absolute; width:30px; height:30px; border-radius:50%; display:none;
  border:3px solid rgba(255,255,255,.18); border-top-color:var(--accent); animation:ap-spin 1s linear infinite; }
.ap-spin.active{ display:block; }
@keyframes ap-spin{ to{ transform:rotate(360deg); } }

.ap-verdict{ display:none; margin-top:10px; min-height:40px; padding:8px 12px; border-radius:9px;
  align-items:center; justify-content:center; gap:10px; text-align:center;
  font-weight:700; font-size:14px; border:1px solid; }
.ap-verdict.show{ display:flex; }
.ap-verdict.real{ background:rgba(34,197,94,.12); border-color:rgba(34,197,94,.45); color:#86efac; }
.ap-verdict.ai{ background:rgba(239,68,68,.12); border-color:rgba(239,68,68,.45); color:#ffa3a3; }
.ap-verdict.error{ background:#2a303d; border-color:var(--line); color:#ffb4b4; }
.ap-pct{ font-family:'ArtifyAD Mono','JetBrains Mono',ui-monospace,Consolas,monospace; }

.ap-why{ margin-top:9px; font-size:12.5px; line-height:1.5; color:var(--soft); text-align:left;
  max-height:260px; overflow-y:auto; padding-right:4px; }
.ap-why b{ color:var(--text); font-weight:700; display:block; margin-bottom:4px; }
.ap-why .reading-list{ margin:0; padding-left:1.1em; }
.ap-why .reading-list li{ margin:0 0 5px; }
#reading-text{ text-align:justify; hyphens:auto; }
.ap-why .ap-more{ display:block; margin-top:6px; font-size:11.5px; color:var(--muted); }
.ap-note{ margin-top:6px; font-size:11px; line-height:1.45; color:var(--muted); text-align:center; }
.ap-offline{ margin-top:9px; font-size:12.5px; color:var(--soft); text-align:center; }

/* footer */
/* remove the current picture and go back to the empty upload box */
.ap-remove{ position:absolute; top:8px; right:8px; z-index:2; height:28px; padding:0 11px 0 9px;
  display:inline-flex; align-items:center; gap:6px; cursor:pointer; border-radius:999px;
  background:rgba(14,17,23,.78); border:1px solid var(--line); color:var(--text);
  font-size:12px; font-weight:650; transition:.15s; }
.ap-remove svg{ width:10px; height:10px; fill:none; stroke:currentColor; stroke-width:2.4; stroke-linecap:round; }
.ap-remove:hover{ background:rgba(239,68,68,.18); border-color:rgba(239,68,68,.6); color:#ffb4b4; }
.ap-foot{ margin-top:12px; text-align:center; }
.ap-foot .l1{ font-size:12.5px; font-weight:650; color:var(--text); }
.ap-foot .l1 a{ color:var(--accent); font-weight:700; text-decoration:underline; text-underline-offset:2px; cursor:pointer; }
.ap-foot .l2{ margin-top:5px; font-size:11.5px; font-style:italic; color:var(--muted); }

:host{ all:initial; }
/* closed: a dark tab on the right edge */
#pill{ position:fixed; right:0; top:140px; z-index:2147483647; cursor:pointer;
  display:flex; flex-direction:column; align-items:center; gap:12px; padding:14px 9px 12px;
  background:var(--panel); border:1px solid var(--line); border-right:none;
  border-radius:12px 0 0 12px; box-shadow:-6px 8px 22px rgba(0,0,0,.35); }
#pill::before{ content:''; position:absolute; left:0; top:10px; bottom:10px; width:3px; border-radius:3px;
  background:linear-gradient(180deg,#7a6df0,#5b86e5,#2bd1d1); }
#pill .ap-logo{ height:auto; width:26px; transform:rotate(90deg); margin:4px 0; }
#pill .label{ writing-mode:vertical-rl; font-family:'ArtifyAD Grotesk','Space Grotesk','ArtifyAD Inter',sans-serif;
  font-weight:700; font-size:15px; letter-spacing:.02em; color:var(--text); }
#pill .ap-x{ width:24px; height:24px; }
/* open: the panel, sliding in from the right */
#panel{ position:fixed; top:16px; right:16px; width:340px; z-index:2147483647;
  max-height:calc(100vh - 32px); overflow:auto; box-shadow:0 20px 50px rgba(0,0,0,.5);
  transform:translateX(calc(100% + 30px)); opacity:0; transition:transform .24s ease, opacity .24s ease; }
#panel.open{ transform:translateX(0); opacity:1; }
</style>

    <div id="pill" class="ap" title="Open ArtifyAD">
      <svg class="ap-logo" viewBox="0 0 46 32" fill="currentColor" aria-hidden="true"><path d="M0.4,27 C0.2,12.5 8.6,0 20.6,0 C31,0 38.8,9 43.2,23.6 L41.6,24 C36.6,11.2 29.6,4.1 20.6,4.1 C12.2,4.1 7,12 6.8,21.6 Z"/><path d="M21.6,8 C23.2,10 24.6,12.8 26.6,17 C28.6,20.4 31,23.2 32.2,25.8 C32,27.8 30.6,29.8 29.3,31 C28.4,29.5 27.4,26.8 26.2,23.6 C25.1,20.4 24,17.6 22.3,14.6 C19.8,17.6 15.8,22 11.6,26.2 C8.8,28.9 6.2,31.2 3.2,31.6 C1.2,31.7 0.2,30 0.2,27 L0.4,21.6 C3,20.2 6.6,19.6 9,18.8 C13.4,16.4 17.8,12.4 21.6,8 Z"/><circle cx="44.9" cy="26.7" r="1.1"/></svg>
      <div class="label">ArtifyAD</div>
      <button type="button" class="ap-x" id="pill-x" title="Hide" aria-label="Hide"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg></button>
    </div>

    <section id="panel" class="ap ap-panel">
  <div class="ap-head">
    <div class="ap-brand"><svg class="ap-logo" viewBox="0 0 46 32" fill="currentColor" aria-hidden="true"><path d="M0.4,27 C0.2,12.5 8.6,0 20.6,0 C31,0 38.8,9 43.2,23.6 L41.6,24 C36.6,11.2 29.6,4.1 20.6,4.1 C12.2,4.1 7,12 6.8,21.6 Z"/><path d="M21.6,8 C23.2,10 24.6,12.8 26.6,17 C28.6,20.4 31,23.2 32.2,25.8 C32,27.8 30.6,29.8 29.3,31 C28.4,29.5 27.4,26.8 26.2,23.6 C25.1,20.4 24,17.6 22.3,14.6 C19.8,17.6 15.8,22 11.6,26.2 C8.8,28.9 6.2,31.2 3.2,31.6 C1.2,31.7 0.2,30 0.2,27 L0.4,21.6 C3,20.2 6.6,19.6 9,18.8 C13.4,16.4 17.8,12.4 21.6,8 Z"/><circle cx="44.9" cy="26.7" r="1.1"/></svg>ArtifyAD</div>
    <button type="button" class="ap-x" id="panel-close" title="Collapse" aria-label="Collapse"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg></button>
  </div>
  <div class="ap-actions">
    <button type="button" class="ap-btn solid" id="dashboard-btn">Dashboard</button>
    <button type="button" class="ap-btn outline" id="upload-btn">Upload Photo</button>
  </div>
  <input type="file" id="file-input" accept="image/*" hidden />

  <div class="ap-drop" id="dropzone" role="button" tabindex="0">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4 4 4M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
    <div>Drag and drop or <u>Click to upload</u></div>
  </div>

  <div id="result-area" hidden>
    <div class="ap-select-wrap">
      <select id="view-select" class="ap-select" aria-label="What to show">
        <option value="original">The picture on its own</option>
        <option value="spatial">Spatial branch (summary)</option>
        <option value="frequency">Frequency analysis (summary)</option>
        <option value="fusion">Combined analysis</option>
      </select>
      <svg class="ap-chev" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 5l4 4 4-4"/></svg>
    </div>
    <div class="ap-stage" id="stage">
      <button type="button" class="ap-remove" id="remove-btn" title="Remove this picture"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>Remove</button>
      <div class="ap-ph" id="placeholder"><svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><circle cx="9" cy="9" r="1.8"/><path d="M20.5 15.5 15 10l-9.5 10"/></svg></div>
      <div class="ap-spin" id="spinner"></div>
      <img id="img-original" alt="The picture being checked" />
      <img id="img-heatmap" alt="Evidence map" />
    </div>
    <div class="ap-verdict" id="verdict"></div>
    <div class="ap-why" id="reading" hidden><b>Forensic summary</b> <div id="reading-text"></div><span class="ap-more">The full reading is on the Dashboard.</span></div>
    <p class="ap-note" id="viewnote" hidden></p>
  </div>
  <p class="ap-offline" id="offline" hidden>The system is currently offline.</p>

  <div class="ap-foot">
    <div class="l1">System had a wrong prediction? <a id="report-link">Report it here.</a></div>
    <div class="l2" id="hint">Right-click an image on a page to analyze it here.</div>
  </div>
    </section>
  `;

  const $ = (id) => shadow.getElementById(id);
  const pill = $('pill'), panel = $('panel');
  const stage = $('stage'), placeholder = $('placeholder'), spinner = $('spinner');
  const imgOriginal = $('img-original'), imgHeatmap = $('img-heatmap');
  const viewSelect = $('view-select');
  const reading = $('reading'), readingText = $('reading-text'), viewNote = $('viewnote');
  const verdict = $('verdict'), dropzone = $('dropzone');
  const resultArea = $('result-area'), offline = $('offline'), hint = $('hint');
  const fileInput = $('file-input');
  let lastResult = null;
  let runId = 0;   // a result that lands after Remove or a newer picture is dropped

  const normalize = (v) => {
    if(!v) return '';
    if(v.startsWith('data:')||v.startsWith('http://')||v.startsWith('https://')) return v;
    if(v.startsWith('/9j/')||v.startsWith('iVBOR')||v.startsWith('R0lGOD')) return `data:image/png;base64,${v}`;
    return v;
  };

  function showPicture(on){
    dropzone.hidden = on;
    resultArea.hidden = !on;
    hint.textContent = on ? 'Right-click an image on a page to analyze again.'
                          : 'Right-click an image on a page to analyze it here.';
  }
  /* What a drag from a web page carries. On many sites (Pinterest, Google
   * Images) a picture sits inside a link, so the plain URL of the drag is the
   * link's page, not the picture. The picture's own address is in the dragged
   * HTML, so that is read first. */
  function droppedImageUrl(dt){
    const html = dt.getData('text/html');
    if(html){
      const m = html.match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i);
      if(m) return m[1].replace(/&amp;/g, '&');
    }
    return dt.getData('text/uri-list') || dt.getData('text/plain');
  }

  /* Server and network errors in words a user can act on. */
  function friendlyError(msg){
    if(/failed to fetch|networkerror|load failed/i.test(msg))
      return { text: 'Failed to Fetch', offline: true };
    if(/could not read image|cannot identify image/i.test(msg))
      return { text: "That link isn't a picture. Right-click the image and choose "
                    + "\u201cAnalyze with ArtifyAD\u201d, or save it and use Upload Photo.", offline: false };
    return { text: msg.replace(/^\{"error":\s*"?|"?\}$/g, ''), offline: false };
  }

  /* After the extension is reloaded, an overlay already on the page is cut off
   * from it: it still draws, but its messages go nowhere. Say so instead of
   * failing silently. */
  function toExtension(msg){
    try {
      if(!chrome.runtime?.id) return false;
      const sent = chrome.runtime.sendMessage(msg);
      if(sent && sent.catch) sent.catch(() => {});
      return true;
    } catch(e){ return false; }
  }
  function showDisconnected(){
    showPicture(true);
    verdict.className = 'ap-verdict show error';
    verdict.textContent = 'ArtifyAD was updated. Refresh this page (F5) to reconnect.';
    offline.hidden = true;
  }

  function showFailure(e){
    const msg = String((e && e.message) || e || 'unknown error');
    const f = friendlyError(msg);
    verdict.className = 'ap-verdict show error';
    verdict.textContent = 'Error: ' + f.text;
    offline.hidden = !f.offline;
  }

  function openPanel(){ host.style.display='block'; pill.style.display='none'; panel.classList.add('open'); }
  function collapse(){ panel.classList.remove('open'); pill.style.display='flex'; }
  function hideAll(){ panel.classList.remove('open'); host.style.display='none'; }

  // Same view logic as the popup. Both surfaces read `views` off one response,
  // so they cannot end up offering different pictures under one name.
  function applyView(){
    const v = viewSelect ? viewSelect.value : 'original';
    if(v === 'original' || !lastResult){
      imgHeatmap.style.display = 'none';
      imgOriginal.style.display = imgOriginal.src ? 'block' : 'none';
      placeholder.style.display = imgOriginal.src ? 'none' : 'block';
      viewNote.hidden = true;
      return;
    }
    const view = (lastResult.views || {})[v];
    if(!view){
      // The response did not carry this view. Clear the stage rather than
      // leaving the PREVIOUS heatmap up, which would show one view's picture
      // under another view's name.
      imgHeatmap.style.display = 'none';
      imgOriginal.style.display = 'none';
      placeholder.style.display = 'block';
      viewNote.hidden = false;
      viewNote.textContent = 'This view was not returned for this image.';
      return;
    }
    imgHeatmap.src = normalize(view.map);
    imgHeatmap.style.display = 'block';
    imgOriginal.style.display = 'none';
    placeholder.style.display = 'none';
    viewNote.hidden = false;
    viewNote.textContent = (view.is_summary ? 'Summary view. ' : '')
      + view.label + '. Covers ' + view.covers + '.';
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
    lines.forEach(t => { const li = document.createElement('li'); li.textContent = t; ul.append(li); });
    el.append(ul);
  }

  function render(result){
    if(!result) return;
    lastResult = result;
    // Read the same field the popup and dashboard read.
    const isAI = String(result.verdict || result.prediction || '')
                   .toLowerCase().includes('ai');
    verdict.className = 'ap-verdict show ' + (isAI?'ai':'real');
    verdict.innerHTML = '';
    verdict.append(isAI ? 'AI-generated' : 'Human-made');
    const pct = document.createElement('span');
    pct.className = 'ap-pct';
    pct.textContent = (Number(result.confidence??0)*100).toFixed(1) + '%';
    verdict.append(pct);
    offline.hidden = true;
    // The summary is one paragraph. An older saved result may hold a
    // bulleted reading instead, which is still drawn as a list.
    if(result.summary && !String(result.summary).includes('\n')) readingText.textContent = result.summary;
    else fillReading(readingText, result.summary || result.assembly || '');
    reading.hidden = !readingText.textContent;
    reading.title = readingText.textContent;
    applyView();
  }

  /* The overlay runs inside the web page, which cannot rely on reaching
   * chrome.storage.session itself. The background worker stores the picture
   * and result for it, and hands them back when the overlay is reopened, so
   * the dashboard and popup always see what the overlay analysed. */
  // After the extension is reloaded this overlay is cut off from it. The
  // result still shows here; the footer says to refresh so the Dashboard and
  // popup can see it too, instead of a warning landing on the Errors page.
  function saveLast(image, result){
    if(!toExtension({ action: 'save_last', image, result }))
      hint.textContent = 'ArtifyAD was updated. Refresh this page (F5) to sync with the Dashboard.';
  }
  function getLast(cb){
    try { chrome.runtime.sendMessage({ action: 'get_last' }, (r) => cb(r || {})); }
    catch(e){ cb({}); }
  }

  async function toDataUrl(src){
    if(!src) throw new Error('no image');
    if(src.startsWith('data:')) return src;
    const r = await fetch(src, { mode:'cors', credentials:'omit' });
    if(!r.ok) throw new Error(`fetch ${r.status}`);
    const blob = await r.blob();
    return await new Promise((res,rej)=>{ const fr=new FileReader(); fr.onloadend=()=>res(fr.result); fr.onerror=rej; fr.readAsDataURL(blob); });
  }

  async function analyze(src){
    const id = ++runId;
    openPanel();
    showPicture(true);
    verdict.className = 'ap-verdict';
    offline.hidden = true;
    imgOriginal.src = normalize(src); imgOriginal.style.display='block';
    imgHeatmap.src=''; imgHeatmap.style.display='none'; placeholder.style.display='none';
    lastResult = null; viewSelect.value = 'original';
    reading.hidden = true; viewNote.hidden = true;
    spinner.classList.add('active');
    try{
      let payload = imgOriginal.src;
      if(!payload.startsWith('data:')){ try{ payload = await toDataUrl(payload); }catch{} }
      const resp = await chrome.runtime.sendMessage({ action: 'detect_online', image: payload });
      if(!resp || resp.error) throw new Error((resp && resp.error) || 'Failed to fetch');
      payload = resp.image;
      const result = resp.result;
      if(id !== runId) return;
      render(result);
      saveLast(payload, result);
    }catch(e){ if(id === runId) showFailure(e); }
    finally{ if(id === runId) spinner.classList.remove('active'); }
  }

  /* Back to the empty upload box. The background worker drops the stored
   * picture too, so the popup and the Home page do not bring it back. */
  function clearPicture(){
    runId++;
    lastResult = null;
    spinner.classList.remove('active');
    imgOriginal.removeAttribute('src'); imgOriginal.style.display = 'none';
    imgHeatmap.removeAttribute('src');  imgHeatmap.style.display = 'none';
    placeholder.style.display = 'block';
    verdict.className = 'ap-verdict';
    reading.hidden = true; viewNote.hidden = true; offline.hidden = true;
    viewSelect.value = 'original';
    showPicture(false);
    toExtension({ action: 'clear_last' });
  }

  imgOriginal.addEventListener('error', () => {
    if(!imgOriginal.getAttribute('src')) return;
    imgOriginal.style.display = 'none';
    placeholder.style.display = 'block';
  });

  // interactions
  pill.addEventListener('click', (e)=>{ if(e.target.id!=='pill-x') openPanel(); });
  $('pill-x').addEventListener('click', (e)=>{ e.stopPropagation(); hideAll(); });
  $('panel-close').addEventListener('click', collapse);
  $('dashboard-btn').addEventListener('click', ()=> {
    if(!toExtension({action:'open_dashboard'})) showDisconnected();
  });
  $('report-link').addEventListener('click', ()=> {
    if(!toExtension({action:'open_contact'})) showDisconnected();
  });
  const pickFile = () => fileInput.click();
  $('upload-btn').addEventListener('click', pickFile);
  $('remove-btn').addEventListener('click', clearPicture);
  dropzone.addEventListener('click', pickFile);
  dropzone.addEventListener('keydown', (e)=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); pickFile(); } });
  fileInput.addEventListener('change', (e)=>{
    const file = e.target.files?.[0]; e.target.value = '';
    if(file){ const fr=new FileReader(); fr.onload=(ev)=>analyze(ev.target.result); fr.readAsDataURL(file); }
  });
  viewSelect.addEventListener('change', applyView);

  [dropzone, stage].forEach(el => {
    el.addEventListener('dragover', (e)=>{ e.preventDefault(); el.classList.add('hover'); });
    el.addEventListener('dragleave', ()=> el.classList.remove('hover'));
    el.addEventListener('drop', async (e)=>{
      e.preventDefault(); el.classList.remove('hover');
      const file = e.dataTransfer?.files?.[0];
      if(file){ const fr=new FileReader(); fr.onload=(ev)=>analyze(ev.target.result); fr.readAsDataURL(file); return; }
      const url = droppedImageUrl(e.dataTransfer);
      if(url) analyze(url);
    });
  });

  // messages from background / popup
  chrome.runtime.onMessage.addListener((msg)=>{
    if(msg.action==='OPEN_OVERLAY' || msg.action==='WAKE_UP'){
      openPanel();
      getLast(({lastImage,lastResult})=>{
        if(lastImage){ showPicture(true); imgOriginal.src=normalize(lastImage); imgOriginal.style.display='block'; placeholder.style.display='none'; }
        if(lastResult) render(lastResult);
        viewSelect.value = 'original';
        applyView();
      });
    }
    if(msg.action==='OPEN_OVERLAY_AND_ANALYZE' && msg.imageUrl){ analyze(msg.imageUrl); }
  });

  try { chrome.storage.onChanged.addListener((changes, area)=>{
    if(area!=='session') return;
    if(changes.lastImage?.newValue){ showPicture(true); imgOriginal.src=normalize(changes.lastImage.newValue); imgOriginal.style.display='block'; placeholder.style.display='none'; }
    if(changes.lastResult?.newValue) render(changes.lastResult.newValue);
  }); } catch(e){}

  // start collapsed (pill visible)
  host.style.display='block';
  collapse();
  console.log('ArtifyAD overlay ready, look for the tab on the right edge.');
}
