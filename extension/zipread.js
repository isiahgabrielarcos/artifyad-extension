/* Shared zip reading and label parsing.
 *
 * BATCH and BLOCK both take a .zip of pictures with an optional labels file,
 * and both need the same reader. It lives here so the two pages cannot drift
 * on what counts as an image, how a label is parsed, or which file wins.
 *
 * The extension's CSP is script-src 'self', so no zip library can be pulled
 * from a CDN, and vendoring one for a format this small is not worth the
 * bytes. This reads the central directory directly and hands deflated entries
 * to DecompressionStream, which Chrome has had since 103.
 */

// ZIP record signatures, as read little-endian with getUint32(..., true).
// They were used below but never defined, so every .zip failed with a
// ReferenceError before a single entry was read.
const SIG_EOCD  = 0x06054b50;   // end of central directory record
const SIG_CD    = 0x02014b50;   // central directory file header
const SIG_LOCAL = 0x04034b50;   // local file header

async function inflateRaw(bytes){
  if(typeof DecompressionStream === 'undefined'){
    throw new Error('This browser cannot unpack compressed .zip entries. '
                  + 'Use the loose image folder instead.');
  }
  const stream = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(file){
  const buf = await file.arrayBuffer();
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // The end-of-central-directory record is last, but a trailing comment can
  // push it back by up to 64 KB, so it is found by scanning backwards.
  let eocd = -1;
  const floor = Math.max(0, buf.byteLength - (0xFFFF + 22));
  for(let i = buf.byteLength - 22; i >= floor; i--){
    if(dv.getUint32(i, true) === SIG_EOCD){ eocd = i; break; }
  }
  if(eocd < 0) throw new Error('That does not look like a .zip file.');

  const count = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  if(count === 0xFFFF || cdOff === 0xFFFFFFFF){
    throw new Error('Zip64 archives are not supported. Re-zip the folder, or '
                  + 'use "Choose a folder" instead.');
  }

  const entries = [];
  let p = cdOff;
  for(let i = 0; i < count; i++){
    if(dv.getUint32(p, true) !== SIG_CD){
      throw new Error('The archive’s index is damaged at entry ' + (i + 1) + '.');
    }
    const flags  = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize  = dv.getUint32(p + 20, true);
    const nlen   = dv.getUint16(p + 28, true);
    const elen   = dv.getUint16(p + 30, true);
    const clen   = dv.getUint16(p + 32, true);
    const lho    = dv.getUint32(p + 42, true);
    // Bit 11 means the name is UTF-8. Without it the spec says CP437, but
    // every modern writer sets it, and UTF-8 degrades to ASCII identically.
    const name = new TextDecoder('utf-8')
      .decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if(flags & 0x1) throw new Error('Encrypted archives are not supported.');
    if(name.endsWith('/')) continue;                 // a directory entry
    if(name.startsWith('__MACOSX/')) continue;       // macOS resource forks
    if(name.split('/').pop().startsWith('._')) continue;
    entries.push({ name, method, csize, lho });
  }

  const out = [];
  for(const e of entries){
    if(dv.getUint32(e.lho, true) !== SIG_LOCAL){
      throw new Error('The archive is damaged around "' + e.name + '".');
    }
    // The local header repeats the name and carries its OWN extra field,
    // which is often a different length from the one in the index.
    const nlen = dv.getUint16(e.lho + 26, true);
    const elen = dv.getUint16(e.lho + 28, true);
    const start = e.lho + 30 + nlen + elen;
    const raw = u8.subarray(start, start + e.csize);
    let bytes;
    if(e.method === 0) bytes = raw;
    else if(e.method === 8) bytes = await inflateRaw(raw);
    else throw new Error('"' + e.name + '" uses a compression method this '
                       + 'reader does not handle (method ' + e.method + ').');
    out.push({ name: e.name, bytes });
  }
  return out;
}

/* ======================================================================== *
 *  ground truth
 * ======================================================================== */

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
               webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif',
               avif: 'image/avif' };
