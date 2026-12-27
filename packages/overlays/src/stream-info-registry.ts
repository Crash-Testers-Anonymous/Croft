/** Registry entries of the info overlays (subathon), spread into registry.ts. */
import { SUBATHON_DEFAULTS, type SubathonRules } from '@streamtool/db';
import type { EventType } from '@streamtool/shared';
import type { SettingField } from './settings-schema.js';

/** All of these are fed by server pushes, not by raw StreamEvents. */
export const STREAM_INFO_EVENT_TYPES: Record<string, EventType[]> = {
  subathon: [],
};

export const STREAM_INFO_TEST_EVENTS: Record<
  string,
  { type: string; data: Record<string, unknown> }
> = {
  subathon: {
    type: 'subathon.update',
    data: {
      status: 'preview',
      remainingMs: 3_725_000,
      added: { seconds: 300, name: 'TestUser', kind: 'gift_sub' },
    },
  },
};

const amount = (key: keyof SubathonRules, label: string, hint?: string): SettingField => ({
  key,
  label,
  hint,
  type: 'number',
  default: SUBATHON_DEFAULTS[key],
  min: 0,
  max: 86_400,
});

export const STREAM_INFO_SETTINGS: Record<string, SettingField[]> = {
  subathon: [
    { key: 'title', type: 'text', label: 'Title', default: 'Subathon', maxLength: 40 },
    { key: 'showWhenIdle', type: 'switch', label: 'Show while no subathon runs', default: false },
    amount('initialMinutes', 'Starting time (minutes)'),
    amount('maxHours', 'Maximum length (hours)', 'Starting time plus everything added.'),
    amount('secondsSub', 'Seconds per sub or member', 'Twitch tier 1, YouTube, Kick, Patreon.'),
    amount('secondsSubTier2', 'Seconds per Twitch tier 2 sub'),
    amount('secondsSubTier3', 'Seconds per Twitch tier 3 sub'),
    amount('secondsGiftSub', 'Seconds per gifted sub or membership'),
    amount('secondsPer100Bits', 'Seconds per 100 bits', 'Twitch only.'),
    amount('secondsPerTip', 'Seconds per 1.00 tipped', 'In the tip cup unit.'),
    amount('secondsPerSuperchat', 'Seconds per 1.00 superchat', 'YouTube only.'),
    amount('secondsPer100Coins', 'Seconds per 100 TikTok coins', 'TikTok gifts.'),
  ],
};
