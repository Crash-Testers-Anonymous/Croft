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
  custom: '*',
  // Chat features (STREAM-48/53). The highlight also hears moderation, to take a message down.
  highlight: ['message.delete', 'ban', 'timeout', 'chat.clear'],
  'screen-toys': [], // driven by the toy.play step and the OBS integration's overlay.trigger pushes
  'pixel-canvas': [], // driven by the pixel.paint step's overlay.trigger pushes
};

// Both chat boxes take deleted and timed-out messages off screen (STREAM-48).
for (const name of ['chat-box', 'chat-box-horizontal']) {
  (BUILTIN_EVENT_TYPES[name] as EventType[]).push('message.delete', 'ban', 'timeout', 'chat.clear');
}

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
    highlight: {
      type: 'highlight.show',
      data: {
        kind: 'message',
        platform: 'twitch',
        name: 'TestViewer',
        text: 'This is a highlighted test message!',
      },
    },
    'screen-toys': { type: 'toy.play', data: { toy: 'tomatoes', count: 12, seconds: 6 } },
    'pixel-canvas': { type: 'pixel.set', data: { x: 3, y: 2, colour: '#38bdf8' } },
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
  // Chat features (STREAM-48/53/54). Everything that changes an existing overlay starts off.
  highlight: [
    {
      key: 'questionsOpen',
      type: 'switch',
      label: 'Q&A open (!ask collects questions)',
      default: false,
    },
    { key: 'colour', type: 'colour', label: 'Accent colour', default: '#38bdf8' },
    {
      key: 'position',
      type: 'choice',
      label: 'Position',
      default: 'bottom',
      options: ['top', 'middle', 'bottom'],
    },
  ],
  'chat-box': chatBoxSettings(),
  'chat-box-horizontal': chatBoxSettings(),
  'screen-toys': [
    { key: 'sound', type: 'switch', label: 'Sound effects', default: true },
    { key: 'volume', type: 'number', label: 'Volume (0-100)', default: 60, min: 0, max: 100 },
  ],
  'pixel-canvas': [
    { key: 'open', type: 'switch', label: 'Viewers may paint', default: false },
    {
      key: 'width',
      type: 'number',
      label: 'Width in pixels',
      default: 32,
      min: 8,
      max: 64,
      integer: true,
    },
    {
      key: 'height',
      type: 'number',
      label: 'Height in pixels',
      default: 18,
      min: 8,
      max: 36,
      integer: true,
    },
    { key: 'coordinates', type: 'switch', label: 'Show column and row numbers', default: true },
  ],
};

function chatBoxSettings(): SettingField[] {
  return [
    {
      key: 'theme',
      type: 'choice',
      label: 'Theme',
      default: 'classic',
      options: ['classic', 'neon', 'bubble', 'terminal', 'minimal'],
    },
    {
      key: 'pronouns',
      type: 'switch',
      label: 'Show Twitch pronouns',
      hint: 'Looked up by the server at pr.alejo.io, where viewers set their own.',
      default: false,
    },
    { key: 'badges', type: 'switch', label: 'Show your own badges', default: true },
  ];
}
