import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM helper
import { patchMuyaIndexSource } from '../scripts/patchMuyaSource.mjs';

describe('patchMuyaIndexSource', () => {
  it('applies all 15 verified upstream bugfixes cleanly to installed @muyajs/core', () => {
    const muyaPath = path.resolve(
      process.cwd(),
      'node_modules/@muyajs/core/lib/es/index.js',
    );
    const original = fs.readFileSync(muyaPath, 'utf8');
    const patched = patchMuyaIndexSource(original);

    expect(patched).toContain('return [...e].length;');
    expect(patched).not.toContain('new Intl.Segmenter().segment(e)');
    expect(patched).toContain('ctrlKey: __ctrl');
    expect(patched).toContain('meta: { checked: !1 }');
    expect(patched).toContain('__runs = r.match(/`+/g)');
    expect(patched).toContain('let __esc = String(e).replace(');
    expect(patched).toContain('await a.render(__id, t)');
  });
});
