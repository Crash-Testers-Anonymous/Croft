import type { EventType } from '@streamtool/shared';
import type { SettingField } from './settings-schema.js';

export interface OverlayDef {
  name: string;
  type: 'builtin' | 'user';
  /** Absolute path to the directory this overlay's assets live in — used to resolve sibling asset requests. */
  dir: string;
  /** Absolute path to the HTML file to serve for this overlay. May be outside `dir` (a bare `<name>.html` drop). */
  entry: string;
  /** False for a bare `<name>.html` drop — there's no sibling folder to serve css/js assets from. */
  hasAssets: boolean;
  /** StreamEvent types forwarded to this overlay's WS clients. '*' forwards everything. */
  eventTypes: EventType[] | '*';
}

/**
 * Per-overlay event-type filtering happens here, server-side, so a chatty
 * overlay (chat-box) doesn't waste bandwidth on WS clients that only care
 * about alerts, and vice versa. streamtool.js still exposes `.on(type, cb)`
 * client-side for overlays that want to filter further within their set.
 */
export const BUILTIN_EVENT_TYPES: Record<string, EventType[] | '*'> = {
  'alert-box': [
    'follow',
    'subscribe',
    'subscribe.gift',
    'subscribe.milestone',
    'cheer',
    'superchat',
    'gift',
    'donation',
    'raid',
    'host',
  ],
  'chat-box': ['chat.message', 'chat.command'],
  // Same StreamEvent feed as chat-box — a separate overlay entirely (not a `?layout=` query param
  // on chat-box), so a streamer picks between the two by pointing OBS at two different Browser
  // Source URLs, identical to picking between any other two built-in overlays. See its script.js
  // top comment for the full rationale.
  'chat-box-horizontal': ['chat.message', 'chat.command'],
  'first-time-chatter': ['chat.message', 'chat.command'],
  'tts-player': [], // the TTS/SFX/media queue's audio sink — fed by tts-player.ts, not StreamEvents
  pokeball: [], // the active Pokemon, set from the dashboard (pokeball.ts)
  'media-request': [], // driven entirely by overlay.trigger commands, not StreamEvents
  counter: [], // same — driven by counter.increment/decrement/reset action steps' overlay.trigger
  bingo: [], // same — driven entirely by game.bingo_mark/game.bingo_new's overlay.trigger pushes
  raffle: [], // driven by raffle.create/enter/close/cancel action steps' overlay.trigger pushes
  poll: [], // driven by poll.create/vote/close/cancel action steps' overlay.trigger pushes
  queue: [], // driven entirely by queue.join/manage action steps' overlay.trigger pushes (D4)
  clips: [], // BRB filler (D5) — fetches its own pool via /overlays/clips/pool, advances client-side
  credits: [], // end-credits roll (D6) — fetches its own snapshot via /overlays/credits/snapshot
  'heart-rate': ['heartrate.update'],
  'sub-train': [
    'hypetrain.begin',
    'hypetrain.progress',
    'hypetrain.end',
    'hypetrain.cooldown',
    'subscribe',
    'subscribe.gift',
  ],
  'emote-wall': ['chat.message'],
  'tip-cup': ['cheer', 'subscribe', 'subscribe.gift', 'superchat', 'gift', 'donation'],
  // Kappagen, emote combos and confetti/fireworks/hearts (fx.start pushes from action steps).
  'emote-fx': ['chat.message', 'chat.command'],
  shoutout: [], // one card at a time, pushed by shoutout.ts
  custom: '*',
};

export const BUILTIN_OVERLAY_NAMES = Object.keys(BUILTIN_EVENT_TYPES);

/**
 * Test-fire (the dashboard's Overlays page button) used to always send a generic
 * `{ type: 'test.event', data: { message: 'Test alert!' } }`. That only ever did anything
 * visible on alert-box, since it's the only builtin overlay whose script listens on
 * `streamtool.on('*', ...)` — every other overlay (sub-train included) only listens for its own
 * specific event types and silently ignores an event type it's never heard of. This gives each
 * builtin overlay a payload shaped like what it actually listens for, so test-fire exercises the
 * same render path a real event would. Overlays not listed here (media-request — firing it would
 * actually attempt to play a video with no real URL to give it; custom/user overlays, whose
 * script is unknown) keep falling back to the generic test.event in http.ts.
 */
