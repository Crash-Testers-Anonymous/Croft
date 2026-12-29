/** Alert box variants (table alert_variants): per alert type, from an amount up. */

import { alertVariants, type Database, overlayAssets } from '@streamtool/db';
import { THEME } from '@streamtool/shared/theme';
import { asc, eq } from 'drizzle-orm';
import {
  assetUrl,
  checkValue,
  InvalidSettingError,
  type Settings,
  withDefaults,
} from './settings.js';
import type { SettingField } from './settings-schema.js';

/** Which connected platforms send each alert type today, and what `amount` means for it. */
export const ALERT_TYPES = [
  { type: 'follow', label: 'Follow', platforms: ['Twitch', 'Kick', 'TikTok'], amount: '' },
  {
    type: 'subscribe',
    label: 'Subscribe / member',
    platforms: ['Twitch', 'YouTube', 'Kick', 'Patreon', 'Ko-fi'],
    amount: 'tier 1, 2 or 3 (Twitch), otherwise 1',
  },
  {
    type: 'subscribe.gift',
    label: 'Gifted subs',
    platforms: ['Twitch', 'YouTube', 'Kick'],
    amount: 'number of subs',
  },
  {
    type: 'subscribe.milestone',
    label: 'Resub / member milestone',
    platforms: ['Twitch', 'YouTube', 'Kick'],
    amount: 'months',
  },
  { type: 'cheer', label: 'Bits', platforms: ['Twitch'], amount: 'bits' },
  {
    type: 'superchat',
    label: 'Super Chat',
    platforms: ['YouTube'],
    amount: 'money, in its own currency',
  },
  {
    type: 'gift',
    label: 'Gift',
    platforms: ['TikTok', 'YouTube (gifted memberships)', 'Throne'],
    amount: 'TikTok coins, YouTube memberships or Throne price: pick the unit',
  },
  {
    type: 'donation',
    label: 'Donation',
    platforms: ['StreamElements', 'Ko-fi', 'PayPal', 'DonorDrive', 'TITS'],
    amount: 'money, in its own currency',
  },
  { type: 'raid', label: 'Raid', platforms: ['Twitch'], amount: 'viewers' },
  { type: 'host', label: 'Host', platforms: [], amount: '' },
] as const;

export const SYNTH_SOUNDS = ['none', 'chime', 'fanfare', 'coin', 'pop', 'sparkle'];

export const VARIANT_FIELDS: SettingField[] = [
  {
    key: 'unit',
    type: 'choice',
    label: 'What "from amount" counts',
    default: 'any',
    options: ['any', 'coins', 'memberships', 'money'],
    hint: 'coins = TikTok, memberships = YouTube gifted memberships, money = Throne. "any" only with an amount of 0.',
  },
  {
    key: 'title',
    type: 'text',
    label: 'Headline',
    default: '',
    maxLength: 200,
    hint: 'Placeholders: {name} {amount} {months} {total} {viewers} {message} {platform}. Empty keeps the built-in sentence.',
  },
  {
    key: 'message',
    type: 'text',
    label: 'Second line',
    default: '{message}',
    maxLength: 200,
    hint: "{message} is the viewer's own message.",
  },
  { key: 'image', type: 'file', label: 'Picture', default: '', accept: 'image' },
  {
    key: 'video',
    type: 'file',
    label: 'Video (replaces the picture)',
    default: '',
    accept: 'video',
  },
  { key: 'sound', type: 'choice', label: 'Built-in sound', default: 'none', options: SYNTH_SOUNDS },
  { key: 'soundFile', type: 'file', label: 'Uploaded sound (wins)', default: '', accept: 'sound' },
  { key: 'volume', type: 'number', label: 'Volume %', default: 80, min: 0, max: 100 },
  {
    key: 'seconds',
    type: 'number',
    label: 'Seconds on screen (0 = overlay setting)',
    default: 0,
    min: 0,
    max: 60,
  },
  {
    key: 'style',
    type: 'choice',
    label: 'Look',
    default: 'neon',
    options: ['neon', 'classic', 'banner', 'clear'],
  },
  {
    key: 'layout',
    type: 'choice',
    label: 'Layout',
    default: 'stacked',
    options: ['stacked', 'side'],
  },
  {
    key: 'animation',
    type: 'choice',
    label: 'Animation',
    default: 'bounce',
    options: ['pop', 'slide', 'bounce'],
  },
  { key: 'colour', type: 'colour', label: 'Accent colour', default: THEME.primary },
];

export interface VariantInput {
  eventType: string;
  name: string;
  minAmount: number;
  enabled: boolean;
  config: Settings;
}

export function isAlertType(type: unknown): boolean {
  return ALERT_TYPES.some((t) => t.type === type);
}

/** Returns the variant as it may be stored, or throws InvalidSettingError. */
export function checkVariant(input: Record<string, unknown>): VariantInput {
  const eventType = String(input.eventType ?? '');
  if (!isAlertType(eventType)) throw new InvalidSettingError('Unknown alert type.');
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 80) throw new InvalidSettingError('Name: 1 to 80 characters.');
  const minAmount = Number(input.minAmount ?? 0);
  if (!Number.isFinite(minAmount) || minAmount < 0 || minAmount > 1e9) {
    throw new InvalidSettingError('From amount: a number of 0 or more.');
  }
  const raw = (input.config ?? {}) as Settings;
  const config = Object.fromEntries(
    VARIANT_FIELDS.map((f) => [
      f.key,
      Object.hasOwn(raw, f.key) ? checkValue(f, raw[f.key]) : f.default,
    ]),
  );
  // Only `gift` mixes units; 100 coins and 100 memberships are very different gifts.
  if (eventType !== 'gift') config.unit = 'any';
  else if (minAmount > 0 && config.unit === 'any') {
    throw new InvalidSettingError('Pick what the amount counts: coins, memberships or money.');
  }
  return { eventType, name, minAmount, enabled: input.enabled !== false, config };
}

export function listVariants(db: Database) {
  return db
    .select()
    .from(alertVariants)
    .orderBy(asc(alertVariants.minAmount), asc(alertVariants.id));
}

export async function createVariant(db: Database, input: Record<string, unknown>) {
  const [row] = await db.insert(alertVariants).values(checkVariant(input)).returning();
  return row;
}

export async function updateVariant(db: Database, id: number, input: Record<string, unknown>) {
  const [row] = await db
    .update(alertVariants)
    .set(checkVariant(input))
    .where(eq(alertVariants.id, id))
    .returning();
  return row;
}

export async function deleteVariant(db: Database, id: number): Promise<boolean> {
  const rows = await db.delete(alertVariants).where(eq(alertVariants.id, id)).returning();
  return rows.length > 0;
}

/** The variants as the alert box gets them: file fields as URLs, '' when the file is gone. */
export async function liveVariants(db: Database) {
  const rows = await listVariants(db);
  const files = new Set(
    (await db.select({ fileName: overlayAssets.fileName }).from(overlayAssets)).map(
      (a) => a.fileName,
    ),
  );
  return rows.map((row) => {
    const config = withDefaults(VARIANT_FIELDS, row.config);
    for (const f of VARIANT_FIELDS) {
      if (f.type !== 'file') continue;
      const name = String(config[f.key]);
      config[f.key] = files.has(name) ? assetUrl(name) : '';
    }
    return {
      id: row.id,
      eventType: row.eventType,
      minAmount: row.minAmount,
      enabled: row.enabled,
      ...config,
    };
  });
}
