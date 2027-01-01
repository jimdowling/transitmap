import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const city = JSON.parse(readFileSync(join(root, '../cities/stockholm/city.json'), 'utf8'));

/** One module for the page to import when 3D is opened, with its tile worker beside it. */
export default defineConfig({
  root,
  base: './',
  publicDir: false,
  define: { __CITY__: JSON.stringify(city) },
  worker: { format: 'es' },
  build: {
    outDir: process.env.OUT_DIR ?? join(root, '../dist-transit'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: join(root, 'src/transit.ts'),
      preserveEntrySignatures: 'exports-only',
      output: { entryFileNames: 'transit.js', chunkFileNames: '[name]-[hash].js', assetFileNames: '[name]-[hash][extname]' },
    },
  },
});
