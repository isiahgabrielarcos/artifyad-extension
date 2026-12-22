// Background service worker for Artify Extension
// Firefox loads config.js from the manifest instead.
if(typeof importScripts === 'function') importScripts('config.js');

// ANALYSED IMAGES ARE NOT RETAINED.
//
// Chapter 3: input images sent for analysis "are not downloaded or saved by
// the system ... Afterwards, it is not stored or retained." The picture being
// analysed, and the result that carries heatmaps composited onto it, have to
// pass between the context menu, the on-page overlay, the popup and the
// dashboard, so they are kept in chrome.storage.SESSION: held in memory and
// discarded when the browser closes. chrome.storage.local, which an earlier
// revision used, writes to disk and survives restarts -- which is retaining
// the image.
//
// Content scripts cannot reach session storage by default, so access is
// widened here once, and anything an earlier version left on disk is removed.
function sessionSetup(){
  try {
    chrome.storage.session.setAccessLevel({
      accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
  } catch(e){}
  try { chrome.storage.local.remove(['lastImage', 'lastResult']); } catch(e){}
}
sessionSetup();
chrome.runtime.onStartup.addListener(sessionSetup);

chrome.runtime.onInstalled.addListener(() => {
  sessionSetup();
  chrome.contextMenus.create({
    id: "analyzeImage",
    title: "Analyze with ArtifyAD",
    contexts: ["image"]
  });
  console.log("Artify Extension installed");
});

/* Tabs opened before the extension was (re)loaded, and pages Chrome keeps
 * extensions out of (chrome://, the Web Store), have no overlay listening.
 * Sending to them rejects with "Receiving end does not exist"; that is caught
 * here instead of surfacing as an uncaught error. */
function sendToTab(tabId, msg, onMissing){
  chrome.tabs.sendMessage(tabId, msg).catch(() => { if(onMissing) onMissing(); });
}

/* No overlay to show the result in: check the picture on the Home page
 * instead. Home classifies a stored picture that has no stored result. */
function analyzeOnHome(imageUrl){
  chrome.storage.session.remove('lastResult', () => {
    chrome.storage.session.set({ lastImage: imageUrl }, () =>
      chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") }));
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "analyzeImage" || !tab?.id) return;

  chrome.storage.session.set({ lastImage: info.srcUrl });

  sendToTab(tab.id, {
    action: "OPEN_OVERLAY_AND_ANALYZE",
    imageUrl: info.srcUrl
  }, () => analyzeOnHome(info.srcUrl));
});

// ---- last picture + result, stored on behalf of the on-page overlay -------
// chrome.storage.session holds 10 MB. A large picture plus its heatmaps can go
// over that, and a failed write left the dashboard with nothing to show. So:
// try everything; if it does not fit, store a 1600 px copy of the picture with
// the result; if that still does not fit, store only the smaller picture and
// the dashboard analyses it again when opened.
async function shrinkImage(src, max){
  if(!src || !String(src).startsWith('data:')) return src;
  const bmp = await createImageBitmap(await (await fetch(src)).blob());
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result); r.onerror = rej;
    r.readAsDataURL(blob);
  });
}
async function saveLast(image, result){
  const S = chrome.storage.session;
  try { await S.set({ lastImage: image, lastResult: result }); return 'full'; } catch(e){}
  let small = image;
  try { small = await shrinkImage(image, 1600); } catch(e){}
  try { await S.set({ lastImage: small, lastResult: result }); return 'smaller picture'; } catch(e){}
  try { await S.remove('lastResult'); await S.set({ lastImage: small }); return 'picture only'; }
  catch(e){ return 'failed: ' + e.message; }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "save_last") {
    saveLast(request.image, request.result).then((how) => sendResponse({ ok: true, how }));
    return true;
  }
  if (request.action === "get_last") {
    chrome.storage.session.get(["lastImage", "lastResult"]).then(sendResponse,
      () => sendResponse({}));
    return true;
  }

  if (request.action === "clear_last") {
    chrome.storage.session.remove(["lastImage", "lastResult"]).then(
      () => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === "open_contact") {
    chrome.tabs.create({ url: chrome.runtime.getURL("contact.html") });
  }

  if (request.action === "open_dashboard") {
    chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  }

  if (request.action === "open_overlay") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs?.[0];
      if (!tab?.id) return;
      sendToTab(tab.id, { action: "OPEN_OVERLAY" });
    });
  }

  if (request.action === "analyze_image") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs?.[0];
      if (!tab?.id) return;
      sendToTab(tab.id, {
        action: "OPEN_OVERLAY_AND_ANALYZE",
        imageUrl: request.imageData
      }, () => analyzeOnHome(request.imageData));
    });
  }

  return true;
});

console.log("Artify background service worker loaded");


// A request made from inside a web page carries that page's address, and the
// online service answers only the extension. The on-page overlay therefore
// asks this worker to send the picture for it.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if(request.action !== 'detect_online') return;
  (async () => {
    try {
      const image = await artifyadAsData(request.image);
      const r = await fetch(ARTIFYAD_SERVER + '/detect', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, overlay: true })
      });
      if(!r.ok) return sendResponse({ error: (await r.text()) || ('HTTP ' + r.status) });
      sendResponse({ image, result: await r.json() });
    } catch(e){ sendResponse({ error: e.message || String(e) }); }
  })();
  return true;
});
