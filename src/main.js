import { CONFIG } from './config.js';
import { activateAds } from './ads.js';
import * as modelStore from './model-store.js';
import * as mt from './mask-tools.js';
import * as fx from './extras.js';

/* =========================================================================
   DOM
   ========================================================================= */
const $ = (id) => document.getElementById(id);
const views = { upload: $('uploadView'), processing: $('processingView'), editor: $('editorView') };
const fileInput = $('fileInput');
const dropZone = $('dropZone');
const modelSelect = $('modelSelect');
const viewCanvas = $('viewCanvas');
const viewCtx = viewCanvas.getContext('2d');
const stage = $('stage');
const brushCursor = $('brushCursor');

/* =========================================================================
   State
   ========================================================================= */
let W = 0, H = 0;
let fileName = 'image';
let originalCanvas, maskCanvas, aiMaskCanvas, fgCanvas, bgCanvas;
let originalPixels = null;           // cached ImageData for the magic wand
let fgDirty = true;
let renderQueued = false;
let comparing = false;

let bg = { type: 'transparent', color: '#ffffff', image: null, blur: 12 };
let tool = 'erase';
let wandMode = 'remove';
let zoom = 1;
let fitMode = true;

const history = [];
const future = [];
const MAX_HISTORY = 15;

/* =========================================================================
   Helpers
   ========================================================================= */
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function ctxOf(c) {
  return c.getContext('2d', { willReadFrequently: false });
}

let toastTimer;
function toast(msg, isError = false, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function showView(name) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  requestAnimationFrame(() => activateAds(views[name]));
}

const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode etc. */ } },
};

async function decodeImage(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* fall back */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read this image.')); };
    img.src = url;
  });
}

function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export failed'))), type, quality)
  );
}

/* =========================================================================
   Upload
   ========================================================================= */
const savedModel = storage.get('bg_model');
if (savedModel && [...modelSelect.options].some((o) => o.value === savedModel)) modelSelect.value = savedModel;
modelSelect.addEventListener('change', () => storage.set('bg_model', modelSelect.value));

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleFile(fileInput.files[0]);
});
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
['dragenter', 'dragover'].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => { e.preventDefault(); dropZone.classList.add('dragover'); })
);
['dragleave', 'drop'].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => { e.preventDefault(); dropZone.classList.remove('dragover'); })
);
dropZone.addEventListener('drop', (e) => {
  const f = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
  if (f) handleFile(f);
});
// Stop the browser opening a file dropped outside the zone
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

window.addEventListener('paste', (e) => {
  if (views.upload.hidden) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (item) handleFile(item.getAsFile());
});

let uncertainRegions = [];
let startTab = ['passport', 'sticker'].includes(location.hash.slice(1)) ? location.hash.slice(1) : null;

async function handleFile(file) {
  uncertainRegions = [];
  if (!file || !file.type.startsWith('image/')) {
    toast('Please choose a PNG, JPG or WebP image.', true);
    return;
  }
  fileName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';

  let img;
  try {
    img = await decodeImage(file);
  } catch (err) {
    toast('Could not read this image. Try a PNG or JPG.', true);
    return;
  }

  const srcW = img.width, srcH = img.height;
  const scale = Math.min(1, CONFIG.MAX_SIDE / Math.max(srcW, srcH));
  W = Math.max(1, Math.round(srcW * scale));
  H = Math.max(1, Math.round(srcH * scale));

  originalCanvas = makeCanvas(W, H);
  const octx = originalCanvas.getContext('2d', { willReadFrequently: true });
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(img, 0, 0, W, H);
  if (img.close) img.close();
  originalPixels = null;

  maskCanvas = makeCanvas(W, H);
  aiMaskCanvas = makeCanvas(W, H);
  fgCanvas = makeCanvas(W, H);
  bgCanvas = makeCanvas(W, H);
  viewCanvas.width = W;
  viewCanvas.height = H;
  history.length = 0;
  future.length = 0;
  updateHistoryButtons();

  // Processing screen
  const previewUrl = URL.createObjectURL(file);
  $('processingPreview').src = previewUrl;
  $('processingPreview').onload = () => URL.revokeObjectURL(previewUrl);
  setProgress(null, 'Loading AI model…');
  showView('processing');

  let nextTab = startTab || 'bg';
  try {
    await runAI();
  } catch (err) {
    console.error(err);
    toast('Automatic removal failed on this device. You can still remove the background manually.', true, 6000);
    // Fallback: fully opaque mask so the user can use the wand / eraser
    const m = ctxOf(aiMaskCanvas);
    m.fillStyle = '#000';
    m.fillRect(0, 0, W, H);
    nextTab = 'edit';
    setTool('wand');
  }

  copyInto(maskCanvas, aiMaskCanvas);
  $('uncertainBar').hidden = !uncertainRegions.length;
  fgDirty = true;
  bg = { ...bg, type: 'transparent' };
  markSwatch('transparent');
  $('blurRow').hidden = true;
  $('sizeLabel').textContent = `${W} × ${H}px`;
  showView('editor');
  // Switch tab only now: the passport/sticker tools need the finished cut-out and a laid-out canvas
  requestAnimationFrame(() => { zoomFit(); switchTab(nextTab); scheduleRender(); });
}

/* =========================================================================
   AI background removal (runs 100% in the browser)
   ========================================================================= */
let removeBackgroundFn = null;

