/** Registry entries of the info overlays (subathon, goals), spread into registry.ts. */
import { SUBATHON_DEFAULTS, type SubathonRules } from '@streamtool/db';
import type { EventType } from '@streamtool/shared';
import type { SettingField } from './settings-schema.js';

/** All of these are fed by server pushes, not by raw StreamEvents. */
export const STREAM_INFO_EVENT_TYPES: Record<string, EventType[]> = {
  subathon: [],
  goals: [],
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
  goals: {
    type: 'goals.update',
    data: {
      preview: true,
      goals: [
        { kind: 'follow', label: 'Follower goal', current: 87, target: 125, moved: true },
        { kind: 'sub', label: 'Sub goal', current: 50, target: 50, justCompleted: true },
      ],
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

const goal = (kind: string, name: string, target: number, hint?: string): SettingField[] => [
  { key: `${kind}On`, type: 'switch', label: `${name} goal`, default: false, hint },
  { key: `${kind}Label`, type: 'text', label: `${name} title`, default: '', maxLength: 40 },
  { key: `${kind}Target`, type: 'number', label: `${name} target`, default: target, min: 1 },
  {
    key: `${kind}Start`,
    type: 'number',
    label: `${name} already there`,
    default: 0,
    min: 0,
    hint: 'What you have now. New ones are added to it from when the goal is switched on.',
  },
];

export const STREAM_INFO_SETTINGS: Record<string, SettingField[]> = {
  goals: [
    ...goal(
      'follow',
      'Follower',
      100,
      'Twitch, TikTok and Kick. YouTube reports no new followers.',
    ),
    ...goal('sub', 'Sub', 50, 'Subs, resubs, members and gifts. TikTok reports none.'),
    ...goal('bits', 'Bits', 5000, 'Twitch only.'),
    ...goal('tip', 'Tip', 100, 'Tips and YouTube superchats, in the tip cup unit.'),
    { key: 'jokeMode', type: 'switch', label: 'Joke mode: the goal runs away', default: false },
    {
      key: 'jokeCloseAt',
      type: 'number',
      label: 'Close means percent',
      default: 90,
      min: 50,
      max: 99,
    },
    { key: 'jokeStep', type: 'number', label: 'Moves by percent', default: 25, min: 1, max: 500 },
    {
      key: 'show',
      type: 'choice',
      label: 'Goals on this browser source',
      default: 'all',
      options: ['all', 'follow', 'sub', 'bits', 'tip'],
      hint: 'Or add ?show=sub to the URL.',
    },
  ],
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
