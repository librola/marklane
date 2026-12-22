import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'vitest-stub-assets',
      enforce: 'pre',
      load(id) {
        if (/\.(png|jpe?g|gif|webp|woff2?|ttf|eot|svg)(\?.*)?$/i.test(id)) {
          return 'export default "";';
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
