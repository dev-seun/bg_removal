/**
 * Sticker maker & passport photo maker — built on the cut-out mask.
 */
import { readAlpha } from './mask-tools.js';

const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

/** Bounding box of visible mask pixels. */
export function maskBounds(a, w, h, thr = 8) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (a[row + x] > thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/* =========================================================================
   Sticker
   ========================================================================= */
/**
 * @param fg     canvas with the cut-out subject (transparent background)
 * @param mask   mask canvas (alpha = subject)
 * @param opts   { outline: 0..10, color: css colour, shadow: boolean }
 */
export function buildSticker(fg, mask, { outline = 5, color = '#ffffff', shadow = true } = {}) {
  const W = mask.width, H = mask.height;
  const b = maskBounds(readAlpha(mask), W, H);
  if (!b) return null;

  const size = Math.max(b.w, b.h);
  const r = (outline / 10) * size * 0.05; // up to 5% of the sticker size
  const sh = shadow ? Math.max(2, size * 0.025) : 0;
  const pad = Math.ceil(r + sh * 2.5 + 2);
  const cw = b.w + pad * 2, ch = b.h + pad * 2;

  // Silhouette in the outline colour
  const sil = makeCanvas(cw, ch);
  const s = sil.getContext('2d');
  s.drawImage(mask, b.x, b.y, b.w, b.h, pad, pad, b.w, b.h);
  s.globalCompositeOperation = 'source-in';
  s.fillStyle = color;
  s.fillRect(0, 0, cw, ch);

  // Outline = silhouette stamped around a circle (a cheap "dilate")
  const base = makeCanvas(cw, ch);
  const bc = base.getContext('2d');
  if (r > 0.5) {
    for (const rad of [r, r * 0.5]) {
      const n = Math.min(72, Math.max(16, Math.ceil(rad * 1.5)));
      for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        bc.drawImage(sil, Math.cos(t) * rad, Math.sin(t) * rad);
      }
    }
    bc.drawImage(sil, 0, 0);
  }

  const out = makeCanvas(cw, ch);
  const o = out.getContext('2d');
  if (sh) {
    o.shadowColor = 'rgba(0,0,0,0.35)';
    o.shadowBlur = sh * 1.5;
    o.shadowOffsetY = sh * 0.6;
    o.drawImage(r > 0.5 ? base : sil, 0, 0);
    o.shadowColor = 'transparent';
  } else if (r > 0.5) {
    o.drawImage(base, 0, 0);
  }
  o.drawImage(fg, b.x, b.y, b.w, b.h, pad, pad, b.w, b.h);
  return out;
}

/** Fit into a square canvas with a margin (WhatsApp: 512×512, 16px margin). */
export function fitSquare(src, size = 512, margin = 16) {
  const c = makeCanvas(size, size);
  const x = c.getContext('2d');
  const s = Math.min((size - margin * 2) / src.width, (size - margin * 2) / src.height);
  const w = src.width * s, h = src.height * s;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, (size - w) / 2, (size - h) / 2, w, h);
  return c;
}

const toBlob = (c, type, q) => new Promise((res) => c.toBlob(res, type, q));

/** WhatsApp sticker: 512×512 WebP under 100 KB. Returns { blob, webp } (webp=false if the browser can't encode WebP). */
export async function whatsappSticker(src) {
  const c = fitSquare(src, 512, 16);
  let blob = null;
  for (let q = 0.92; q >= 0.3; q -= 0.12) {
    blob = await toBlob(c, 'image/webp', q);
    if (!blob || blob.type !== 'image/webp') return { blob: await toBlob(c, 'image/png'), webp: false };
    if (blob.size <= 100 * 1024) break;
  }
  return { blob, webp: true };
}

/* =========================================================================
   Passport photo
   ========================================================================= */
/** head = where the head (crown to chin) should sit, as fractions of the photo height */
export const PASSPORT_PRESETS = {
  '35x45': { w: 35, h: 45, headTop: 0.08, headH: 0.75, label: '35×45 mm' },
  '51x51': { w: 51, h: 51, headTop: 0.12, headH: 0.60, label: '2×2 in' },
  '50x70': { w: 50, h: 70, headTop: 0.14, headH: 0.48, label: '50×70 mm' },
  '33x48': { w: 33, h: 48, headTop: 0.08, headH: 0.65, label: '33×48 mm' },
};

/**
 * Rough head position from the mask: top of the subject, widest part of the head,
 * and the narrowest point below it (the neck).
 */
