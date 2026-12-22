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
  const S = chrome.storage.session;
  try { await S.set({ lastImage: image, lastResult: result }); return; } catch(e){}
  let small = image;
  try { small = await shrinkImage(image, 1600); } catch(e){}
  try { await S.set({ lastImage: small, lastResult: result }); return; } catch(e){}
  try { await S.remove('lastResult'); await S.set({ lastImage: small }); } catch(e){}
}

const BACKEND_URL = ARTIFYAD_SERVER;
const REPORT_URL = chrome.runtime.getURL('contact.html'); // the Contact page's feedback form

const $ = (id) => document.getElementById(id);
const dropzone = $('dropzone');
const fileInput = $('file-input');
const resultArea = $('result-area');
const stage = $('stage');
const placeholder = $('placeholder');
const spinner = $('spinner');
const imgOriginal = $('img-original');
const imgHeatmap = $('img-heatmap');
const viewSelect = $('view-select');
const reading = $('reading');
const readingText = $('reading-text');
const viewNote = $('viewnote');
const verdict = $('verdict');
const offline = $('offline');
const hint = $('hint');
let lastResult = null;
let runId = 0;   // a result that lands after Remove or a newer picture is dropped

function normalizeSrc(v){
  if(!v) return '';
  if(v.startsWith('data:')||v.startsWith('http://')||v.startsWith('https://')) return v;
  if(v.startsWith('/9j/')||v.startsWith('iVBOR')||v.startsWith('R0lGOD')) return `data:image/png;base64,${v}`;
  return v;
}

/* Empty: the big upload box. With a picture: the view picker, the picture
 * and the verdict take its place. */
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

function showFailure(e){
  const msg = String((e && e.message) || e || 'unknown error');
  const f = friendlyError(msg);
  verdict.className = 'ap-verdict show error';
  verdict.textContent = 'Error: ' + f.text;
  offline.hidden = !f.offline;
}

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
    // Same rule as the overlay: never leave one view's picture on screen
    // labelled as another's.
    imgHeatmap.style.display = 'none';
    imgOriginal.style.display = 'none';
    placeholder.style.display = 'block';
    viewNote.hidden = false;
    viewNote.textContent = 'This view was not returned for this image.';
    return;
  }
  imgHeatmap.src = normalizeSrc(view.map);
  imgHeatmap.style.display = 'block';
  imgOriginal.style.display = 'none';
  placeholder.style.display = 'none';
  viewNote.hidden = false;
  viewNote.textContent = (view.is_summary ? 'Summary view. ' : '')
    + view.label + '. Covers ' + view.covers + '.';
}

function renderResult(result){
  if(!result) return;
  lastResult = result;
  // Read the same field the dashboard reads. These two surfaces show the same
  // response and must never disagree about it.
  const isAI = String(result.verdict || result.prediction || '')
                 .toLowerCase().includes('ai');
  const conf = Number(result.confidence ?? 0) * 100;
  verdict.className = 'ap-verdict show ' + (isAI ? 'ai' : 'real');
  verdict.innerHTML = '';
  verdict.append(isAI ? 'AI-generated' : 'Human-made');
  const pct = document.createElement('span');
  pct.className = 'ap-pct';
  pct.textContent = conf.toFixed(1) + '%';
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

async function analyze(dataUrl){
  const id = ++runId;
  showPicture(true);
  verdict.className = 'ap-verdict';
  offline.hidden = true;
  imgOriginal.src = normalizeSrc(dataUrl);
  imgOriginal.style.display = 'block';
  imgHeatmap.src = '';
  imgHeatmap.style.display = 'none';
  placeholder.style.display = 'none';
  if(viewSelect) viewSelect.value = 'original';
  reading.hidden = true;
  viewNote.hidden = true;
  spinner.classList.add('active');
  try{
    const resp = await fetch(`${BACKEND_URL}/detect`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ image: await artifyadAsData(imgOriginal.src), overlay: true })
    });
    if(!resp.ok){ throw new Error((await resp.text().catch(()=>'')) || `HTTP ${resp.status}`); }
    const result = await resp.json();
    if(id !== runId) return;
    renderResult(result);
    await saveLast(imgOriginal.src, result);
    chrome.runtime.sendMessage({ action: 'open_overlay' }); // sync the on-page overlay
  }catch(e){
    if(id === runId) showFailure(e);
  }finally{
    if(id === runId) spinner.classList.remove('active');
  }
}

/* Back to the empty upload box. The stored picture goes too, so it does not
 * come back the next time the popup or the Home page opens. */
function clearPicture(){
  runId++;
  lastResult = null;
  spinner.classList.remove('active');
  imgOriginal.removeAttribute('src'); imgOriginal.style.display = 'none';
  imgHeatmap.removeAttribute('src');  imgHeatmap.style.display = 'none';
  placeholder.style.display = 'block';
  verdict.className = 'ap-verdict';
  reading.hidden = true; viewNote.hidden = true; offline.hidden = true;
  if(viewSelect) viewSelect.value = 'original';
  showPicture(false);
  chrome.storage.session.remove(['lastImage', 'lastResult']);
}

function handleFile(file){
  if(!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => analyze(ev.target.result);
  reader.readAsDataURL(file);
}

function wireDrop(el){
  ['dragover','dragenter'].forEach(ev => el.addEventListener(ev, (e)=>{ e.preventDefault(); el.classList.add('hover'); }));
  ['dragleave','dragend'].forEach(ev => el.addEventListener(ev, ()=> el.classList.remove('hover')));
  el.addEventListener('drop', (e) => {
    e.preventDefault(); el.classList.remove('hover');
    const file = e.dataTransfer?.files?.[0];
    if(file){ handleFile(file); return; }
    const url = droppedImageUrl(e.dataTransfer);
    if(url) analyze(url);
  });
}

imgOriginal.addEventListener('error', () => {
  if(!imgOriginal.getAttribute('src')) return;
  imgOriginal.style.display = 'none';
  placeholder.style.display = 'block';
});

// ── interactions ──────────────────────────────────────────────
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); fileInput.click(); } });
$('upload-btn').addEventListener('click', () => fileInput.click());
$('remove-btn').addEventListener('click', clearPicture);
fileInput.addEventListener('change', (e) => { handleFile(e.target.files?.[0]); e.target.value = ''; });
wireDrop(dropzone);
wireDrop(stage);

$('dashboard-btn').addEventListener('click', () => chrome.runtime.sendMessage({ action:'open_dashboard' }));
$('close-btn').addEventListener('click', () => window.close());
$('report-link').addEventListener('click', () => chrome.tabs.create({ url: REPORT_URL }));
if(viewSelect) viewSelect.addEventListener('change', applyView);

// ── health + restore last state ───────────────────────────────
(async function health(){
  try{
    const r = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(90000) });
    if(!r.ok) throw 0;
  }catch{ offline.hidden = false; }
})();

chrome.storage.session.get(['lastImage','lastResult'], ({lastImage,lastResult}) => {
  if(lastImage){
    showPicture(true);
    imgOriginal.src = normalizeSrc(lastImage); imgOriginal.style.display='block'; placeholder.style.display='none';
  }
  if(lastResult){ renderResult(lastResult); }
});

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
