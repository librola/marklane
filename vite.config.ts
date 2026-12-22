import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * 1. Redirect @muyajs/core's pre-bundled mermaid.core-*.mjs to the clean `mermaid`
 *    package so Rollup bundling doesn't hit `TypeError: he is not a function`.
 * 2. Deduplicate @muyajs/core's redundant prism-*.min.js copies and drop unused
 *    apacheconf grammar that triggers static security regex false positives.
 */
function fixMuyaBundlePlugin(): Plugin {
  const STUB_ID = '\0muya-prism-stub';
  return {
    name: 'fix-muya-bundle',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !importer.includes('@muyajs/core')) return null;

      if (/mermaid\.core-.*\.mjs$/.test(source)) {
        return this.resolve('mermaid', importer, { skipSelf: true });
      }
      if (/prism-.*\.min-.*\.mjs$/.test(source) || /prism-apacheconf/.test(source)) {
        return STUB_ID;
      }
      return null;
    },
    load(id) {
      if (id === STUB_ID) {
        return 'export default {};';
      }
      return null;
    },
  };
}

export default defineConfig(({ command }) => ({
  root: path.resolve(__dirname, 'web'),
  // Critical for fnOS Unified Gateway: ui/config url is "/app/fnos-md-editor" (no trailing slash)
  // and file-manager launches "/app/fnos-md-editor?path=...". Relative "./" would resolve to
  // "/app/assets/..." (404 white screen); absolute gateway prefix works in all entry URLs.
  base: command === 'build' ? '/app/fnos-md-editor/' : '/',
  plugins: [fixMuyaBundlePlugin(), react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/app/fnos-md-editor/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true,
      },
      '/app/fnos-md-editor/health': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'fpk/app/www'),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 3500,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'web/index.html'),
        callback: path.resolve(__dirname, 'web/callback.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/docx')) {
            return 'lazy-docx';
          }
          if (id.includes('node_modules/@codemirror')) {
            return 'lazy-codemirror';
          }
          if (id.includes('node_modules/react')) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
}));
