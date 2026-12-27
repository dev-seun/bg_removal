# ClearBG — in-browser background remover

A static website that removes image backgrounds **entirely in the visitor's browser**. Images are never uploaded, and no backend is needed.

**Features:** automatic AI background removal · **passport photo maker** (35×45 mm, 2×2 in, 50×70 mm, 33×48 mm; auto head framing; 300-dpi photo and 4×6 / A4 print sheets) · **sticker maker** (outline, shadow, WhatsApp 512×512 WebP) · crop (free or fixed ratios incl. 1:1, 4:5, 16:9, passport) and rotate · transparent, colour, uploaded-image or blurred backgrounds · automatic edge clean-up and "AI was unsure" keep/remove prompt · erase / restore brush · object picker (click to keep or remove a whole object) · magic wand · shrink/grow edges · undo/redo · zoom and pan · hold-to-compare · PNG/JPG download · drag & drop and paste · ad slots · privacy page · mobile layout.

---

## 1. Run locally

```bash
npm install
npm run dev          # http://localhost:5173
```

## 2. Build & deploy

```bash
npm run build        # outputs the static site to dist/
```

Upload the **contents of `dist/`** to your server (e.g. `/var/www/bg-remover/dist`). See `nginx.example.conf` for a ready server block (MIME types for `.wasm`/`.mjs`, caching, gzip). Use HTTPS, because some browsers limit WASM features on plain HTTP.

### Direct links
`yourdomain.com/#passport` and `yourdomain.com/#sticker` open straight into those tools after upload. These are useful for ads, social posts and separate landing pages.

## 3. Settings — `src/config.js`

| Setting | What it does |
|---|---|
| `MAX_SIDE` | Large photos are scaled to this many pixels on the longest side (default 4000). |
| `MODEL_PUBLIC_PATH` | `''` loads the AI model from IMG.LY's free CDN. `'/models/'` loads it from your server. |
| `DEVICE` | `'cpu'` (works everywhere) or `'gpu'` (WebGPU: faster where supported). |
| `ADS.MODE` | `placeholder` / `adsense` / `custom` / `off` (see below). |

Rebuild after any change: `npm run build`.

## 4. Ads

There are four slots, each with fixed reserved height so the page doesn't jump while ads load:

| Slot | Where | Suggested size |
|---|---|---|
| `top` | under the header, every screen | 728×90 / responsive |
| `processing` | shown while the AI is working (users wait here) | 300×250 |
| `sidebar` | editor panel, under the Download button | 300×250 |
| `content` | in the "How it works" section | responsive |

**Google AdSense:** set `MODE: 'adsense'`, `ADSENSE_CLIENT: 'ca-pub-…'`, and fill in the unit IDs in `SLOTS`. The script is loaded automatically. Slots in hidden screens are only filled once that screen is shown, because AdSense can't size a hidden ad.

**Any other network** (Adsterra, PropellerAds, Media.net, …): set `MODE: 'custom'` and paste each unit's code inside the matching `<div class="ad-slot" data-ad-slot="…">` in `index.html`. Put any head script where the `ADS: NETWORK SCRIPT` comment is.

Also edit `public/ads.txt` with your network's line, and update `privacy.html` (contact email, date).

> Don't enable `Cross-Origin-Embedder-Policy: require-corp` on the server. It would let the AI use multiple threads, but it blocks most ad networks.

## 5. Self-hosting the AI model (optional)

By default the model (~40–80 MB, downloaded once per visitor and cached) comes from IMG.LY's CDN, so it costs you no bandwidth. To serve it yourself:

```bash
npm run fetch-models              # both quality models (~130 MB)
npm run fetch-models isnet_fp16   # or only "Best quality"
```

This saves the files to `public/models/`. Then set `MODEL_PUBLIC_PATH: '/models/'` in `src/config.js` and run `npm run build`. Putting Cloudflare (free plan) in front of your server will cache these files for you.

### Model is downloaded only once per visitor
`src/model-store.js` and `public/sw.js` (a service worker) keep the model on the visitor's device:

- **First visit:** the model downloads quietly in the background, so the first image is quick. This is skipped on data-saver and 2G/3G connections; those users get a **Download** button instead, or the model downloads when they remove their first background.
- **After that:** the files are served from the device. Nothing is downloaded again, on later visits or for later images.
- **AI model card** on the upload screen shows the status (not downloaded / downloading with progress and Cancel / saved), plus a **Delete** button that removes the files from the device. After a user deletes it, it is not auto-downloaded again.

Service workers need **HTTPS** (or localhost). On plain HTTP the site still works, but the model is only kept in the normal browser cache. If you ever change model versions, bump `CACHE_NAME` in `public/sw.js` and `MODEL_CACHE` in `src/model-store.js`.

## 6. Licence — read before launch

Background removal uses [`@imgly/background-removal`](https://github.com/imgly/background-removal-js), licensed **AGPL-3.0**. If you use it on a public site, you must make your site's source code available to users under the AGPL, e.g. a public GitHub repo. The footer already has a "Source code (AGPL-3.0)" link. Replace `YOUR-USERNAME/YOUR-REPO` with the real repo. Alternatively, buy a commercial licence from IMG.LY.

## File map

```
index.html            page markup + ad slots
privacy.html          privacy policy (required by AdSense)
src/config.js         settings (model source, ads)
src/ads.js            ad slot loader
src/main.js           app: upload, AI, editor, download
src/extras.js         sticker + passport photo tools
src/mask-tools.js     mask clean-up, object picker, edge shrink/grow
src/style.css         styles
public/               favicon, ads.txt, robots.txt (copied to dist/)
scripts/fetch-models.mjs  downloads model files for self-hosting
nginx.example.conf    example server config
```

Note: `dist/assets/` contains an unused ~24 MB `ort-wasm…wasm` file that comes bundled with onnxruntime. The app loads its WASM from the model location instead, so visitors never download it. Leaving it on the server is harmless.