function setProgress(pct, text, sub) {
  const bar = $('progressBar');
  if (pct == null) {
    bar.classList.add('indeterminate');
    bar.style.width = '';
  } else {
    bar.classList.remove('indeterminate');
    bar.style.width = `${Math.round(pct * 100)}%`;
  }
  if (text) $('processingText').textContent = text;
  if (sub !== undefined) $('processingSub').textContent = sub;
}

async function runAI() {
  if (!removeBackgroundFn) {
    // Loaded on demand so the landing page stays light
    const mod = await import('@imgly/background-removal');
    removeBackgroundFn = mod.removeBackground;
  }

  // 1) Make sure the model is stored on this device (downloads only if missing)
  const model = modelSelect.value;
  if (modelStore.supported) {
    try {
      const st = await modelStore.status(model);
      if (!st.saved) {
        const mb = (n) => (n / 1048576).toFixed(0);
        await modelStore.download(model, (d, t) =>
          setProgress(t ? d / t : null, 'Downloading AI model…', `${mb(d)} / ${mb(t)} MB — one-time download, saved on your device.`)
        );
        refreshModelCard();
      }
      await modelStore.waitForController();
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.warn('Could not store model, the library will download it directly', e);
    }
  }
  setProgress(null, 'Loading AI model…', 'Loading from your device…');

  // 2) Run the AI
  const fetches = new Map();
  const config = {
    model,
    device: CONFIG.DEVICE,
    publicPath: modelStore.MODEL_BASE,
    output: { format: 'image/png' },
    progress: (key, current, total) => {
      if (key.startsWith('fetch')) {
        fetches.set(key, { current, total });
        let c = 0, t = 0;
        for (const v of fetches.values()) { c += v.current; t += v.total; }
        const mb = (n) => (n / 1048576).toFixed(0);
        setProgress(t ? c / t : null, 'Downloading AI model…', t ? `${mb(c)} / ${mb(t)} MB — only needed the first time.` : undefined);
      } else {
        setProgress(null, 'Removing background…', 'This usually takes a few seconds.');
      }
    },
  };

  const input = await canvasToBlob(originalCanvas, 'image/png');
  const resultBlob = await removeBackgroundFn(input, config);
  const result = await decodeImage(resultBlob);
  const m = ctxOf(aiMaskCanvas);
  m.clearRect(0, 0, W, H);
  m.drawImage(result, 0, 0, W, H); // only its alpha channel is used as the mask
  if (result.close) result.close();

  // The model never outputs fully solid pixels, so the background shows through slightly.
  // Stretch the alpha: confident areas become solid, faint haze disappears.
  const alpha = mt.readAlpha(aiMaskCanvas);
  mt.levels(alpha, 20, 200);
  mt.writeAlpha(aiMaskCanvas, alpha);
  uncertainRegions = mt.findUncertainRegions(alpha, W, H);
}

/* =========================================================================
   Rendering
   ========================================================================= */
function copyInto(dst, src) {
  const c = ctxOf(dst);
  c.globalCompositeOperation = 'copy';
  c.drawImage(src, 0, 0);
  c.globalCompositeOperation = 'source-over';
}

function updateForeground() {
  const f = ctxOf(fgCanvas);
  f.globalCompositeOperation = 'copy';
  f.drawImage(originalCanvas, 0, 0);
  f.globalCompositeOperation = 'destination-in';
  f.drawImage(maskCanvas, 0, 0);
  f.globalCompositeOperation = 'source-over';
  fgDirty = false;
}

function compose(ctx, { solidFallback = null, preview = false } = {}) {
  ctx.clearRect(0, 0, W, H);
  if (comparing) { ctx.drawImage(originalCanvas, 0, 0); return; }
  if (fgDirty) updateForeground();
  if (preview && currentTab === 'passport') {
    ctx.fillStyle = ppColor; // show the passport background while framing
    ctx.fillRect(0, 0, W, H);
  } else if (bg.type !== 'transparent') {
    ctx.drawImage(bgCanvas, 0, 0);
  } else if (solidFallback) {
    ctx.fillStyle = solidFallback;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.drawImage(fgCanvas, 0, 0);
}

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (!originalCanvas) return;
    compose(viewCtx, { preview: true });
  });
}

/* =========================================================================
   Background options
   ========================================================================= */
function markSwatch(value) {
  document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.bg === value));
}