function mimeFor(path){
  return MIME[(path.split('.').pop() || '').toLowerCase()] || '';
}
const AI_DIR    = new Set(['ai', 'ai_generated', 'ai-generated', 'aigenerated',
                           'fake', 'generated', 'synthetic']);
const HUMAN_DIR = new Set(['human', 'human_made', 'human-made', 'humanmade',
                           'real', 'authentic', 'artist']);

function isImageName(path, mime){
  if(mime && mime.startsWith('image/')) return true;
  return IMAGE_EXT.test(path);
}
function baseName(path){ return path.split(/[\\/]/).pop(); }

/** 1 = AI, 0 = human, null = not stated. Never guessed from model output. */
function labelFromPath(path){
  const parts = path.toLowerCase().split(/[\\/]/);
  const file = parts.pop();
  for(const seg of parts){
    if(AI_DIR.has(seg)) return 1;
    if(HUMAN_DIR.has(seg)) return 0;
  }
  if(/^(ai|fake|gen|synthetic)[-_]/.test(file)) return 1;
  if(/^(human|real)[-_]/.test(file)) return 0;
  return null;
}

function parseLabelValue(v){
  const s = String(v || '').trim().toLowerCase();
  if(s === '1' || s === 'ai' || s === 'fake' || s === 'generated') return 1;
  if(s === '0' || s === 'human' || s === 'real') return 0;
  return null;
}

/** A labels.csv wins over any folder or filename rule. Rows are matched on the
 *  full relative path first and on the bare filename second, so a csv written
 *  against either convention works. */
function parseLabelsCsv(text){
  const map = new Map();
  text.split(/\r?\n/).forEach(line => {
    line = line.trim();
    if(!line || line.startsWith('#')) return;
    const cells = line.split(',');
    if(cells.length < 2) return;
    const key = cells[0].trim();
    if(/^path$/i.test(key)) return;                 // header row
    const lab = parseLabelValue(cells[1]);
    if(lab === null) return;
    map.set(key.toLowerCase().replace(/\\/g, '/'), lab);
    map.set(baseName(key).toLowerCase(), lab);
  });
  return map;
}

/* ======================================================================== *
 *  building the queue
 * ======================================================================== */

/** Deterministic, but interleaved: the queue is sorted by path, then the AI,
 *  human and unlabelled groups are dealt round-robin. The final numbers do not
 *  depend on order; the RUNNING ones do, and taking a whole class first would
 *  show a meaningless 100% recall for the first half of the run. */

/* ---------------------------------------------------------------- queueing
 *
 * Turning a list of {path, blob} into a list of analysable items, with no DOM
 * of its own. BATCH and BLOCK both need this and they render it differently,
 * so the collecting lives here and each page does its own reporting.
 *
 * An earlier revision left this inside batch.js, where it also wrote to that
 * page's counters. The BLOCK page called it and got a reference error, because
 * batch.js is not loaded there -- the reason it is a pure function now.
 */
function collectImages(raw, labelMap){
  const items = [];
  raw.forEach(r => {
    const path = r.path.replace(/\\/g, '/');
    if(!isImageName(path, r.blob.type)) return;
    let label = null;
    if(labelMap){
      label = labelMap.has(path.toLowerCase()) ? labelMap.get(path.toLowerCase())
            : labelMap.has(baseName(path).toLowerCase())
              ? labelMap.get(baseName(path).toLowerCase()) : null;
    }
    if(label === null) label = labelFromPath(path);
    items.push({ path, name: baseName(path), blob: r.blob, label });
  });
  return items;
}

/** Pull the label and provenance sidecars out of a {path, blob} list.
 *  Returns {labels, provenance, images} without reading any DOM. */
async function splitSidecars(raw, parseProv){
  let labels = null, provenance = null;
  const images = [];
  for(const r of raw){
    const n = baseName(r.path).toLowerCase();
    if(n === 'labels.csv'){
      try { labels = parseLabelsCsv(await r.blob.text()); } catch(e){}
      continue;
    }
    if(n === 'provenance.csv'){
      try { provenance = parseProv(await r.blob.text()); } catch(e){}
      continue;
    }
    images.push(r);
  }
  return { labels, provenance, images };
}
