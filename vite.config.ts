import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const GATEWAY_BASE = '/app/fnos-md-editor/';

export default defineConfig(({ command }) => ({
  root: resolve(__dirname, 'web'),
  base: command === 'build' ? GATEWAY_BASE : '/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/app/fnos-md-editor/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true,
        rewrite: (path) => `/app/fnos-md-editor${path}`,
      },
    },
  },
  esbuild: {
    minifyIdentifiers: false,
  },
  build: {
    outDir: resolve(__dirname, 'fpk/app/www'),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 3500,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'web/index.html'),
        callback: resolve(__dirname, 'web/callback.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/mermaid') || id.includes('node_modules/d3') || id.includes('node_modules/cytoscape') || id.includes('node_modules/elkjs')) {
            return 'lazy-mermaid';
          }
          if (id.includes('node_modules/katex')) {
            return 'lazy-katex';
          }
          if (id.includes('node_modules/docx')) {
            return 'lazy-docx';
          }
          if (id.includes('node_modules/@codemirror')) {
            return 'lazy-codemirror';
          }
          if (id.includes('node_modules/lowlight') || id.includes('node_modules/highlight.js')) {
            return 'lazy-highlight';
          }
          if (id.includes('node_modules/@tiptap') || id.includes('node_modules/prosemirror')) {
            return 'vendor-tiptap';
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