function buildBackground() {
  const c = ctxOf(bgCanvas);
  c.clearRect(0, 0, W, H);
  if (bg.type === 'color') {
    c.fillStyle = bg.color;
    c.fillRect(0, 0, W, H);
  } else if (bg.type === 'image' && bg.image) {
    // "cover" fit
    const s = Math.max(W / bg.image.width, H / bg.image.height);
    const dw = bg.image.width * s, dh = bg.image.height * s;
    c.imageSmoothingQuality = 'high';
    c.drawImage(bg.image, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } else if (bg.type === 'blur') {
    drawBlurred(c, originalCanvas, bg.blur);
  }
  scheduleRender();
}

let filterSupport = null;
function supportsCanvasFilter() {
  if (filterSupport !== null) return filterSupport;
  try {
    const t = makeCanvas(5, 5);
    const x = t.getContext('2d', { willReadFrequently: true });
    x.filter = 'blur(1px)';
    x.fillRect(2, 2, 1, 1);
    filterSupport = x.getImageData(1, 2, 1, 1).data[3] > 0;
  } catch { filterSupport = false; }
  return filterSupport;
}

function drawBlurred(ctx, src, amount) {
  const radius = (amount / 1000) * Math.max(W, H); // scale blur with image size
  ctx.drawImage(src, 0, 0); // base layer avoids faded edges
  if (supportsCanvasFilter()) {
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(src, 0, 0);
    ctx.filter = 'none';
    return;
  }
  // Fallback (older Safari): progressive downscale then upscale
  const factor = Math.max(2, radius / 2);
  let cur = src, w = W, h = H;
  const targetW = Math.max(1, Math.round(W / factor));
  while (w / 2 > targetW) {
    w = Math.max(1, Math.round(w / 2)); h = Math.max(1, Math.round(h / 2));
    const n = makeCanvas(w, h);
    const nc = n.getContext('2d');
    nc.imageSmoothingQuality = 'high';
    nc.drawImage(cur, 0, 0, w, h);
    cur = n;
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, W, H);
}

document.querySelectorAll('.swatch[data-bg]').forEach((sw) =>
  sw.addEventListener('click', () => {
    const v = sw.dataset.bg;
    bg.type = v === 'transparent' ? 'transparent' : 'color';
    if (bg.type === 'color') bg.color = v;
    markSwatch(v);
    $('blurRow').hidden = true;
    buildBackground();
  })
);
$('colorPicker').addEventListener('input', (e) => {
  bg.type = 'color';
  bg.color = e.target.value;
  markSwatch(null);
  e.target.closest('.swatch').classList.add('active');
  $('blurRow').hidden = true;
  buildBackground();
});
$('bgFileInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    if (bg.image?.close) bg.image.close();
    bg.image = await decodeImage(f);
    bg.type = 'image';
    markSwatch(null);
    $('blurRow').hidden = true;
    buildBackground();
  } catch {
    toast('Could not read that background image.', true);
  }
  e.target.value = '';
});
$('blurBgBtn').addEventListener('click', () => {
  bg.type = 'blur';
  markSwatch(null);
  $('blurRow').hidden = false;
  buildBackground();
});
let blurTimer;
$('blurAmount').addEventListener('input', (e) => {
  bg.blur = +e.target.value;
  clearTimeout(blurTimer);
  blurTimer = setTimeout(buildBackground, 60);
});

/* =========================================================================
   Tabs & tools
   ========================================================================= */
let currentTab = 'bg';
function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => (p.hidden = p.dataset.panel !== name));
  // In the background tab, default to panning so stray clicks don't edit
  stage.dataset.tool = name === 'edit' ? tool : (name === 'crop' || name === 'passport') ? 'crop' : 'move';
  if (name === 'crop' || name === 'passport') enterCrop(name); else exitCrop();
  if (name === 'sticker') refreshSticker();
  scheduleRender();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

function setTool(name) {
  tool = name;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
  document.querySelector('.tool-opts[data-for="brush"]').hidden = !(name === 'erase' || name === 'restore');
  document.querySelector('.tool-opts[data-for="wand"]').hidden = name !== 'wand';
  document.querySelector('.tool-opts[data-for="object"]').hidden = name !== 'object';
  stage.dataset.tool = name;
}
document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('.seg-btn[data-wand]').forEach((b) =>
  b.addEventListener('click', () => {
    wandMode = b.dataset.wand;
    document.querySelectorAll('.seg-btn[data-wand]').forEach((x) => x.classList.toggle('active', x === b));
  })
);
let objectMode = 'keep';
document.querySelectorAll('.seg-btn[data-obj]').forEach((b) =>
  b.addEventListener('click', () => {
    objectMode = b.dataset.obj;
    document.querySelectorAll('.seg-btn[data-obj]').forEach((x) => x.classList.toggle('active', x === b));
  })
);

const brushSize = $('brushSize');
const brushSoft = $('brushSoft');
brushSize.addEventListener('input', () => { $('brushSizeVal').textContent = brushSize.value; });
$('wandTol').addEventListener('input', (e) => { $('tolVal').textContent = e.target.value; });

/* =========================================================================
   Zoom
   ========================================================================= */
function applyZoom(newZoom, anchor) {
  const prev = zoom;
  zoom = Math.min(8, Math.max(0.05, newZoom));
  // keep the point under the cursor (or the centre) still
  const rect = stage.getBoundingClientRect();
  const ax = anchor ? anchor.x - rect.left : rect.width / 2;
  const ay = anchor ? anchor.y - rect.top : rect.height / 2;
  const contentX = stage.scrollLeft + ax;
  const contentY = stage.scrollTop + ay;
  viewCanvas.style.width = `${W * zoom}px`;
  viewCanvas.style.height = `${H * zoom}px`;
  const r = zoom / prev;
  stage.scrollLeft = contentX * r - ax;
  stage.scrollTop = contentY * r - ay;
}
function zoomFit() {
  const pad = 40;
  const z = Math.min((stage.clientWidth - pad) / W, (stage.clientHeight - pad) / H, 1);
  fitMode = true;
  applyZoom(z);
  stage.scrollLeft = 0;
  stage.scrollTop = 0;
}
$('zoomInBtn').addEventListener('click', () => { fitMode = false; applyZoom(zoom * 1.25); });
$('zoomOutBtn').addEventListener('click', () => { fitMode = false; applyZoom(zoom / 1.25); });
$('zoomFitBtn').addEventListener('click', zoomFit);
stage.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  fitMode = false;
  applyZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX, y: e.clientY });
}, { passive: false });
window.addEventListener('resize', () => { if (fitMode && !views.editor.hidden) zoomFit(); });

/* =========================================================================
   History (undo / redo)
   ========================================================================= */