export const DEFAULT_TEST_EVENTS: Record<string, { type: string; data: Record<string, unknown> }> =
  {
    'alert-box': { type: 'follow', data: {} },
    'chat-box': { type: 'chat.message', data: { text: 'This is a test chat message!' } },
    'chat-box-horizontal': {
      type: 'chat.message',
      data: { text: 'This is a test chat message!' },
    },
    'first-time-chatter': {
      type: 'chat.message',
      data: { message: 'hi!', isFirstTimeChatter: true },
    },
    'sub-train': {
      type: 'hypetrain.begin',
      data: {
        level: 1,
        progress: 5,
        goal: 10,
        topContributors: [{ userName: 'TestUser', total: 3 }],
      },
    },
    'emote-wall': { type: 'chat.message', data: {} },
    pokeball: { type: 'pokeball.active', data: { pokemon: { id: 25, name: 'Pikachu' } } },
    'heart-rate': { type: 'heartrate.update', data: { bpm: 92 } },
    'tip-cup': { type: 'tip-cup.update', data: { total: 42, goal: 100, unitLabel: '$' } },
    counter: { type: 'counter.update', data: { counterId: 0, name: 'Deaths', value: 7 } },
    bingo: {
      type: 'bingo.mark',
      data: {
        squares: Array.from({ length: 25 }, (_, i) =>
          i === 12 ? null : { text: `Test phrase ${i + 1}`, marked: i < 5 },
        ),
      },
    },
    raffle: {
      type: 'raffle.open',
      data: {
        name: 'Test Raffle',
        winnerCount: 1,
        entryCost: null,
        endsAt: null,
        entryCount: 12,
      },
    },
    poll: {
      type: 'poll.open',
      data: {
        question: 'What should we play?',
        options: ['Game A', 'Game B', 'Game C'],
        votes: [5, 2, 8],
      },
    },
    queue: {
      type: 'queue.update',
      data: {
        entries: [
          { username: 'TestUser', position: 1 },
          { username: 'AnotherViewer', position: 2 },
        ],
      },
    },
    // clips/credits have no meaningful WS test event — both overlays fetch their own state via
    // REST on load (see clips/script.js and credits/script.js), not via a pushed StreamEvent, so
    // test-fire just falls through to the generic test.event fallback for these two.
    // Shows off the example overlay's alert-banner handling out of the box, rather than the
    // generic test.event fallback (which that overlay's BIG_EVENT_MESSAGES map doesn't react to).
    custom: { type: 'follow', data: {} },
    'emote-fx': { type: 'fx.start', data: { effect: 'kappagen' } },
    shoutout: {
      type: 'shoutout.show',
      data: {
        card: {
          platform: 'twitch',
          displayName: 'TestStreamer',
          avatarUrl: null,
          game: 'Just Chatting',
          clip: null,
        },
      },
    },
  };

export function isBuiltinOverlayName(name: string): boolean {
  return name in BUILTIN_EVENT_TYPES;
}

const NAME_RE = /^[a-zA-Z0-9_-]+$/;

/** Shared by HTTP routing, WS auth, and discovery — an overlay name may never carry path separators or dots. */
export function isSafeOverlayName(name: string): boolean {
  return NAME_RE.test(name);
}

/**
 * Settings per overlay: declare them here and the dashboard's Overlays page draws the form. See
 * docs/OVERLAYS.md.
 */
export const OVERLAY_SETTINGS: Record<string, SettingField[]> = {
  // Alert box defaults. Variants (sounds, pictures, texts, tiers) are on the Alerts page.
  'alert-box': [
    { key: 'duration', type: 'number', label: 'Seconds on screen', default: 5, min: 1, max: 60 },
    { key: 'volume', type: 'number', label: 'Volume %', default: 80, min: 0, max: 100 },
    {
      key: 'filter',
      type: 'switch',
      label: 'Run names and messages of the built-in alerts through auto-mod',
      default: false,
      hint: 'Alert types with a variant are always checked.',
    },
    { key: 'bg', type: 'colour', label: 'Card colour', default: '#14141e' },
    { key: 'bgOpacity', type: 'number', label: 'Card opacity %', default: 85, min: 0, max: 100 },
    { key: 'text', type: 'colour', label: 'Text colour', default: '#ffffff' },
  ],
  'emote-fx': [
    { key: 'combo', type: 'switch', label: 'Count emote combos', default: true },
    {
      key: 'comboThreshold',
      type: 'number',
      label: 'Messages for a combo',
      default: 5,
      min: 2,
      max: 100,
    },
    {
      key: 'comboSeconds',
      type: 'number',
      label: 'Seconds a combo stays open',
      default: 10,
      min: 2,
      max: 120,
    },
    { key: 'count', type: 'number', label: 'Emotes per kappagen', default: 60, min: 5, max: 150 },
    { key: 'size', type: 'number', label: 'Emote size (px)', default: 72, min: 24, max: 200 },
    { key: 'seconds', type: 'number', label: 'Effect seconds', default: 6, min: 2, max: 30 },
    {
      key: 'channel',
      type: 'text',
      label: 'Twitch channel name',
      default: '',
      maxLength: 25,
      hint: 'For FFZ emotes.',
    },
    {
      key: 'twitchUserId',
      type: 'text',
      label: 'Twitch user id',
      default: '',
      maxLength: 20,
      hint: 'For 7TV and BTTV emotes.',
    },
  ],
  shoutout: [
    {
      key: 'raiders',
      type: 'switch',
      label: 'Shout out raiders by itself (Twitch)',
      default: false,
    },
    { key: 'clips', type: 'switch', label: 'Play one of their clips', default: true },
    {
      key: 'seconds',
      type: 'number',
      label: 'Longest clip, seconds',
      default: 30,
      min: 5,
      max: 60,
    },
    {
      key: 'cardSeconds',
      type: 'number',
      label: 'Seconds without a clip',
      default: 8,
      min: 3,
      max: 30,
    },
  ],
  // The example overlay. Every default matches how it looked before it had settings.
  custom: [
    { key: 'title', type: 'text', label: 'Banner title', default: '', maxLength: 80 },
    { key: 'seconds', type: 'number', label: 'Banner seconds', default: 4, min: 1, max: 60 },
    { key: 'colour', type: 'colour', label: 'Banner text colour', default: '#ffffff' },
    {
      key: 'position',
      type: 'choice',
      label: 'Banner position',
      default: 'top',
      options: ['top', 'bottom'],
    },
    { key: 'debug', type: 'switch', label: 'Show the event log', default: true },
    { key: 'ignore', type: 'list', label: 'Names to ignore', default: [] },
    { key: 'sound', type: 'file', label: 'Banner sound', default: '', accept: 'sound' },
  ],
};
