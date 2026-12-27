/**
 * Site configuration — edit this file, then run `npm run build`.
 */
export const CONFIG = {
  /** Images are scaled down to this many pixels on the longest side (keeps phones from running out of memory). */
  MAX_SIDE: 4000,

  /**
   * Where the AI model + WASM files are loaded from.
   *  ''          -> IMG.LY's free CDN (default, costs you no bandwidth)
   *  '/models/'  -> your own server. Run `npm run fetch-models` first (see README).
   */
  MODEL_PUBLIC_PATH: '',

  /** 'cpu' works everywhere. 'gpu' uses WebGPU (faster, but not supported on every browser/device). */
  DEVICE: 'cpu',

  ADS: {
    /**
     * 'placeholder' -> grey dashed boxes so you can see where ads go (use while testing)
     * 'adsense'     -> fills the slots with Google AdSense units using the IDs below
     * 'custom'      -> leaves the slots alone: paste any network's code straight into index.html
     * 'off'         -> no ads, slots collapse
     */
    MODE: 'placeholder',

    /** Your AdSense publisher ID, e.g. 'ca-pub-1234567890123456' */
    ADSENSE_CLIENT: '',

    /** AdSense ad-unit slot IDs for each position. Leave a slot '' to skip it. */
    SLOTS: {
      top: '',        // header leaderboard (responsive)
      processing: '', // shown while the image is being processed (300x250)
      sidebar: '',    // editor sidebar (300x250)
      content: '',    // in-content, below the editor (responsive)
    },
  },
};