function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
/** Mask-only snapshot (brush / wand edits) */
function snapMask() {
  return { kind: 'mask', mask: cloneCanvas(maskCanvas) };
}
/** Full snapshot (crop / rotate change the image size) */
function snapFull() {
  return { kind: 'full', original: cloneCanvas(originalCanvas), mask: cloneCanvas(maskCanvas), ai: cloneCanvas(aiMaskCanvas) };
}
function pushHistory(entry = snapMask()) {
  history.push(entry);
  if (history.length > MAX_HISTORY) history.shift();
  future.length = 0;
  updateHistoryButtons();
}
function restoreMask(c) {
  copyInto(maskCanvas, c);
  fgDirty = true;
  scheduleRender();
}
function applyEntry(entry) {
  if (entry.kind === 'full') setImageState(entry.original, entry.mask, entry.ai);
  else restoreMask(entry.mask);
}
function undo() {
  if (!history.length) return;
  const entry = history.pop();
  future.push(entry.kind === 'full' ? snapFull() : snapMask());
  applyEntry(entry);
  updateHistoryButtons();
}
function redo() {
  if (!future.length) return;
  const entry = future.pop();
  history.push(entry.kind === 'full' ? snapFull() : snapMask());
  applyEntry(entry);
  updateHistoryButtons();
}

/** Swap in new image/mask canvases (after crop, rotate or undoing them). */
function setImageState(original, mask, ai) {
  originalCanvas = original;
  maskCanvas = mask;
  aiMaskCanvas = ai;
  W = original.width;
  H = original.height;
  fgCanvas = makeCanvas(W, H);
  bgCanvas = makeCanvas(W, H);
  viewCanvas.width = W;
  viewCanvas.height = H;
  originalPixels = null;
  fgDirty = true;
  $('sizeLabel').textContent = `${W} × ${H}px`;
  buildBackground();
  zoomFit();
  if (currentTab === 'crop') resetCropRect();
  if (currentTab === 'passport') placePassport();
  uncertainRegions = [];
  $('uncertainBar').hidden = true;
}
function updateHistoryButtons() {
  $('undoBtn').disabled = !history.length;
  $('redoBtn').disabled = !future.length;
}
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
$('resetMaskBtn').addEventListener('click', () => {
  pushHistory();
  restoreMask(aiMaskCanvas);
});

/* =========================================================================
   Brush (erase / restore)
   ========================================================================= */
let painting = false;
let panning = null;
let last = null;
let activePointer = null;

function toImageCoords(e) {
  const r = viewCanvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
}
function displayScale() {
  return viewCanvas.getBoundingClientRect().width / W;
}
function brushRadius() {
  return (+brushSize.value / 2) / displayScale(); // brush size is in screen pixels
}

function stamp(ctx, x, y, r, soft) {
  ctx.beginPath();
  if (soft <= 0.01) {
    ctx.fillStyle = '#000';
  } else {
    const g = ctx.createRadialGradient(x, y, r * (1 - soft), x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
  }
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function strokeTo(p) {
  const ctx = ctxOf(maskCanvas);
  ctx.globalCompositeOperation = tool === 'erase' ? 'destination-out' : 'source-over';
  const r = brushRadius();
  const soft = +brushSoft.value / 100;
  const from = last || p;
  const dist = Math.hypot(p.x - from.x, p.y - from.y);
  const step = Math.max(1, r * 0.25);
  const n = Math.max(1, Math.ceil(dist / step));
  for (let i = last ? 1 : 0; i <= n; i++) {
    const t = i / n;
    stamp(ctx, from.x + (p.x - from.x) * t, from.y + (p.y - from.y) * t, r, soft);
  }
  ctx.globalCompositeOperation = 'source-over';
  last = p;
  fgDirty = true;
  scheduleRender();
}

function updateCursor(e) {
  const t = stage.dataset.tool;
  if ((t === 'erase' || t === 'restore') && e.pointerType !== 'touch') {
    const d = +brushSize.value;
    brushCursor.style.width = brushCursor.style.height = `${d}px`;
    brushCursor.style.left = `${e.clientX}px`;
    brushCursor.style.top = `${e.clientY}px`;
    brushCursor.hidden = false;
  } else {
    brushCursor.hidden = true;
  }
}

viewCanvas.addEventListener('pointerdown', (e) => {
  if (activePointer !== null || !originalCanvas) return;
  if (e.button !== undefined && e.button !== 0) return;
  const t = stage.dataset.tool;
  activePointer = e.pointerId;
  viewCanvas.setPointerCapture(e.pointerId);

  if (t === 'move') {
    panning = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    stage.classList.add('panning');
  } else if (t === 'wand') {
    magicWand(toImageCoords(e));
  } else if (t === 'object') {
    pickObject(toImageCoords(e));
  } else {
    pushHistory();
    painting = true;
    last = null;
    strokeTo(toImageCoords(e));
  }
  e.preventDefault();
});
viewCanvas.addEventListener('pointermove', (e) => {
  updateCursor(e);
  if (e.pointerId !== activePointer) return;
  if (panning) {
    stage.scrollLeft = panning.sl - (e.clientX - panning.x);
    stage.scrollTop = panning.st - (e.clientY - panning.y);
  } else if (painting) {
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) strokeTo(toImageCoords(ev));
  }
});
function endPointer(e) {
  if (e.pointerId !== activePointer) return;
  activePointer = null;
  painting = false;
  panning = null;
  last = null;
  stage.classList.remove('panning');
}
viewCanvas.addEventListener('pointerup', endPointer);
viewCanvas.addEventListener('pointercancel', endPointer);
viewCanvas.addEventListener('pointerleave', () => { brushCursor.hidden = true; });

/* =========================================================================
   Magic wand – flood fill on the original image's colours
   ========================================================================= */
function magicWand(p) {
  const sx = Math.floor(p.x), sy = Math.floor(p.y);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
  pushHistory();

  if (!originalPixels) {
    originalPixels = originalCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  }
  const src = originalPixels;
  const mctx = maskCanvas.getContext('2d', { willReadFrequently: true });
  const maskImg = mctx.getImageData(0, 0, W, H);
  const mask = maskImg.data;
  const tol = +$('wandTol').value;
  const newAlpha = wandMode === 'remove' ? 0 : 255;

  const i0 = (sy * W + sx) * 4;
  const r0 = src[i0], g0 = src[i0 + 1], b0 = src[i0 + 2];
  const visited = new Uint8Array(W * H);
  const match = (idx) => {
    const k = idx * 4;
    return Math.abs(src[k] - r0) <= tol && Math.abs(src[k + 1] - g0) <= tol && Math.abs(src[k + 2] - b0) <= tol;
  };

  // Scanline flood fill
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop();
    let x = stack.pop();
    let idx = y * W + x;
    while (x >= 0 && !visited[idx] && match(idx)) { x--; idx--; }
    x++; idx++;
    let up = false, down = false;
    while (x < W && !visited[idx] && match(idx)) {
      visited[idx] = 1;
      mask[idx * 4 + 3] = newAlpha;
      if (y > 0) {
        const u = idx - W;
        if (!visited[u] && match(u)) { if (!up) { stack.push(x, y - 1); up = true; } } else up = false;
      }
      if (y < H - 1) {
        const d = idx + W;
        if (!visited[d] && match(d)) { if (!down) { stack.push(x, y + 1); down = true; } } else down = false;
      }
      x++; idx++;
    }
  }
  mctx.putImageData(maskImg, 0, 0);
  fgDirty = true;
  scheduleRender();
}

