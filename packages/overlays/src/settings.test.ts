import type { Database } from '@streamtool/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSET_LIMITS, checkAsset } from './assets.js';
import { OVERLAY_SETTINGS } from './registry.js';
import {
  checkValue,
  defaultOf,
  getSettings,
  InvalidSettingError,
  saveSettings,
  settingsSchema,
  withDefaults,
} from './settings.js';
import type { SettingField } from './settings-schema.js';
import { refreshTheme } from './theme.js';

const field = (f: object) => ({ key: 'k', label: 'K', ...f }) as SettingField;
const FILE = '123e4567-e89b-12d3-a456-426614174000.mp3';

describe('checkValue', () => {
  it.each(['width', 'height'])('takes only whole numbers for the canvas %s', (key) => {
    const found = OVERLAY_SETTINGS['pixel-canvas'].find((f) => f.key === key) as SettingField;
    expect(checkValue(found, 20)).toBe(20);
    expect(() => checkValue(found, 20.5)).toThrow(InvalidSettingError);
  });

  it.each([
    [{ type: 'text', maxLength: 3 }, 'abc', 'abcd'],
    [{ type: 'number', min: 1, max: 5 }, 5, 6],
    [{ type: 'number' }, 0, Number.NaN],
    [{ type: 'colour' }, '#FF1493', 'red'],
    [{ type: 'choice', options: ['a'] }, 'a', 'b'],
    [{ type: 'switch' }, false, 'false'],
    [{ type: 'list', maxItems: 1 }, ['a'], ['a', 'b']],
    [{ type: 'file', accept: 'sound' }, FILE, '../etc/passwd'],
  ])('%o accepts the good value and refuses the bad one', (def, good, bad) => {
    expect(checkValue(field(def), good)).toEqual(good);
    expect(() => checkValue(field(def), bad)).toThrow(InvalidSettingError);
  });
});

describe('stored settings', () => {
  const schema = [field({ type: 'number', default: 4, max: 10 })];

  it('falls back to the default for missing or no-longer-valid values', () => {
    expect(withDefaults(schema, {})).toEqual({ k: 4 });
    expect(withDefaults(schema, { k: 99 })).toEqual({ k: 4 });
    expect(withDefaults(schema, { k: 9, other: 1 })).toEqual({ k: 9 });
  });

  it('every declared default is itself valid', () => {
    for (const fields of Object.values(OVERLAY_SETTINGS)) {
      for (const f of fields) expect(checkValue(f, defaultOf(f))).toEqual(defaultOf(f));
    }
  });

  it('has no schema for prototype names', () => {
    expect(settingsSchema('__proto__')).toBeNull();
    expect(settingsSchema('constructor')).toBeNull();
  });

  it('merges a partial save and ignores unknown keys', async () => {
    const onConflictDoUpdate = vi.fn();
    const values = vi.fn(() => ({ onConflictDoUpdate }));
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ settings: { title: 'x' } }] }) }),
      insert: () => ({ values }),
    } as unknown as Database;
    const saved = await saveSettings(db, 'custom', { seconds: 9, nope: 1 });
    expect(saved).toMatchObject({ title: 'x', seconds: 9 });
    expect(saved).not.toHaveProperty('nope');
    await expect(saveSettings(db, 'custom', { seconds: 'a' })).rejects.toThrow('Banner seconds');
  });
});

describe('asset checks', () => {
  const png = Buffer.from('\x89PNG\r\n\x1a\n....', 'latin1');

  it('accepts a file whose content matches its extension', () => {
    expect(checkAsset('A.PNG', png)).toEqual({ kind: 'image', ext: '.png' });
  });

  it('refuses a wrong type, disguised content and svg', () => {
    expect(() => checkAsset('a.exe', png)).toThrow('unsupported');
    expect(() => checkAsset('a.svg', Buffer.from('<svg/>'))).toThrow('unsupported');
    expect(() => checkAsset('a.png', Buffer.from('<script>'))).toThrow('not really');
  });

  it('enforces the size limit per kind', () => {
    const big = Buffer.alloc(ASSET_LIMITS.image + 1);
    png.copy(big);
    expect(() => checkAsset('a.png', big)).toThrow('at most 10MB');
  });
});

describe('colours that follow the look', () => {
  afterEach(() => refreshTheme(lookDb({})));

  /** Answers every select with this stored row, and keeps what is inserted. */
  const lookDb = (settings: Record<string, unknown>, saved: unknown[] = []) =>
    ({
      select: () => ({ from: () => ({ where: async () => [{ settings }] }) }),
      insert: () => ({
        values: (row: { settings: unknown }) => {
          saved.push(row.settings);
          return { onConflictDoUpdate: async () => {} };
        },
      }),
    }) as unknown as Database;

  it("uses the look's colour, and stores only one that was changed", async () => {
    await refreshTheme(lookDb({ primary: '#112233' }));
    const saved: unknown[] = [];
    const db = lookDb({}, saved);
    expect((await getSettings(db, 'highlight')).colour).toBe('#112233');
    // the dashboard's form sends all fields, changed or not
    await saveSettings(db, 'highlight', { colour: '#112233' });
    await saveSettings(db, 'highlight', { colour: '#abcdef' });
    expect(saved).toEqual([
      expect.not.objectContaining({ colour: expect.anything() }),
      expect.objectContaining({ colour: '#abcdef' }),
    ]);
  });
});
