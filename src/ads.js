import { CONFIG } from './config.js';

const { ADS } = CONFIG;
const initialised = new WeakSet();
let adsenseLoaded = false;

function loadAdsenseScript() {
  if (adsenseLoaded || !ADS.ADSENSE_CLIENT) return;
  // Skip if the script was already pasted into <head> manually
  if (!document.querySelector('script[src*="adsbygoogle.js"]')) {
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ADS.ADSENSE_CLIENT)}`;
    document.head.appendChild(s);
  }
  adsenseLoaded = true;
}

function fillAdsense(slotEl) {
  const name = slotEl.dataset.adSlot;
  const unitId = ADS.SLOTS[name];
  if (!unitId) return;
  const ins = document.createElement('ins');
  ins.className = 'adsbygoogle';
  ins.style.display = 'block';
  ins.style.width = '100%';
  ins.dataset.adClient = ADS.ADSENSE_CLIENT;
  ins.dataset.adSlot = unitId;
  ins.dataset.adFormat = slotEl.dataset.adFormat || 'auto';
  ins.dataset.fullWidthResponsive = 'true';
  slotEl.appendChild(ins);
  try {
    (window.adsbygoogle = window.adsbygoogle || []).push({});
  } catch (e) {
    console.warn('AdSense push failed', e);
  }
}

/**
 * Initialise the ad slots inside `root` that are currently visible.
 * Called on page load and again whenever a hidden view (processing / editor) is shown,
 * because ad networks can't size an ad inside a hidden (display:none) element.
 */
export function activateAds(root = document) {
  root.querySelectorAll('.ad-slot').forEach((slot) => {
    if (initialised.has(slot)) return;
    if (slot.offsetParent === null) return; // still hidden – try again later
    initialised.add(slot);

    switch (ADS.MODE) {
      case 'placeholder':
        if (!slot.children.length) slot.classList.add('ad-placeholder');
        break;
      case 'adsense':
        loadAdsenseScript();
        fillAdsense(slot);
        break;
      case 'off':
        slot.closest('.ad-wrap')?.setAttribute('hidden', '');
        break;
      case 'custom':
      default:
        // Code pasted directly into index.html runs by itself.
        break;
    }
  });
}