/* =========================================================================
   Crop & rotate
   ========================================================================= */
const cropOverlay = $('cropOverlay');
const cropBox = $('cropBox');
const MIN_CROP = 8;
let crop = { x: 0, y: 0, w: 0, h: 0 };
let cropRatio = null; // width / height, or null for free
let cropDrag = null;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function drawCropBox() {
  cropBox.style.left = `${(crop.x / W) * 100}%`;
  cropBox.style.top = `${(crop.y / H) * 100}%`;
  cropBox.style.width = `${(crop.w / W) * 100}%`;
  cropBox.style.height = `${(crop.h / H) * 100}%`;
  cropBox.classList.toggle('locked', cropRatio !== null);
  $('cropSize').textContent = `${Math.round(crop.w)} × ${Math.round(crop.h)}px`;
}

function resetCropRect() {
  if (cropRatio) {
    const w = Math.min(W, H * cropRatio);
    const h = w / cropRatio;
    crop = { x: (W - w) / 2, y: (H - h) / 2, w, h };
  } else {
    crop = { x: 0, y: 0, w: W, h: H };
  }
  drawCropBox();
}

function ratioFromButtons() {
  const v = document.querySelector('.ratio.active')?.dataset.ratio || 'free';
  return v === 'free' ? null : v === 'original' ? W / H : parseFloat(v);
}
function enterCrop(mode = 'crop') {
  if (!originalCanvas) return;
  cropOverlay.hidden = false;
  brushCursor.hidden = true;
  cropBox.classList.toggle('passport', mode === 'passport');
  if (mode === 'passport') {
    placePassport();
  } else {
    cropRatio = ratioFromButtons();
    resetCropRect();
  }
}
function exitCrop() {
  cropOverlay.hidden = true;
  cropDrag = null;
}

document.querySelectorAll('.ratio').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.ratio').forEach((x) => x.classList.toggle('active', x === b));
    const v = b.dataset.ratio;
    cropRatio = v === 'free' ? null : v === 'original' ? W / H : parseFloat(v);
    resetCropRect();
  })
);

