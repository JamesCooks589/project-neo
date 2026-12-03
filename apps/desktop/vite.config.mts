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
  },
});
