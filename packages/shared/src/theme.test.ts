import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, parseTheme, themeCss } from './theme.js';

describe('theme', () => {
  it("takes the host's colours, and the default for what is missing or no colour", () => {
    expect(parseTheme({ primary: '#ABCDEF', accent: 'red;}</style>', dark: 7 })).toEqual({
      ...DEFAULT_THEME,
      primary: '#abcdef',
    });
    expect(parseTheme(null)).toEqual(DEFAULT_THEME);
  });

  it('becomes variables', () => {
    expect(themeCss(DEFAULT_THEME)).toBe(
      ':root{--croft-primary:#38bdf8;--croft-secondary:#6366f1;--croft-accent:#fbbf24;--croft-dark:#0f172a}',
    );
  });

  it('no overlay or page uses a variable that does not exist', () => {
    const files = execFileSync('git', ['grep', '-l', '--', '--croft-', 'packages'], {
      encoding: 'utf8',
    });
    const used = files
      .split('\n')
      .filter((f) => f && !f.endsWith('.test.ts'))
      .flatMap((f) => readFileSync(f, 'utf8').match(/--croft-[a-z]+/g) ?? []);
    expect(new Set(used)).toEqual(new Set(Object.keys(DEFAULT_THEME).map((k) => `--croft-${k}`)));
  });
});