/** Rectangle from a fixed anchor point to the pointer, respecting ratio and image bounds. */
function rectFromAnchor(ax, ay, p) {
  const dx = p.x - ax, dy = p.y - ay;
  const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
  const maxW = sx > 0 ? W - ax : ax;
  const maxH = sy > 0 ? H - ay : ay;
  let w = Math.abs(dx), h = Math.abs(dy);
  if (cropRatio) {
    w = Math.max(w, h * cropRatio);
    w = Math.min(w, maxW, maxH * cropRatio);
    h = w / cropRatio;
  } else {
    w = Math.min(w, maxW);
    h = Math.min(h, maxH);
  }
  w = Math.max(w, Math.min(MIN_CROP, maxW));
  h = Math.max(h, Math.min(MIN_CROP, maxH));
  return { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
}

cropOverlay.addEventListener('pointerdown', (e) => {
  if (cropDrag) return;
  const p = toImageCoords(e);
  const handle = e.target.dataset?.h;
  const r = { ...crop };
  let mode, anchor = null;
  if (handle) {
    mode = handle;
    const anchors = {
      nw: [r.x + r.w, r.y + r.h], ne: [r.x, r.y + r.h],
      sw: [r.x + r.w, r.y], se: [r.x, r.y],
    };
    if (anchors[handle]) { mode = 'corner'; anchor = anchors[handle]; }
  } else if (e.target === cropBox) {
    mode = 'move';
  } else {
    mode = 'corner';
    anchor = [clamp(p.x, 0, W), clamp(p.y, 0, H)];
  }
  cropDrag = { id: e.pointerId, mode, anchor, p0: p, r0: r };
  cropOverlay.setPointerCapture(e.pointerId);
  e.preventDefault();
});

cropOverlay.addEventListener('pointermove', (e) => {
  if (!cropDrag || e.pointerId !== cropDrag.id) return;
  const p = toImageCoords(e);
  const { mode, anchor, p0, r0 } = cropDrag;
  const right = r0.x + r0.w, bottom = r0.y + r0.h;
  if (mode === 'move') {
    crop.x = clamp(r0.x + p.x - p0.x, 0, W - r0.w);
    crop.y = clamp(r0.y + p.y - p0.y, 0, H - r0.h);
  } else if (mode === 'corner') {
    crop = rectFromAnchor(anchor[0], anchor[1], p);
  } else if (mode === 'e') {
    crop.w = clamp(p.x - r0.x, MIN_CROP, W - r0.x);
  } else if (mode === 'w') {
    crop.x = clamp(p.x, 0, right - MIN_CROP); crop.w = right - crop.x;
  } else if (mode === 's') {
    crop.h = clamp(p.y - r0.y, MIN_CROP, H - r0.y);
  } else if (mode === 'n') {
    crop.y = clamp(p.y, 0, bottom - MIN_CROP); crop.h = bottom - crop.y;
  }
  drawCropBox();
});
const endCropDrag = (e) => { if (cropDrag && e.pointerId === cropDrag.id) cropDrag = null; };
cropOverlay.addEventListener('pointerup', endCropDrag);
cropOverlay.addEventListener('pointercancel', endCropDrag);

function cropCanvas(src, x, y, w, h) {
  const c = makeCanvas(w, h);
  c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
  return c;
}

function applyCrop() {
  if (!originalCanvas) return;
  const x = Math.round(crop.x), y = Math.round(crop.y);
  const w = Math.min(W - x, Math.round(crop.w)), h = Math.min(H - y, Math.round(crop.h));
  if (w < 1 || h < 1) return;
  if (x === 0 && y === 0 && w === W && h === H) { switchTab('bg'); return; }
  pushHistory(snapFull());
  setImageState(cropCanvas(originalCanvas, x, y, w, h), cropCanvas(maskCanvas, x, y, w, h), cropCanvas(aiMaskCanvas, x, y, w, h));
  switchTab('bg');
  toast('Cropped. Use ↶ to undo.');
}

function rotateCanvas(src, dir) {
  const c = makeCanvas(src.height, src.width);
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2);
  x.rotate((dir * Math.PI) / 2);
  x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}
function rotate(dir) {
  if (!originalCanvas) return;
  pushHistory(snapFull());
  if (cropRatio && document.querySelector('.ratio.active')?.dataset.ratio === 'original') cropRatio = H / W;
  setImageState(rotateCanvas(originalCanvas, dir), rotateCanvas(maskCanvas, dir), rotateCanvas(aiMaskCanvas, dir));
}

$('cropApplyBtn').addEventListener('click', applyCrop);
$('cropCancelBtn').addEventListener('click', () => switchTab('bg'));
$('rotateLeftBtn').addEventListener('click', () => rotate(-1));
$('rotateRightBtn').addEventListener('click', () => rotate(1));

/* =========================================================================
   Object picker, "unsure" objects and edge refinement
   ========================================================================= */
function editMaskAlpha(fn) {
  const a = mt.readAlpha(maskCanvas);
  const changed = fn(a);
  if (changed === false) return false;
  pushHistory();
  mt.writeAlpha(maskCanvas, a);
  fgDirty = true;
  scheduleRender();
  return true;
}

function pickObject(p) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const ok = editMaskAlpha((a) => {
    const region = mt.floodRegion(a, W, H, x, y, 8);
    if (!region.length) return false;
    if (objectMode === 'keep') mt.solidify(a, region, W, H);
    else mt.clearRegion(a, region);
  });
  if (!ok) toast(objectMode === 'keep'
    ? 'That spot is already fully removed. Use the Restore brush to paint it back.'
    : 'Nothing to remove there — click on a visible part of the object.');
}

function resolveUncertain(keep) {
  editMaskAlpha((a) => {
    for (const r of uncertainRegions) keep ? mt.solidify(a, r, W, H) : mt.clearRegion(a, r);
  });
  uncertainRegions = [];
  $('uncertainBar').hidden = true;
}
$('uncertainKeepBtn').addEventListener('click', () => resolveUncertain(true));
$('uncertainRemoveBtn').addEventListener('click', () => resolveUncertain(false));
$('uncertainCloseBtn').addEventListener('click', () => { $('uncertainBar').hidden = true; });

function edge(grow) {
  const r = Math.max(1, Math.round(Math.max(W, H) / 1500));
  editMaskAlpha((a) => { mt.morph(a, W, H, r, grow); });
}
$('shrinkEdgeBtn').addEventListener('click', () => edge(false));
$('growEdgeBtn').addEventListener('click', () => edge(true));

/* =========================================================================
   Sticker maker
   ========================================================================= */
const sticker = { outline: 5, color: '#ffffff', shadow: true, canvas: null };
const stickerPreview = $('stickerPreview');
let stickerTimer;

function refreshSticker() {
  clearTimeout(stickerTimer);
  stickerTimer = setTimeout(() => {
    if (!originalCanvas) return;
    if (fgDirty) updateForeground();
    sticker.canvas = fx.buildSticker(fgCanvas, maskCanvas, sticker);
    const p = stickerPreview.getContext('2d');
    p.clearRect(0, 0, stickerPreview.width, stickerPreview.height);
    if (!sticker.canvas) return;
    const sq = fx.fitSquare(sticker.canvas, stickerPreview.width, 24);
    p.drawImage(sq, 0, 0);
  }, 60);
}

