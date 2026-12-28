/**
 * Lane B Twitch features: raid out (STREAM-24), ad breaks (STREAM-23), the panic
 * button (STREAM-26) and temporary VIP (STREAM-33). Wires the services to Postgres, Redis and the
 * twitch service, and runs their one shared timer.
 */
import { type Database, hasTwitchScope } from '@streamtool/db';
import {
  createLogger,
  directParts,
  type EventParts,
  type OutboundCommand,
  type StreamEvent,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand, publishEvent } from '../redis.js';
import { adjustLoyaltyBalance } from '../repo/loyalty.js';
import { getVariable, setVariable } from '../repo/variables.js';
import { isLive } from '../stream-session.js';
import { AdService, pgAdStore } from './ads.js';
import { CHAT_MAX_LENGTH, CHAT_PLATFORMS, type Say } from './common.js';
import { PanicService, pgKnownStore, pgPanicStore, redisWindowStore } from './panic.js';
import { pgRaidStore, RaidService } from './raid-out.js';
import { getSettings, type PanicSettings, readBlob, writeBlob } from './settings.js';
import { httpTwitchTools, type TwitchTools } from './twitch-api.js';
import { pgVipStore, VipService } from './vip.js';

const log = createLogger('core').child({ module: 'twitch-tools' });
const TICK_MS = 2_000;
/** The panic triggers are checked on every chat message, so their settings are cached briefly. */
const SETTINGS_CACHE_MS = 5_000;

export interface TwitchToolsDeps {
  db: Database;
  publisher: Redis;
  twitch?: TwitchTools;
}

export interface TwitchToolsService {
  db: Database;
  say: Say;
  hasScope: (scope: string) => Promise<boolean>;
  twitch: TwitchTools;
  raid: RaidService;
  ads: AdService;
  panic: PanicService;
  vip: VipService;
  /** Call after saving panic settings. */
  forgetSettings(): void;
  onEvent(event: StreamEvent, parts?: EventParts, outdated?: string | null): Promise<void>;
  start(): Promise<void>;
  stop(): void;
}

export function createTwitchTools(deps: TwitchToolsDeps): TwitchToolsService {
  const { db, publisher } = deps;
  const twitch = deps.twitch ?? httpTwitchTools();
  const command = (c: OutboundCommand) => publishCommand(publisher, c);
  const say: Say = async (message, platforms = CHAT_PLATFORMS) => {
    const text = message.slice(0, CHAT_MAX_LENGTH);
    for (const target of platforms) {
      await command({ target, type: 'chat.send', payload: { message: text } });
    }
  };
  const hasScope = (scope: string) => hasTwitchScope(db, scope);

  const raid = new RaidService({
    store: pgRaidStore(db),
    settings: () => getSettings(db, 'raid'),
    twitch,
    say,
  });

  const ads = new AdService({
    store: pgAdStore(db, {
      read: () => readBlob(db, 'ads-state'),
      write: (value) => writeBlob(db, 'ads-state', value),
    }),
    settings: () => getSettings(db, 'ads'),
    twitch,
    say,
    publish: (event) => publishEvent(publisher, event),
    canWarn: async () => (await isLive(db, 'twitch')) && (await hasScope('channel:read:ads')),
  });

  let cached: { value: Promise<PanicSettings>; at: number } | undefined;
  const panic = new PanicService({
    store: pgPanicStore(db),
    window: redisWindowStore(publisher),
    known: pgKnownStore(db),
    settings() {
      if (!cached || Date.now() - cached.at > SETTINGS_CACHE_MS) {
        // The promise is kept, so the lines that come in meanwhile do not all ask as well.
        const read = { value: getSettings(db, 'panic'), at: Date.now() };
        cached = read;
        read.value.catch(() => {
          if (cached === read) cached = undefined;
        });
      }
      return cached.value;
    },
    twitch,
    say,
    command,
    getVariable: (key) => getVariable(db, 'global', key),
    setVariable: (key, value) => setVariable(db, 'global', key, value),
    hasScope,
  });

  const vip = new VipService({
    store: pgVipStore(db),
    settings: () => getSettings(db, 'vip'),
    twitch,
    say,
    hasScope,
    refundPoints: (r) =>
      adjustLoyaltyBalance(db, r.platform, r.userId, r.username, r.cost, 'refund:temp-vip'),
  });

  /** The streamer's channel point reward, matched by its title. */
  async function onRedeem(event: StreamEvent, begin: () => void): Promise<void> {
    const data = event.data as {
      rewardTitle?: unknown;
      rewardId?: unknown;
      redemptionId?: unknown;
    };
    const { enabled, rewardTitle } = await getSettings(db, 'vip');
    const title = String(data.rewardTitle ?? '')
      .trim()
      .toLowerCase();
    if (!enabled || !rewardTitle || title !== rewardTitle.trim().toLowerCase()) return;
    await vip.grant(
      { platform: event.platform, userId: event.source.userId, username: event.source.username },
      {
        refund: {
          kind: 'twitch',
          rewardId: String(data.rewardId),
          redemptionId: String(data.redemptionId),
        },
        begin,
      },
    );
  }

  let timer: NodeJS.Timeout | undefined;
  let ticking = false;

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      await raid.tick().catch((err) => log.error('raid tick failed', { error: err }));
      await ads.tick().catch((err) => log.error('ad tick failed', { error: err }));
      await vip.tick().catch((err) => log.error('temporary VIP tick failed', { error: err }));
    } finally {
      ticking = false;
    }
  }

  return {
    db,
    say,
    hasScope,
    twitch,
    raid,
    ads,
    panic,
    vip,
    forgetSettings() {
      cached = undefined;
    },
    async onEvent(
      event: StreamEvent,
      parts = directParts(),
      outdated: string | null = null,
    ): Promise<void> {
      if (event.type === 'stream.offline' && event.platform === 'twitch') {
        await parts.safe('raid-offline', () => raid.onOffline(), { outdated });
      }
      if (event.type === 'ad.begin') {
        // Also when it is over by now: its end must still be told, for whoever waits for that.
        await parts.once('ad-break', (begin) => ads.onBegin(event, begin));
      }
      if (event.type === 'vip.remove') {
        await parts.safe('vip-removed', () => vip.onRemoved(event.source.userId));
      }
      if (event.type === 'redeem') {
        await parts.once('vip-redeem', (begin) => onRedeem(event, begin));
      }
      await parts.once('panic', (begin) => panic.observe(event, begin));
    },
    /** Picks up whatever a restart interrupted, then keeps time. */
    async start(): Promise<void> {
      await raid.recover().catch((err) => log.error('recovery failed', { error: err }));
      await panic.resume().catch((err) => log.error('removals not resumed', { error: err }));
      void tick();
      timer = setInterval(() => void tick(), TICK_MS);
    },
    stop(): void {
      clearInterval(timer);
    },
  };
}
