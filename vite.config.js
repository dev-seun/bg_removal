import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  build: {
    target: 'es2020',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        privacy: resolve(__dirname, 'privacy.html'),
      },
    },
  },
  optimizeDeps: {
    // onnxruntime-web ships its own WASM loader; don't let Vite pre-bundle it
    exclude: ['@imgly/background-removal', 'onnxruntime-web'],
  },
});
