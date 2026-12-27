/**
 * Pixel tools for the cut-out mask (only the alpha channel matters).
 */

export function readAlpha(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const a = new Uint8Array(w * h);
  for (let i = 0, j = 3; i < a.length; i++, j += 4) a[i] = d[j];
  return a;
}

export function writeAlpha(canvas, a) {
  const { width: w, height: h } = canvas;
  const img = new ImageData(w, h);
  const d = img.data;
  for (let i = 0, j = 3; i < a.length; i++, j += 4) d[j] = a[i];
  canvas.getContext('2d').putImageData(img, 0, 0);
}

/** Stretch alpha so lo→0 and hi→255. Makes a slightly see-through subject fully solid and drops faint haze. */
export function levels(a, lo = 20, hi = 200) {
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)));
  for (let i = 0; i < a.length; i++) a[i] = lut[a[i]];
  return a;
}

/** All pixels connected to (x, y) with alpha > thr. Returns Uint32Array of pixel indices. */
export function floodRegion(a, w, h, x, y, thr = 25, visited = new Uint8Array(w * h)) {
  const start = y * w + x;
  if (a[start] <= thr || visited[start]) return new Uint32Array(0);
  let out = new Uint32Array(1024), n = 0;
  const stack = [start];
  visited[start] = 1;
  while (stack.length) {
    const i = stack.pop();
    if (n === out.length) { const g = new Uint32Array(out.length * 2); g.set(out); out = g; }
    out[n++] = i;
    const px = i % w;
    const push = (k) => { if (!visited[k] && a[k] > thr) { visited[k] = 1; stack.push(k); } };
    if (px > 0) push(i - 1);
    if (px < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  return out.subarray(0, n);
}

/**
 * Objects the AI was unsure about: large connected regions whose average opacity is low
 * (they render as a faded "ghost").
 */
export function findUncertainRegions(a, w, h, { thr = 8, minArea = 0.005, maxMean = 170 } = {}) {
  const visited = new Uint8Array(w * h);
  const regions = [];
  const min = w * h * minArea;
  for (let i = 0; i < a.length; i++) {
    if (visited[i] || a[i] <= thr) continue;
    const r = floodRegion(a, w, h, i % w, (i / w) | 0, thr, visited);
    if (r.length < min) continue;
    let sum = 0;
    for (let k = 0; k < r.length; k++) sum += a[r[k]];
    if (sum / r.length < maxMean) regions.push(r);
  }
  return regions;
}

/** Make a region solid (keep): fully opaque inside, soft only on its outline. */
export function solidify(a, region, w, h) {
  const inRegion = new Uint8Array(a.length);
  for (let k = 0; k < region.length; k++) inRegion[region[k]] = 1;
  for (let k = 0; k < region.length; k++) {
    const i = region[k], x = i % w;
    const border =
      (x > 0 && !inRegion[i - 1]) || (x < w - 1 && !inRegion[i + 1]) ||
      (i >= w && !inRegion[i - w]) || (i < w * (h - 1) && !inRegion[i + w]);
    a[i] = border ? Math.min(255, a[i] * 3) : 255;
  }
}

export function clearRegion(a, region) {
  for (let k = 0; k < region.length; k++) a[region[k]] = 0;
}

/** Morphological min (shrink) or max (grow) filter with radius r, separable. */
export function morph(a, w, h, r, grow) {
  const tmp = new Uint8Array(a.length);
  const pick = grow ? Math.max : Math.min;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = a[row + x];
      for (let d = 1; d <= r; d++) {
        if (x - d >= 0) v = pick(v, a[row + x - d]);
        if (x + d < w) v = pick(v, a[row + x + d]);
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let d = 1; d <= r; d++) {
        if (y - d >= 0) v = pick(v, tmp[(y - d) * w + x]);
        if (y + d < h) v = pick(v, tmp[(y + d) * w + x]);
      }
      a[y * w + x] = v;
    }
  }
  return a;
}
