import { defineConfig } from 'vitest/config';
// @ts-expect-error plain ESM helper shared with vite.config.ts
import { patchMuyaIndexSource } from './scripts/patchMuyaSource.mjs';

export default defineConfig({
  plugins: [
    {
      name: 'vitest-stub-assets-and-patch-muya',
      enforce: 'pre',
      load(id) {
        if (/\.(png|jpe?g|gif|webp|woff2?|ttf|eot|svg)(\?.*)?$/i.test(id)) {
          return 'export default "";';
        }
        return null;
      },
      transform(code, id) {
        if (id.includes('@muyajs/core/lib/es/index.js')) {
          return { code: patchMuyaIndexSource(code), map: null };
        }
        return null;
      },
    },
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
    css: false,
    server: {
      deps: {
        inline: ['@muyajs/core'],
      },
    },
  },
});
