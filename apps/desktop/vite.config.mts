import { defineConfig } from 'vite';

// Builds only the renderer. The main and preload scripts are compiled by tsc.
export default defineConfig({
  root: 'src/renderer',
  base: './',
  oxc: { jsx: { runtime: 'automatic' } },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'es2023',
    // The bundle is loaded from disk by the desktop app, not downloaded, so
    // the web-oriented 500 kB warning does not apply.
    chunkSizeWarningLimit: 2000,
  },
});