$('outlineSize').addEventListener('input', (e) => {
  sticker.outline = +e.target.value;
  $('outlineVal').textContent = e.target.value;
  refreshSticker();
});
document.querySelectorAll('.mini-swatch[data-outline]').forEach((b) =>
  b.addEventListener('click', () => {
    sticker.color = b.dataset.outline;
    document.querySelectorAll('[data-panel="sticker"] .mini-swatch').forEach((x) => x.classList.toggle('active', x === b));
    refreshSticker();
  })
);
$('outlinePicker').addEventListener('input', (e) => {
  sticker.color = e.target.value;
  document.querySelectorAll('[data-panel="sticker"] .mini-swatch').forEach((x) => x.classList.remove('active'));
  e.target.closest('.mini-swatch').classList.add('active');
  refreshSticker();
});
$('stickerShadow').addEventListener('change', (e) => { sticker.shadow = e.target.checked; refreshSticker(); });

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function ensureSticker() {
  if (fgDirty) updateForeground();
  sticker.canvas = fx.buildSticker(fgCanvas, maskCanvas, sticker);
  if (!sticker.canvas) toast('Nothing to make a sticker from — the cut-out is empty.', true);
  return sticker.canvas;
}
$('stickerPngBtn').addEventListener('click', async () => {
  const c = ensureSticker();
  if (c) saveBlob(await canvasToBlob(c, 'image/png'), `${fileName}-sticker.png`);
});
$('stickerWaBtn').addEventListener('click', async () => {
  const c = ensureSticker();
  if (!c) return;
  const { blob, webp } = await fx.whatsappSticker(c);
  saveBlob(blob, `${fileName}-whatsapp-sticker.${webp ? 'webp' : 'png'}`);
  if (!webp) toast("This browser can't save WebP, so a PNG was saved. Use Chrome to get a WhatsApp-ready WebP.", false, 6000);
});

/* =========================================================================
   Passport photo maker
   ========================================================================= */
let ppPreset = fx.PASSPORT_PRESETS['35x45'];
let ppColor = '#ffffff';

function setHeadGuide() {
  const g = cropBox.querySelector('.head-guide');
  const headWidthMm = ppPreset.headH * ppPreset.h * 0.74; // a head is ~0.74× as wide as it is tall
  const wFrac = Math.min(0.9, headWidthMm / ppPreset.w);
  g.style.setProperty('--hg-top', `${ppPreset.headTop * 100}%`);
  g.style.setProperty('--hg-h', `${ppPreset.headH * 100}%`);
  g.style.setProperty('--hg-w', `${wFrac * 100}%`);
  g.style.setProperty('--hg-left', `${((1 - wFrac) / 2) * 100}%`);
}

function placePassport() {
  if (!originalCanvas) return;
  cropRatio = ppPreset.w / ppPreset.h;
  setHeadGuide();
  crop = fx.passportFrame(mt.readAlpha(maskCanvas), W, H, ppPreset);
  drawCropBox();
}

$('ppPreset').addEventListener('change', (e) => {
  ppPreset = fx.PASSPORT_PRESETS[e.target.value];
  storage.set('bg_pp_preset', e.target.value);
  placePassport();
});
const savedPreset = storage.get('bg_pp_preset');
if (savedPreset && fx.PASSPORT_PRESETS[savedPreset]) { $('ppPreset').value = savedPreset; ppPreset = fx.PASSPORT_PRESETS[savedPreset]; }

document.querySelectorAll('.mini-swatch[data-pp]').forEach((b) =>
  b.addEventListener('click', () => {
    ppColor = b.dataset.pp;
    document.querySelectorAll('.mini-swatch[data-pp]').forEach((x) => x.classList.toggle('active', x === b));
    scheduleRender();
  })
);
$('ppAutoBtn').addEventListener('click', placePassport);

function passportPhoto() {
  if (fgDirty) updateForeground();
  return fx.renderPassport(fgCanvas, crop, ppPreset, ppColor);
}
$('ppPhotoBtn').addEventListener('click', async () => {
  if (!originalCanvas) return;
  const blob = await fx.jpegWithDpi(passportPhoto());
  saveBlob(blob, `passport-photo-${ppPreset.w}x${ppPreset.h}mm.jpg`);
});
$('ppSheetBtn').addEventListener('click', async () => {
  if (!originalCanvas) return;
  const sheetKey = $('ppSheet').value;
  const { canvas, count } = fx.renderSheet(passportPhoto(), ppPreset, fx.SHEETS[sheetKey]);
  saveBlob(await fx.jpegWithDpi(canvas), `passport-photos-${sheetKey}.jpg`);
  toast(`${count} photos on one ${fx.SHEETS[sheetKey].label}. Print at actual size (100%).`, false, 5000);
});

/* Landing page shortcuts */
document.querySelectorAll('.chip[data-start]').forEach((b) =>
  b.addEventListener('click', () => {
    startTab = b.dataset.start;
    document.querySelectorAll('.chip[data-start]').forEach((x) => x.classList.toggle('active', x === b));
    fileInput.click();
  })
);
if (startTab) document.querySelector(`.chip[data-start="${startTab}"]`)?.classList.add('active');

/* =========================================================================
   Compare (hold to see original)
   ========================================================================= */
const compareBtn = $('compareBtn');
const startCompare = (e) => { e.preventDefault(); comparing = true; scheduleRender(); };
const stopCompare = () => { if (comparing) { comparing = false; scheduleRender(); } };
compareBtn.addEventListener('pointerdown', startCompare);
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => compareBtn.addEventListener(ev, stopCompare));

