import { THEME_SETTINGS } from '@streamtool/db';
import type { EventType } from '@streamtool/shared';
import { DEFAULT_THEME } from '@streamtool/shared/theme';
import type { SettingField } from './settings-schema.js';
import {
  STREAM_INFO_EVENT_TYPES,
  STREAM_INFO_SETTINGS,
  STREAM_INFO_TEST_EVENTS,
} from './stream-info-registry.js';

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
  pokeball: [], // the party of six, set from the dashboard (pokeball.ts)
  airport: [], // the departures board, driven by the departure.show step
  'media-request': [], // driven entirely by overlay.trigger commands, not StreamEvents
  counter: [], // same — driven by counter.increment/decrement/reset action steps' overlay.trigger
  bingo: [], // same — driven entirely by game.bingo_mark/game.bingo_new's overlay.trigger pushes
  raffle: [], // driven by raffle.create/enter/close/cancel action steps' overlay.trigger pushes
  poll: [], // driven by poll.create/vote/close/cancel action steps' overlay.trigger pushes
  queue: [], // driven entirely by queue.join/manage action steps' overlay.trigger pushes (D4)
  clips: [], // BRB filler (D5) — fetches its own pool via /overlays/clips/pool, advances client-side
  credits: [], // end-credits roll (D6) — fetches its own snapshot via /overlays/credits/snapshot
  // Points games: core pushes game.state / game.play, see games.ts.
  wheel: [],
  boss: [],
  heist: [],
  slots: [],
  fishing: [],
  'word-game': [],
  trivia: [],
  'guess-emote': [],
  'whos-that-pokemon': [],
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
  'game-effects': [], // driven by core's game effects engine (docs/features/game-effects.md)
  // Kappagen, emote combos and confetti/fireworks/hearts (fx.start pushes from action steps).
  'emote-fx': ['chat.message', 'chat.command'],
  shoutout: [], // one card at a time, pushed by shoutout.ts
  ...STREAM_INFO_EVENT_TYPES,
  custom: '*',
  catch: [], // catching game, pushed by core via overlay.trigger (screen-games.ts)
  drop: [], // parachute and plinko drops, same
  avatars: [], // chatters' characters, same
  // --- Twitch tools ---
  'ad-break': ['ad.warning', 'ad.begin', 'ad.end'],
  // Viewer features — all driven by core's overlay.trigger pushes.
  'stamp-card': [],
  lurkers: [],
  'viewer-podium': [],
  'walk-on': [],
  // Chat features (STREAM-48/53). The highlight also hears moderation, to take a message down.
  highlight: ['message.delete', 'ban', 'timeout', 'chat.clear'],
  'screen-toys': [], // driven by the toy.play step and the OBS integration's overlay.trigger pushes
  'pixel-canvas': [], // driven by the pixel.paint step's overlay.trigger pushes
  // Captions arrive as overlay.trigger pushes; these remove a moderated viewer's translation.
  captions: ['ban', 'timeout', 'message.delete', 'chat.clear'],
  'now-playing': [], // pushed by now-playing.ts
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
 * same render path a real event would. Overlays not listed here (clips and credits, which
 * play by themselves; custom/user overlays, whose script is unknown) keep falling back to the generic test.event in http.ts.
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
    pokeball: {
      type: 'pokeball.party',
      data: {
        party: [
          { ball: 'poke-ball', pokemon: { id: 25, name: 'Pikachu' } },
          { ball: 'great-ball', pokemon: { id: 1, name: 'Bulbasaur' } },
          { ball: 'ultra-ball', pokemon: { id: 4, name: 'Charmander' } },
          { ball: 'master-ball', pokemon: { id: 7, name: 'Squirtle' } },
          { ball: 'poke-ball', pokemon: { id: 133, name: 'Eevee' } },
          { ball: 'master-ball', pokemon: null },
        ],
      },
    },
    airport: { type: 'departure.show', data: { name: 'TestUser' } },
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
    wheel: {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        wheel: 'Test wheel',
        spinSeconds: 1,
        winner: 1,
        prize: 'Hydrate',
        slices: [
          { label: 'Nothing', weight: 2, color: DEFAULT_THEME.primary },
          { label: 'Hydrate', weight: 1, color: DEFAULT_THEME.accent },
          { label: 'Stretch', weight: 1, color: DEFAULT_THEME.secondary },
        ],
      },
    },
    boss: {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'fighting',
        name: 'Test Dragon',
        hp: 640,
        maxHp: 1000,
        top: [{ name: 'TestUser', damage: 360 }],
      },
    },
    heist: {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'joining',
        pot: 150,
        crew: [
          { name: 'TestUser', stake: 100 },
          { name: 'OtherUser', stake: 50 },
        ],
      },
    },
    slots: {
      type: 'game.play',
      data: { name: 'TestUser', bet: 50, reels: ['seven', 'seven', 'seven'], win: 10000 },
    },
    fishing: {
      type: 'game.play',
      data: {
        name: 'TestUser',
        fish: 'salmon',
        label: 'a salmon',
        grams: 4200,
        points: 25,
        cost: 10,
      },
    },
    'word-game': {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'playing',
        maxRows: 6,
        rows: [{ name: 'TestUser', word: 'crane', marks: ['hit', 'near', 'miss', 'miss', 'hit'] }],
      },
    },
    trivia: {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'playing',
        category: 'Test',
        question: 'Which animal is the fastest on land?',
        options: ['Cheetah', 'Horse', 'Hare', 'Lion'],
        answered: 0,
      },
    },
    'guess-emote': {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'playing',
        image: '/overlays/pokeball/sprite/25', // a test has no round to draw from
      },
    },
    'whos-that-pokemon': {
      type: 'game.state',
      data: {
        roundId: 0,
        status: 'open',
        endsAt: null,
        phase: 'playing',
        image: '/overlays/pokeball/sprite/25', // a test has no round to draw from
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
    'game-effects': {
      type: 'game-effects.update',
      data: {
        test: true,
        enabled: true,
        paused: false,
        running: [
          { id: -1, name: 'Midnight', kind: 'bad', by: 'TestUser', chat: null, seconds: 20 },
          { id: -2, name: 'Speed', kind: 'good', by: 'AnotherViewer', chat: 'Guest', seconds: 12 },
        ],
        next: [{ id: -3, name: 'Spawn mob', kind: 'bad', by: 'ThirdViewer', chat: null }],
        waiting: 1,
        recent: [{ id: -4, name: 'Animal friend', kind: 'good', by: 'FourthViewer', chat: null }],
        totals: [],
      },
    },
    // clips/credits have no meaningful WS test event — both overlays fetch their own state via
    // REST on load (see clips/script.js and credits/script.js), not via a pushed StreamEvent, so
    // test-fire just falls through to the generic test.event fallback for these two.
    // Shows off the example overlay's alert-banner handling out of the box, rather than the
    // generic test.event fallback (which that overlay's BIG_EVENT_MESSAGES map doesn't react to).
    custom: { type: 'follow', data: {} },
    catch: {
      type: 'catch.spawn',
      data: { spawnId: 0, pokemon: { id: 25, name: 'Pikachu' }, seconds: 20 },
    },
    drop: {
      type: 'drop.start',
      data: {
        kind: 'parachute',
        user: 'TestUser',
        picture: {},
        seed: 1,
        start: 0.2,
        landing: 0.55,
        target: 0.5,
        score: 88,
        best: true,
      },
    },
    avatars: { type: 'avatar.seen', data: { id: 'test:1', name: 'TestUser', outfit: 'crown' } },
    // --- Twitch tools ---
    'ad-break': { type: 'ad.begin', data: { durationSeconds: 30 } },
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
    'stamp-card': {
      type: 'checkin.stamp',
      data: { name: 'TestUser', streak: 5, total: 12, bonus: 100, label: 'points' },
    },
    lurkers: {
      type: 'lurkers.update',
      data: {
        entries: [{ name: 'TestUser' }, { name: 'QuietViewer' }],
        welcome: { name: 'BackAgain', away: '12m' },
      },
    },
    'viewer-podium': {
      type: 'podium.update',
      data: {
        entries: [
          { username: 'TopViewer', value: 4200 },
          { username: 'SecondPlace', value: 3100 },
          { username: 'ThirdPlace', value: 1800 },
        ],
      },
    },
    'walk-on': {
      type: 'walkon.show',
      data: { name: 'TestUser', greeting: 'Welcome back!', soundUrl: '', imageUrl: '' },
    },
    ...STREAM_INFO_TEST_EVENTS,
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
    'pixel-canvas': { type: 'pixel.set', data: { x: 3, y: 2, colour: DEFAULT_THEME.primary } },
    captions: {
      type: 'captions.line',
      data: { text: 'This is a test caption.', translation: 'Esto es un subtítulo de prueba.' },
    },
    'media-request': {
      type: 'media.play',
      // the first video on YouTube, 19 seconds
      data: { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', title: 'Test video' },
    },
    'tts-player': { type: 'tts.test', data: { text: 'This is a test of the voice.' } },
    'now-playing': {
      type: 'now-playing.update',
      data: { track: { title: 'Test Song', artist: 'Test Artist', album: '', coverUrl: '' } },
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

/** What every points game overlay lets a streamer change. */
function gameOverlaySettings(showSeconds: number): SettingField[] {
  return [
    { key: 'sound', type: 'switch', label: 'Sounds', default: true },
    { key: 'volume', type: 'number', label: 'Volume (0-100)', default: 50, min: 0, max: 100 },
    {
      key: 'showSeconds',
      type: 'number',
      label: 'Keep the result on screen (seconds)',
      default: showSeconds,
      min: 1,
      max: 120,
    },
  ];
}

/**
 * Settings per overlay: declare them here and the dashboard's Overlays page draws the form. See
 * docs/develop/overlay-settings.md.
 */
export const OVERLAY_SETTINGS: Record<string, SettingField[]> = {
  // Not an overlay: the dashboard's "Your look" page. See theme.ts and docs/features/theme.md.
  [THEME_SETTINGS]: [
    { key: 'primary', type: 'colour', label: 'Main colour', default: DEFAULT_THEME.primary },
    { key: 'secondary', type: 'colour', label: 'Second colour', default: DEFAULT_THEME.secondary },
    {
      key: 'accent',
      type: 'colour',
      label: 'Colour that jumps out: numbers, winners, progress',
      default: DEFAULT_THEME.accent,
    },
    { key: 'dark', type: 'colour', label: 'Behind text', default: DEFAULT_THEME.dark },
    {
      key: 'logo',
      type: 'file',
      accept: 'image',
      label: 'Logo on the starting soon, BRB and ending screens',
      default: '',
    },
    {
      key: 'backgroundImage',
      type: 'file',
      accept: 'image',
      label: 'Background of those screens: a picture',
      default: '',
      hint: 'With none of the three you get a plain moving background in your colours.',
    },
    {
      key: 'backgroundVideo',
      type: 'file',
      accept: 'video',
      label: 'Or a video, played without sound in a loop',
      default: '',
    },
    {
      key: 'backgroundOverlay',
      type: 'text',
      label: 'Or a web page: the name of a custom overlay',
      default: '',
      maxLength: 64,
      hint: 'For animated backgrounds. Add it on the Overlays page first, or put its folder on the overlay volume.',
    },
  ],
  // Points games.
  wheel: gameOverlaySettings(8),
  boss: gameOverlaySettings(8),
  heist: gameOverlaySettings(10),
  slots: gameOverlaySettings(5),
  fishing: gameOverlaySettings(5),
  'word-game': gameOverlaySettings(10),
  trivia: gameOverlaySettings(10),
  'guess-emote': gameOverlaySettings(8),
  'whos-that-pokemon': gameOverlaySettings(8),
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
  ...STREAM_INFO_SETTINGS,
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
  'game-effects': [
    { key: 'side', type: 'choice', label: 'Side', default: 'left', options: ['left', 'right'] },
    { key: 'scale', type: 'number', label: 'Size', default: 1, min: 0.5, max: 3 },
    { key: 'queue', type: 'switch', label: 'Show what is next', default: true },
    { key: 'totals', type: 'switch', label: 'Show totals per chat', default: false },
    { key: 'sound', type: 'switch', label: 'Play a short sound', default: false },
  ],
  // Screen games (STREAM-42/43/44). Game rules are on each game's own page; these are looks only.
  catch: [
    { key: 'x', type: 'number', label: 'Position from the left (%)', default: 75, min: 5, max: 95 },
    { key: 'scale', type: 'number', label: 'Size', default: 1, min: 0.5, max: 2 },
    { key: 'sound', type: 'switch', label: 'Sounds', default: true },
  ],
  drop: [
    { key: 'scale', type: 'number', label: 'Plinko board size', default: 1, min: 0.5, max: 1.5 },
    { key: 'best', type: 'switch', label: "Show today's best", default: true },
    { key: 'sound', type: 'switch', label: 'Sounds', default: true },
  ],
  avatars: [
    { key: 'scale', type: 'number', label: 'Size', default: 1, min: 0.5, max: 2 },
    { key: 'names', type: 'switch', label: 'Show names', default: true },
  ],
  // --- Twitch tools ---
  'ad-break': [
    { key: 'title', type: 'text', label: 'Countdown title', default: 'Ad break', maxLength: 60 },
    {
      key: 'subtitle',
      type: 'text',
      label: 'Line under the title',
      default: 'Back in a moment',
      maxLength: 100,
    },
    {
      key: 'showWarning',
      type: 'switch',
      label: 'Also show the warning on screen',
      default: false,
    },
    { key: 'chime', type: 'switch', label: 'Chime when the ads are over', default: false },
  ],
  'stamp-card': [
    { key: 'cardSize', type: 'number', label: 'Stamps per card', default: 10, min: 3, max: 20 },
    { key: 'seconds', type: 'number', label: 'Seconds on screen', default: 6, min: 2, max: 30 },
    {
      key: 'position',
      type: 'choice',
      label: 'Position',
      default: 'bottom-right',
      options: ['bottom-right', 'bottom-left', 'top-right', 'top-left'],
    },
    { key: 'sound', type: 'switch', label: 'Stamp sound', default: true },
  ],
  airport: [
    {
      key: 'title',
      type: 'text',
      label: 'Headline',
      default: 'This is not an airport',
      maxLength: 60,
    },
    {
      key: 'subtitle',
      type: 'text',
      label: 'Line below it',
      default: 'No need to announce your departure',
      maxLength: 100,
    },
    {
      key: 'destinations',
      type: 'list',
      label: 'Destinations',
      hint: 'One is picked at random. Up to 16 letters each.',
      default: ['ANYWHERE ELSE', 'NOBODY ASKED', 'TOUCHING GRASS', 'THE VOID', 'BACK BY TUESDAY'],
      maxItems: 30,
    },
    { key: 'seconds', type: 'number', label: 'Seconds on screen', default: 12, min: 5, max: 60 },
  ],
  lurkers: [
    { key: 'title', type: 'text', label: 'List title', default: 'Lurking', maxLength: 40 },
    { key: 'max', type: 'number', label: 'Names shown', default: 8, min: 1, max: 20 },
    {
      key: 'position',
      type: 'choice',
      label: 'Position',
      default: 'top-left',
      options: ['bottom-right', 'bottom-left', 'top-right', 'top-left'],
    },
  ],
  'viewer-podium': [
    {
      key: 'title',
      type: 'text',
      label: 'Title',
      default: 'Viewers of the month',
      maxLength: 60,
    },
    {
      key: 'month',
      type: 'choice',
      label: 'Month',
      default: 'current',
      options: ['current', 'previous'],
    },
    {
      key: 'basis',
      type: 'choice',
      label: 'Ranked by',
      default: 'points',
      options: ['points', 'hours'],
    },
  ],
  'walk-on': [
    { key: 'seconds', type: 'number', label: 'Seconds on screen', default: 6, min: 2, max: 20 },
    { key: 'volume', type: 'number', label: 'Volume (%)', default: 80, min: 0, max: 100 },
    { key: 'jingle', type: 'switch', label: 'Play a jingle when there is no sound', default: true },
  ],
  // Chat features (STREAM-48/53/54). Everything that changes an existing overlay starts off.
  highlight: [
    {
      key: 'questionsOpen',
      type: 'switch',
      label: 'Q&A open (!ask collects questions)',
      default: false,
    },
    { key: 'colour', type: 'colour', label: 'Accent colour', default: 'theme:primary' },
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
  'tts-player': [
    { key: 'showText', type: 'switch', label: 'Show what is being said', default: true },
    {
      key: 'position',
      type: 'choice',
      label: 'Position of the text',
      default: 'bottom',
      options: ['bottom', 'top'],
    },
  ],
  pokeball: [
    {
      key: 'rows',
      type: 'choice',
      label: 'Lines',
      default: 'auto',
      options: ['auto', '1', '2'],
      hint: 'auto: as big as fits. Each scene can have its own: add ?rows=1 or ?rows=2 to the URL.',
    },
    {
      key: 'direction',
      type: 'choice',
      label: 'Direction of the lines',
      default: 'horizontal',
      options: ['horizontal', 'vertical'],
      hint: 'Or in the URL, for example ?rows=2&direction=vertical.',
    },
  ],
  captions: [
    { key: 'fontSize', type: 'number', label: 'Text size (px)', default: 40, min: 16, max: 96 },
    { key: 'colour', type: 'colour', label: 'Caption colour', default: '#ffffff' },
    {
      key: 'translationColour',
      type: 'colour',
      label: 'Translation colour',
      default: 'theme:accent',
    },
    {
      key: 'position',
      type: 'choice',
      label: 'Position',
      default: 'bottom',
      options: ['bottom', 'top'],
    },
    { key: 'seconds', type: 'number', label: 'Seconds on screen', default: 8, min: 2, max: 60 },
    { key: 'lines', type: 'number', label: 'Lines kept', default: 2, min: 1, max: 6 },
    { key: 'background', type: 'switch', label: 'Dark box behind text', default: true },
    { key: 'showOriginal', type: 'switch', label: 'Show the spoken language', default: true },
    { key: 'showChat', type: 'switch', label: 'Show chat translations', default: true },
  ],
  'now-playing': [
    { key: 'accent', type: 'colour', label: 'Accent colour', default: 'theme:primary' },
    {
      key: 'position',
      type: 'choice',
      label: 'Position',
      default: 'bottom-left',
      options: ['bottom-left', 'bottom-right', 'top-left', 'top-right'],
    },
    { key: 'showCover', type: 'switch', label: 'Show the cover', default: true },
    { key: 'showAlbum', type: 'switch', label: 'Show the album', default: false },
    {
      key: 'tunaUrl',
      type: 'text',
      label: 'Tuna address (OBS on this PC)',
      hint: 'Usually http://localhost:1608/ — leave empty if you do not use Tuna',
      default: '',
      maxLength: 200,
    },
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
