/**
 * Keeps the AI model files on the visitor's device (browser Cache Storage).
 * - download() fetches every file the model needs once and stores it
 * - the service worker (public/sw.js) serves those stored files to the AI library
 * - clear() deletes them
 */
import { CONFIG } from './config.js';
import pkg from '../package.json';

export const MODEL_CACHE = 'bg-model-v1'; // keep in sync with public/sw.js

const IMGLY_VERSION = pkg.dependencies['@imgly/background-removal'].replace(/[^\d.]/g, '');

export const MODEL_BASE = CONFIG.MODEL_PUBLIC_PATH
  ? new URL(CONFIG.MODEL_PUBLIC_PATH, window.location.href).href
  : `https://staticimgly.com/@imgly/background-removal-data/${IMGLY_VERSION}/dist/`;

const MANIFEST_URL = new URL('resources.json', MODEL_BASE).href;

/** Storage is only useful if a service worker can hand the files to the AI library. */
export const supported =
  'caches' in window && 'serviceWorker' in navigator &&
  (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1');

function resourceKeys(model) {
  const ort = CONFIG.DEVICE === 'gpu' ? '/onnxruntime-web/ort-wasm-simd-threaded.jsep' : '/onnxruntime-web/ort-wasm-simd-threaded';
  return [`/models/${model}`, `${ort}.wasm`, `${ort}.mjs`];
}
const chunkUrl = (chunk) => new URL(chunk.name, MODEL_BASE).href;

async function getManifest(cache, signal) {
  const hit = await cache.match(MANIFEST_URL);
  if (hit) return hit.json();
  const res = await fetch(MANIFEST_URL, { signal });
  if (!res.ok) throw new Error(`Could not load model list (${res.status})`);
  await cache.put(MANIFEST_URL, res.clone());
  return res.json();
}

/** @returns {Promise<{saved:boolean, bytes:number, total:number}>} */
export async function status(model) {
  if (!supported) return { saved: false, bytes: 0, total: 0 };
  const cache = await caches.open(MODEL_CACHE);
  const manifestRes = await cache.match(MANIFEST_URL);
  if (!manifestRes) return { saved: false, bytes: 0, total: 0 };
  const manifest = await manifestRes.json();
  const cached = new Set((await cache.keys()).map((r) => r.url));
  let bytes = 0, total = 0, saved = true;
  for (const key of resourceKeys(model)) {
    const entry = manifest[key];
    if (!entry) { saved = false; continue; }
    total += entry.size;
    for (const c of entry.chunks) {
      if (cached.has(chunkUrl(c))) bytes += c.offsets[1] - c.offsets[0];
      else saved = false;
    }
  }
  return { saved, bytes, total };
}

/* ---------------- Download (shared so two callers never download twice) ---------------- */
let active = null; // { model, promise, controller, listeners:Set }

export function isDownloading(model) {
  return !!active && (!model || active.model === model);
}

/**
 * Download every file the model needs, skipping ones already stored.
 * onProgress(doneBytes, totalBytes)
 */
export function download(model, onProgress) {
  if (active && active.model === model) {
    if (onProgress) active.listeners.add(onProgress);
    return active.promise;
  }
  if (active) active.controller.abort();

  const controller = new AbortController();
  const listeners = new Set(onProgress ? [onProgress] : []);
  const emit = (d, t) => listeners.forEach((fn) => fn(d, t));

  const promise = (async () => {
    const cache = await caches.open(MODEL_CACHE);
    const manifest = await getManifest(cache, controller.signal);
    const cached = new Set((await cache.keys()).map((r) => r.url));

    const jobs = [];
    let total = 0, done = 0;
    for (const key of resourceKeys(model)) {
      const entry = manifest[key];
      if (!entry) throw new Error(`Model file ${key} not found`);
      total += entry.size;
      for (const c of entry.chunks) {
        const size = c.offsets[1] - c.offsets[0];
        if (cached.has(chunkUrl(c))) done += size;
        else jobs.push({ url: chunkUrl(c), size, type: entry.mime });
      }
    }
    emit(done, total);

    // Download a few chunks at a time
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const res = await fetch(job.url, { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const reader = res.body.getReader();
        const parts = [];
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          parts.push(value);
          done += value.byteLength;
          emit(done, total);
        }
        const blob = new Blob(parts, { type: job.type || 'application/octet-stream' });
        await cache.put(job.url, new Response(blob, { headers: { 'Content-Type': blob.type, 'Content-Length': String(blob.size) } }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
    emit(total, total);
  })();

  active = { model, promise, controller, listeners };
  const clear = () => { if (active && active.promise === promise) active = null; };
  promise.then(clear, clear);
  return promise;
}

export function cancelDownload() {
  if (active) active.controller.abort();
}

/** Delete all stored model files from this device. */
export async function clear() {
  cancelDownload();
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith('bg-model-')).map((k) => caches.delete(k)));
}

/* ---------------- Service worker ---------------- */
let swReady = Promise.resolve(false);
export function registerServiceWorker() {
  if (!supported) return;
  swReady = navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => true)
    .catch((e) => { console.warn('Service worker failed', e); return false; });
}

/** Wait (briefly) until the service worker controls this page, so the AI library reads from storage. */
export async function waitForController(ms = 4000) {
  if (!(await swReady)) return false;
  if (navigator.serviceWorker.controller) return true;
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(!!navigator.serviceWorker.controller), ms);
    navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(t); resolve(true); }, { once: true });
  });
}

/** Avoid surprise downloads on data-saver or slow mobile connections. */
export function goodConnectionForAutoDownload() {
  const c = navigator.connection;
  if (!c) return true;
  if (c.saveData) return false;
  return !['slow-2g', '2g', '3g'].includes(c.effectiveType);
}
