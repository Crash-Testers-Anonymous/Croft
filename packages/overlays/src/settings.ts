/** Validation and storage of per-overlay settings (table overlay_settings). */
import { type Database, overlayAssets, overlaySettings, THEME_SETTINGS } from '@streamtool/db';
import type { Theme } from '@streamtool/shared/theme';
import { eq } from 'drizzle-orm';
import { LIVE_EXTRAS } from './live-extras.js';
import { OVERLAY_SETTINGS } from './registry.js';
import type { SettingField } from './settings-schema.js';
import { currentTheme } from './theme.js';

export class InvalidSettingError extends Error {}

const DEFAULT_TEXT_LENGTH = 500;
const DEFAULT_LIST_ITEMS = 100;
const LIST_ITEM_LENGTH = 200;
const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
const FILE_RE = /^[a-f0-9-]{36}\.[a-z0-9]{3,4}$/;

export type Settings = Record<string, unknown>;

export function settingsSchema(overlay: string): SettingField[] | null {
  return Object.hasOwn(OVERLAY_SETTINGS, overlay) ? OVERLAY_SETTINGS[overlay] : null;
}

/** Returns the value as it may be stored, or throws InvalidSettingError. */
export function checkValue(field: SettingField, value: unknown): unknown {
  const fail = (why: string): never => {
    throw new InvalidSettingError(`${field.label}: ${why}`);
  };
  switch (field.type) {
    case 'text': {
      const max = field.maxLength ?? DEFAULT_TEXT_LENGTH;
      if (typeof value !== 'string') return fail('must be text');
      return value.length > max ? fail(`at most ${max} characters`) : value;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number');
      if (field.integer && !Number.isInteger(value)) return fail('must be a whole number');
      if (field.min !== undefined && value < field.min) return fail(`at least ${field.min}`);
      if (field.max !== undefined && value > field.max) return fail(`at most ${field.max}`);
      return value;
    }
    case 'colour':
      return typeof value === 'string' && COLOUR_RE.test(value)
        ? value
        : fail('must be a colour like #38bdf8');
    case 'choice':
      return typeof value === 'string' && field.options.includes(value)
        ? value
        : fail(`must be one of ${field.options.join(', ')}`);
    case 'switch':
      return typeof value === 'boolean' ? value : fail('must be on or off');
    case 'list': {
      const max = field.maxItems ?? DEFAULT_LIST_ITEMS;
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return fail('must be a list of text');
      }
      if (value.length > max) return fail(`at most ${max} entries`);
      return value.some((v: string) => v.length > LIST_ITEM_LENGTH)
        ? fail(`each entry at most ${LIST_ITEM_LENGTH} characters`)
        : value;
    }
    case 'file':
      return typeof value === 'string' && (value === '' || FILE_RE.test(value))
        ? value
        : fail('unknown file');
  }
}

/** A field's default; `theme:primary` and so on is that colour of the host's look. */
export function defaultOf(field: SettingField): unknown {
  if (field.type !== 'colour' || !field.default.startsWith('theme:')) return field.default;
  return currentTheme()[field.default.slice('theme:'.length) as keyof Theme];
}

/** Defaults overlaid with stored values. A stored value the schema no longer accepts is dropped. */
export function withDefaults(schema: SettingField[], stored: Settings): Settings {
  return Object.fromEntries(
    schema.map((field) => {
      try {
        if (Object.hasOwn(stored, field.key)) {
          return [field.key, checkValue(field, stored[field.key])];
        }
      } catch {
        // fall through to the default
      }
      return [field.key, defaultOf(field)];
    }),
  );
}

async function loadStored(db: Database, overlay: string): Promise<Settings> {
  const [row] = await db.select().from(overlaySettings).where(eq(overlaySettings.overlay, overlay));
  return row?.settings ?? {};
}

export async function getSettings(db: Database, overlay: string): Promise<Settings> {
  return withDefaults(settingsSchema(overlay) ?? [], await loadStored(db, overlay));
}

/** Merges `input` into the stored settings. Keys the schema does not declare are ignored. */
export async function saveSettings(
  db: Database,
  overlay: string,
  input: Settings,
): Promise<Settings> {
  const schema = settingsSchema(overlay) ?? [];
  const next = await getSettings(db, overlay);
  for (const field of schema) {
    if (Object.hasOwn(input, field.key)) next[field.key] = checkValue(field, input[field.key]);
  }
  // A colour that is still the one of the look is not stored, so that it keeps following it.
  const stored = Object.fromEntries(
    Object.entries(next).filter(([key, value]) => {
      const field = schema.find((f) => f.key === key);
      return !(
        field?.type === 'colour' &&
        field.default.startsWith('theme:') &&
        value === defaultOf(field)
      );
    }),
  );
  await db
    .insert(overlaySettings)
    .values({ overlay, settings: stored })
    .onConflictDoUpdate({
      target: overlaySettings.overlay,
      set: { settings: stored, updatedAt: new Date() },
    });
  return next;
}

export const assetUrl = (fileName: string) => `/overlays/assets/files/${fileName}`;

export interface LiveSettings {
  settings: Settings;
  types: Record<string, SettingField['type']>;
}

/** What an open overlay receives: file settings as URLs, '' when the asset is gone. */
export async function liveSettings(db: Database, overlay: string): Promise<LiveSettings> {
  const schema = settingsSchema(overlay) ?? [];
  const settings = await getSettings(db, overlay);
  const files = schema.filter((f) => f.type === 'file' && settings[f.key]);
  if (files.length > 0) {
    const known = new Set(
      (await db.select({ fileName: overlayAssets.fileName }).from(overlayAssets)).map(
        (a) => a.fileName,
      ),
    );
    for (const f of files) {
      const name = String(settings[f.key]);
      settings[f.key] = known.has(name) ? assetUrl(name) : '';
    }
  }
  Object.assign(settings, await LIVE_EXTRAS[overlay]?.(db));
  if (overlay === 'screens') {
    const look = (await liveSettings(db, THEME_SETTINGS)).settings;
    for (const key of ['logo', 'backgroundImage', 'backgroundVideo', 'backgroundOverlay']) {
      settings[key] = look[key];
    }
  }
  return { settings, types: Object.fromEntries(schema.map((f) => [f.key, f.type])) };
}
