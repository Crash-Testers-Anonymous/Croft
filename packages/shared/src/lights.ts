/**
 * Room lights (Home Assistant): the settings shared by the dashboard, core's `!light` step and the
 * integrations service, plus colour parsing. Stored in the `integrations` row `homeassistant`.
 */
import { DEFAULT_THEME as THEME } from './theme.js';
import type { EventType } from './types.js';

export const LIGHT_EVENTS = {
  follow: { label: 'Follow', events: ['follow'], platforms: 'Twitch, Kick, TikTok' },
  subscribe: {
    label: 'Sub / gift sub / resub',
    events: ['subscribe', 'subscribe.gift', 'subscribe.milestone'],
    platforms: 'Twitch, YouTube, Kick (not TikTok)',
  },
  raid: { label: 'Raid', events: ['raid'], platforms: 'Twitch only' },
  cheer: { label: 'Bits cheer', events: ['cheer'], platforms: 'Twitch only' },
  superchat: { label: 'Super Chat', events: ['superchat'], platforms: 'YouTube only' },
  gift: { label: 'Gift', events: ['gift'], platforms: 'TikTok, YouTube' },
  donation: {
    label: 'Donation',
    events: ['donation'],
    platforms: 'Donation integrations (Ko-fi, StreamElements, ...)',
  },
} satisfies Record<string, { label: string; events: EventType[]; platforms: string }>;

export type LightEventKey = keyof typeof LIGHT_EVENTS;

export interface LightEffect {
  /** #rrggbb */
  colour: string;
  /** 1-100 percent */
  brightness: number;
  mode: 'solid' | 'flash';
  seconds: number;
}

export interface LightRule extends LightEffect {
  enabled: boolean;
}

export interface LightsSettings {
  url: string;
  /** Only `light.*` entities; nothing else is ever touched. */
  entities: string[];
  rules: Record<LightEventKey, LightRule>;
  commandEnabled: boolean;
  commandSeconds: number;
}

export const LIGHT_MAX_SECONDS = 120;

const COLOURS: Record<string, string> = {
  red: '#ff0000',
  orange: '#ff8000',
  yellow: '#ffee00',
  green: '#00ff00',
  neongreen: '#1fff3d',
  cyan: '#00ffff',
  teal: '#00b3a4',
  blue: '#0040ff',
  purple: '#8000ff',
  violet: '#8f00ff',
  magenta: '#ff00ff',
  pink: '#ff69b4',
  hotpink: '#ff1aa0',
  white: '#ffffff',
};

export const LIGHT_COLOUR_NAMES = Object.keys(COLOURS);

/** A colour name (spaces allowed, e.g. "hot pink") or #rgb / #rrggbb, as #rrggbb. */
export function parseColour(input: unknown): string | null {
  const text = String(input ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .slice(0, 20);
  if (Object.hasOwn(COLOURS, text)) return COLOURS[text] as string;
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)?.[1];
  if (!hex) return null;
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

export const colourToRgb = (colour: string): [number, number, number] => [
  Number.parseInt(colour.slice(1, 3), 16),
  Number.parseInt(colour.slice(3, 5), 16),
  Number.parseInt(colour.slice(5, 7), 16),
];

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fallback;
};

export function normaliseEffect(raw: unknown, fallback: LightEffect): LightEffect {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    colour: parseColour(r.colour) ?? fallback.colour,
    brightness: clamp(r.brightness, 1, 100, fallback.brightness),
    mode: r.mode === 'flash' || r.mode === 'solid' ? r.mode : fallback.mode,
    seconds: clamp(r.seconds, 1, LIGHT_MAX_SECONDS, fallback.seconds),
  };
}

const effect = (colour: string, mode: 'solid' | 'flash', seconds: number): LightRule => ({
  enabled: false,
  colour,
  brightness: 100,
  mode,
  seconds,
});

export const DEFAULT_LIGHT_RULES: Record<LightEventKey, LightRule> = {
  follow: effect(THEME.accent, 'solid', 5),
  subscribe: effect(THEME.primary, 'flash', 6),
  raid: effect(THEME.secondary, 'solid', 15),
  cheer: effect(THEME.secondary, 'flash', 4),
  superchat: effect(THEME.accent, 'flash', 6),
  gift: effect(THEME.primary, 'flash', 4),
  donation: effect(THEME.accent, 'flash', 6),
};

export function normaliseLightsSettings(raw: unknown): LightsSettings {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rules = (r.rules ?? {}) as Record<string, Record<string, unknown> | undefined>;
  return {
    url: typeof r.url === 'string' ? r.url.trim().replace(/\/+$/, '') : '',
    entities: Array.isArray(r.entities)
      ? [...new Set(r.entities.filter((e): e is string => /^light\.[a-z0-9_]+$/.test(String(e))))]
      : [],
    rules: Object.fromEntries(
      (Object.keys(LIGHT_EVENTS) as LightEventKey[]).map((key) => [
        key,
        {
          ...normaliseEffect(rules[key], DEFAULT_LIGHT_RULES[key]),
          enabled: rules[key]?.enabled === true,
        },
      ]),
    ) as Record<LightEventKey, LightRule>,
    commandEnabled: r.commandEnabled !== false,
    commandSeconds: clamp(r.commandSeconds, 1, LIGHT_MAX_SECONDS, 15),
  };
}

export function lightRuleFor(settings: LightsSettings, type: string): LightRule | null {
  for (const [key, meta] of Object.entries(LIGHT_EVENTS)) {
    if ((meta.events as string[]).includes(type)) {
      const rule = settings.rules[key as LightEventKey];
      return rule.enabled ? rule : null;
    }
  }
  return null;
}
