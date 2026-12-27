/**
 * Downloads the AI model + WASM files from IMG.LY's CDN into public/models/
 * so you can serve them from your own server.
 *
 * Usage:  npm run fetch-models              (downloads both quality models)
 *         npm run fetch-models isnet_fp16   (only the "Best quality" model)
 *
 * Then set MODEL_PUBLIC_PATH: '/models/' in src/config.js and run `npm run build`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../node_modules/@imgly/background-removal/package.json', import.meta.url)));
const BASE = `https://staticimgly.com/@imgly/background-removal-data/${pkg.version}/dist/`;
const OUT = new URL('../public/models/', import.meta.url).pathname;
const wanted = process.argv.slice(2);
const models = wanted.length ? wanted : ['isnet_fp16', 'isnet_quint8'];

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

console.log(`Fetching manifest from ${BASE}`);
const manifestBuf = await get(BASE + 'resources.json');
const manifest = JSON.parse(manifestBuf.toString());
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, 'resources.json'), manifestBuf);

let total = 0;
for (const [key, entry] of Object.entries(manifest)) {
  if (key.startsWith('/models/') && !models.includes(key.replace('/models/', ''))) continue;
  for (const chunk of entry.chunks) {
    const dest = join(OUT, chunk.name);
    await mkdir(dirname(dest), { recursive: true });
    const buf = await get(BASE + chunk.name);
    await writeFile(dest, buf);
    total += buf.length;
    process.stdout.write(`\r${key}  ${(total / 1048576).toFixed(1)} MB`);
  }
}
console.log(`\nDone. ${(total / 1048576).toFixed(1)} MB saved to public/models/`);
