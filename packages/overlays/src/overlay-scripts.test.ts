import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const OVERLAYS_DIR = new URL('../public/overlays/', import.meta.url);

describe('bundled overlay scripts', () => {
  it('register streamtool.on handlers that take the event as their only argument', () => {
    // streamtool.js's _dispatch invokes every handler with exactly one argument (the event), so a
    // handler written as `(_event, data) => …` always sees `data` undefined and throws inside
    // _safeInvoke — the overlay silently never updates on stream.
    const offenders: string[] = [];
    for (const name of readdirSync(OVERLAYS_DIR)) {
      let source: string;
      try {
        source = readFileSync(new URL(`${name}/script.js`, OVERLAYS_DIR), 'utf8');
      } catch {
        continue;
      }
      const twoArgHandlers = source.match(/streamtool\.on\([^,]+,\s*\(\s*\w+\s*,\s*\w+\s*\)\s*=>/g);
      for (const match of twoArgHandlers ?? []) offenders.push(`${name}: ${match}`);
    }
    expect(offenders).toEqual([]);
  });
});