export function estimateHead(a, W, H) {
  const b = maskBounds(a, W, H, 128);
  if (!b) return null;
  const rows = Math.max(4, Math.floor(b.h * 0.6));
  const widths = new Float32Array(rows), centers = new Float32Array(rows);
  for (let i = 0; i < rows; i++) {
    const y = b.y + i, row = y * W;
    let l = -1, r = -1;
    for (let x = b.x; x < b.x + b.w; x++) if (a[row + x] > 128) { l = x; break; }
    for (let x = b.x + b.w - 1; x >= b.x; x--) if (a[row + x] > 128) { r = x; break; }
    widths[i] = l < 0 ? 0 : r - l + 1;
    centers[i] = l < 0 ? b.x + b.w / 2 : (l + r) / 2;
  }
  // smooth
  const sm = new Float32Array(rows);
  for (let i = 0; i < rows; i++) {
    let s = 0, n = 0;
    for (let k = -3; k <= 3; k++) if (i + k >= 0 && i + k < rows) { s += widths[i + k]; n++; }
    sm[i] = s / n;
  }
  // widest point of the head in the top part
  const headZone = Math.max(3, Math.floor(rows * 0.55));
  let iMax = 0;
  for (let i = 0; i < headZone; i++) if (sm[i] > sm[iMax]) iMax = i;
  // neck = narrowest row after that, before the shoulders widen out
  let neck = -1, iMin = iMax;
  for (let i = iMax; i < rows; i++) {
    if (sm[i] < sm[iMin]) iMin = i;
    if (sm[i] > sm[iMax] * 1.35) { neck = iMin; break; }
  }
  const headW = sm[iMax];
  let headH = neck > 0 ? neck * 0.95 : headW * 1.3;
  if (headH < headW * 0.9 || headH > headW * 2) headH = headW * 1.3;
  return { top: b.y, cx: centers[iMax], headH };
}

/** Initial frame (image coords) that puts the head where the preset wants it. */
export function passportFrame(a, W, H, preset) {
  const ratio = preset.w / preset.h;
  const head = estimateHead(a, W, H);
  let fh, fw, x, y;
  if (head) {
    fh = head.headH / preset.headH;
    fw = fh * ratio;
    x = head.cx - fw / 2;
    y = head.top - preset.headTop * fh;
  } else {
    fh = H; fw = fh * ratio; x = (W - fw) / 2; y = 0;
  }
  // keep it inside the image
  const s = Math.min(1, W / fw, H / fh);
  fw *= s; fh *= s;
  x = Math.min(Math.max(0, x), W - fw);
  y = Math.min(Math.max(0, y), H - fh);
  return { x, y, w: fw, h: fh };
}

const DPI = 300;
const mmToPx = (mm) => Math.round((mm / 25.4) * DPI);

/** Single passport photo at 300 DPI. */
export function renderPassport(fg, rect, preset, bgColor) {
  const c = makeCanvas(mmToPx(preset.w), mmToPx(preset.h));
  const x = c.getContext('2d');
  x.fillStyle = bgColor;
  x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(fg, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return c;
}

export const SHEETS = {
  '4x6': { w: 152.4, h: 101.6, label: '4×6 in photo paper' },
  a4: { w: 210, h: 297, label: 'A4 paper' },
};

/** Print sheet with as many copies as fit, plus light cut lines. */
export function renderSheet(photo, preset, sheet) {
  const c = makeCanvas(mmToPx(sheet.w), mmToPx(sheet.h));
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  const pw = photo.width, ph = photo.height;
  const gap = mmToPx(2), margin = mmToPx(4);
  const cols = Math.max(1, Math.floor((c.width - margin * 2 + gap) / (pw + gap)));
  const rows = Math.max(1, Math.floor((c.height - margin * 2 + gap) / (ph + gap)));
  const gw = cols * pw + (cols - 1) * gap, gh = rows * ph + (rows - 1) * gap;
  const ox = Math.round((c.width - gw) / 2), oy = Math.round((c.height - gh) / 2);
  x.strokeStyle = '#c8c8c8';
  x.lineWidth = 1;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const px = ox + k * (pw + gap), py = oy + r * (ph + gap);
      x.drawImage(photo, px, py);
      x.strokeRect(px - 0.5, py - 0.5, pw + 1, ph + 1);
    }
  }
  return { canvas: c, count: cols * rows };
}

/** JPEG with the DPI written into the JFIF header, so printers use the right size. */
export async function jpegWithDpi(canvas, quality = 0.95, dpi = DPI) {
  const blob = await toBlob(canvas, 'image/jpeg', quality);
  const buf = new Uint8Array(await blob.arrayBuffer());
  // FF D8 FF E0 .. .. 'J' 'F' 'I' 'F' 00 ver ver units Xd Xd Yd Yd
  if (buf[2] === 0xff && buf[3] === 0xe0 && buf[6] === 0x4a && buf[7] === 0x46 && buf[8] === 0x49 && buf[9] === 0x46) {
    buf[13] = 1; // dots per inch
    buf[14] = dpi >> 8; buf[15] = dpi & 255;
    buf[16] = dpi >> 8; buf[17] = dpi & 255;
  }
  return new Blob([buf], { type: 'image/jpeg' });
}
