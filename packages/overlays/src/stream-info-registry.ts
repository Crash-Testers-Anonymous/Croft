/** Registry entries of the info overlays (subathon, goals, event list, labels), spread into registry.ts. */
import { SUBATHON_DEFAULTS, type SubathonRules } from '@streamtool/db';
import type { EventType } from '@streamtool/shared';
import type { SettingField } from './settings-schema.js';

const person = (id: number, kind: string, name: string, quantity = 1, money = 0) => ({
  id,
  kind,
  platform: 'twitch',
  name,
  quantity,
  money,
});

const TEST_SUPPORTERS = {
  preview: true,
  unit: '$',
  recent: [
    person(5, 'raid', 'RaidLeader', 42),
    person(4, 'tip', 'BigTipper', 1, 10),
    person(3, 'bits', 'Cheerful', 500),
    person(2, 'gift_sub', 'Generous', 5),
    person(1, 'follow', 'NewFriend'),
  ],
  latest: {
    follow: person(1, 'follow', 'NewFriend'),
    sub: person(6, 'sub', 'LoyalOne'),
    gifter: person(2, 'gift_sub', 'Generous', 5),
    bits: person(3, 'bits', 'Cheerful', 500),
    tip: person(4, 'tip', 'BigTipper', 1, 10),
    raid: person(5, 'raid', 'RaidLeader', 42),
  },
  top: {
    tipper: { name: 'BigTipper', total: 45 },
    cheerer: { name: 'Cheerful', total: 1500 },
    gifter: { name: 'Generous', total: 25 },
  },
};

/** All but the screens' chat are fed by server pushes, not by raw StreamEvents. */
export const STREAM_INFO_EVENT_TYPES: Record<string, EventType[]> = {
  subathon: [],
  goals: [],
  'event-list': [],
  labels: [],
  screens: ['chat.message', 'message.delete', 'ban', 'timeout', 'chat.clear', 'moderation.flag'],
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
  'event-list': { type: 'supporters.update', data: TEST_SUPPORTERS },
  labels: { type: 'supporters.update', data: TEST_SUPPORTERS },
  screens: {
    type: 'countdown.update',
    data: { preview: true, remainingMs: 300_000, supporters: TEST_SUPPORTERS },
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

const toggle = (key: string, label: string, hint?: string): SettingField => ({
  key,
  type: 'switch',
  label,
  default: true,
  hint,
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
  'event-list': [
    {
      key: 'layout',
      type: 'choice',
      label: 'Layout',
      default: 'list',
      options: ['list', 'ticker'],
    },
    { key: 'maxItems', type: 'number', label: 'Entries shown', default: 5, min: 1, max: 30 },
    toggle('showFollows', 'Follows', 'Twitch, TikTok and Kick. YouTube reports none.'),
    toggle('showSubs', 'Subs and gifts', 'TikTok reports none.'),
    toggle('showBits', 'Bits and TikTok gifts'),
    toggle('showTips', 'Tips and superchats'),
    toggle('showRaids', 'Raids', 'Twitch only.'),
  ],
  labels: [
    {
      key: 'label',
      type: 'choice',
      label: 'Label',
      default: 'latest-follower',
      options: [
        'latest-follower',
        'latest-sub',
        'latest-gifter',
        'latest-cheer',
        'latest-tip',
        'latest-raid',
        'top-tipper',
        'top-cheerer',
        'top-gifter',
      ],
      hint: 'One browser source per label: add ?label=top-tipper to the URL.',
    },
    { key: 'title', type: 'text', label: 'Own title (empty = the label name)', default: '' },
    {
      key: 'scope',
      type: 'choice',
      label: 'Top supporters count',
      default: 'stream',
      options: ['stream', 'all-time'],
    },
  ],
  screens: [
    {
      key: 'screen',
      type: 'choice',
      label: 'Screen',
      default: 'starting',
      options: ['starting', 'brb', 'ending'],
      hint: 'One browser source per scene: add ?screen=brb or ?screen=ending to the URL.',
    },
    { key: 'startingTitle', type: 'text', label: 'Starting title', default: 'Starting soon' },
    { key: 'brbTitle', type: 'text', label: 'BRB title', default: 'Be right back' },
    { key: 'endingTitle', type: 'text', label: 'Ending title', default: 'Thanks for watching' },
    toggle('showBackground', 'Animated background'),
    {
      key: 'background',
      type: 'text',
      label: 'Own background: the name of a custom overlay (empty = the plain one)',
      default: process.env.THEME_BACKGROUND ?? '',
      maxLength: 64,
    },
    toggle('showChat', 'Chat', 'Messages automod would act on are left out.'),
    toggle('showEvents', 'Latest events'),
    {
      key: 'socialLinks',
      type: 'list',
      label: 'Social links, one shown at a time',
      default: [],
      maxItems: 12,
    },
    { key: 'rotateSeconds', type: 'number', label: 'Seconds per link', default: 8, min: 2 },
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