/* =========================================================================
   Download
   ========================================================================= */
$('downloadBtn').addEventListener('click', async () => {
  if (!originalCanvas) return;
  const fmt = document.querySelector('input[name="fmt"]:checked').value;
  const out = makeCanvas(W, H);
  const wasComparing = comparing;
  comparing = false;
  compose(out.getContext('2d'), { solidFallback: fmt === 'jpg' ? '#ffffff' : null });
  comparing = wasComparing;
  try {
    const blob = await canvasToBlob(out, fmt === 'jpg' ? 'image/jpeg' : 'image/png', 0.92);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${fileName}-no-bg.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (fmt === 'jpg' && bg.type === 'transparent') toast('JPG has no transparency, so a white background was used.');
  } catch {
    toast('Download failed. Please try again.', true);
  }
});

$('newImageBtn').addEventListener('click', () => {
  refreshModelCard();
  fileInput.value = '';
  originalCanvas = null;
  originalPixels = null;
  history.length = 0;
  future.length = 0;
  showView('upload');
});

/* =========================================================================
   Keyboard shortcuts
   ========================================================================= */
window.addEventListener('keydown', (e) => {
  if (views.editor.hidden || e.target.matches('input, select, textarea')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (currentTab === 'crop' && e.key === 'Enter') { e.preventDefault(); applyCrop(); return; }
  if (currentTab === 'crop' && e.key === 'Escape') { e.preventDefault(); switchTab('bg'); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (e.key === '[') { brushSize.value = Math.max(2, +brushSize.value - 5); brushSize.dispatchEvent(new Event('input')); }
  else if (e.key === ']') { brushSize.value = Math.min(300, +brushSize.value + 5); brushSize.dispatchEvent(new Event('input')); }
});

/* =========================================================================
   Init
   ========================================================================= */
/* ---------- AI model card: download once, keep on device, delete any time ---------- */
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
const modelLabel = () => modelSelect.options[modelSelect.selectedIndex].text.split(' (')[0];

function setModelCard({ title, sub, progress = null, download = false, cancel = false, del = false, ready = false }) {
  $('modelCard').hidden = false;
  $('modelCard').classList.toggle('ready', ready);
  $('modelTitle').textContent = title;
  $('modelSub').textContent = sub;
  $('modelProgressWrap').hidden = progress === null;
  if (progress !== null) $('modelProgress').style.width = `${Math.round(progress * 100)}%`;
  $('modelDownloadBtn').hidden = !download;
  $('modelCancelBtn').hidden = !cancel;
  $('modelDeleteBtn').hidden = !del;
}

function showDownloading(d, t) {
  setModelCard({
    title: 'Downloading AI model…',
    sub: t ? `${mb(d)} of ${mb(t)} — one-time download` : 'Starting…',
    progress: t ? d / t : 0,
    cancel: true,
  });
}

async function refreshModelCard() {
  if (!modelStore.supported) {
    setModelCard({ title: 'AI model', sub: 'The AI model downloads when you remove your first background.' });
    return;
  }
  const model = modelSelect.value;
  if (modelStore.isDownloading(model)) return; // progress callback keeps the card updated
  try {
    const st = await modelStore.status(model);
    if (st.saved) {
      setModelCard({ title: `✓ AI model saved on this device`, sub: `${modelLabel()} · ${mb(st.total)}. Nothing to download — remove backgrounds instantly.`, del: true, ready: true });
    } else {
      const size = modelSelect.value === 'isnet_quint8' ? '~40 MB' : '~80 MB';
      setModelCard({ title: 'AI model not downloaded yet', sub: `${modelLabel()} · ${size}, downloaded once and kept on your device.`, download: true, del: st.bytes > 0 });
    }
  } catch (e) {
    console.warn(e);
  }
}

function startModelDownload() {
  const model = modelSelect.value;
  showDownloading(0, 0);
  modelStore.download(model, showDownloading)
    .then(() => toast('AI model saved on this device ✓'))
    .catch((e) => { if (e.name !== 'AbortError') toast('Model download failed. Check your connection and try again.', true); })
    .finally(refreshModelCard);
}

$('modelDownloadBtn').addEventListener('click', () => {
  storage.set('bg_model_deleted', '');
  startModelDownload();
});
$('modelCancelBtn').addEventListener('click', () => modelStore.cancelDownload());
$('modelDeleteBtn').addEventListener('click', async () => {
  if (!confirm('Delete the AI model from this device?\n\nIt will be downloaded again the next time you remove a background.')) return;
  await modelStore.clear();
  storage.set('bg_model_deleted', '1'); // don't auto-download again after the user deleted it
  toast('AI model deleted from this device.');
  refreshModelCard();
});
modelSelect.addEventListener('change', refreshModelCard);

modelStore.registerServiceWorker();
refreshModelCard().then(async () => {
  // First visit: fetch the model in the background so the first image is quick.
  // Skipped on data-saver / slow mobile connections and after the user deleted it.
  if (!modelStore.supported || storage.get('bg_model_deleted') === '1') return;
  if (!modelStore.goodConnectionForAutoDownload()) return;
  const st = await modelStore.status(modelSelect.value).catch(() => ({ saved: true }));
  if (st.saved) return;
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
  idle(() => { if (!modelStore.isDownloading()) startModelDownload(); });
});

setTool('erase');
switchTab('bg');
$('year').textContent = new Date().getFullYear();
activateAds(document);
