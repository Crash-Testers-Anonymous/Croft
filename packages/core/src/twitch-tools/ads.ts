/** Ad breaks (STREAM-23): warn chat before them, track them, say when they are over. */
import { type Database, schema } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { fill, type Say } from './common.js';
import type { AdSettings } from './settings.js';
import type { TwitchTools } from './twitch-api.js';

const log = createLogger('core').child({ module: 'ads' });

export interface AdBreak {
  id: number;
  startedAt: Date;
  endsAt: Date;
  durationSeconds: number;
  automatic: boolean;
  endedAt: Date | null;
}

export interface AdStore {
  latest(): Promise<AdBreak | null>;
  running(): Promise<AdBreak[]>;
  insert(row: Omit<AdBreak, 'id' | 'endedAt'>): Promise<void>;
  /** False when somebody else already ended it. */
  end(id: number, at: Date): Promise<boolean>;
  /** The scheduled ad chat was last warned about, so a restart does not warn twice. */
  warnedFor(): Promise<string | null>;
  setWarnedFor(at: string): Promise<void>;
}

export interface AdDeps {
  store: AdStore;
  settings: () => Promise<AdSettings>;
  twitch: TwitchTools;
  say: Say;
  publish: (event: Omit<StreamEvent, 'id' | 'timestamp'>) => Promise<unknown>;
  /** Live on Twitch with channel:read:ads granted. */
  canWarn: () => Promise<boolean>;
  now?: () => number;
}

/** An end or warning this late is not worth telling chat about. */
const STALE_MS = 2 * 60_000;
/** ad.end itself is told for longer: an action may have to leave the ad scene. */
const END_STALE_MS = 10 * 60_000;
const SCHEDULE_POLL_MS = 30_000;
const SAME_AD_MS = 60_000;
const SCHEDULE_FAST_POLL_MS = 10_000;
const MAX_AD_SECONDS = 600;

const source = { userId: 'system', username: 'system', displayName: 'System' };

export class AdService {
  private readonly now: () => number;
  private nextAdAt: number | null = null;
  private polledAt = Number.NEGATIVE_INFINITY;
  private scheduleError: string | null = null;

  constructor(private readonly deps: AdDeps) {
    this.now = deps.now ?? Date.now;
  }

  async state() {
    const last = await this.deps.store.latest();
    return {
      running: last && !last.endedAt && last.endsAt.getTime() > this.now() ? last : null,
      last,
      nextAdAt: this.nextAdAt ? new Date(this.nextAdAt).toISOString() : null,
      scheduleError: this.scheduleError,
    };
  }

  /** `begin`: from here on this must not run again (docs/redis-streams-migration.md section 4). */
  async onBegin(event: StreamEvent, begin = () => {}): Promise<void> {
    const data = event.data as {
      durationSeconds?: unknown;
      startedAt?: unknown;
      isAutomatic?: unknown;
    };
    const seconds = Math.min(Math.round(Number(data.durationSeconds)), MAX_AD_SECONDS);
    if (!(seconds > 0)) return;
    const given = Date.parse(String(data.startedAt ?? ''));
    const startedAt = new Date(given || Date.parse(event.timestamp) || this.now());
    const last = await this.deps.store.latest();
    // The same break delivered twice
    if (last && Math.abs(last.startedAt.getTime() - startedAt.getTime()) < 5_000) return;
    const endsAt = new Date(startedAt.getTime() + seconds * 1000);
    await this.deps.store.insert({
      startedAt,
      endsAt,
      durationSeconds: seconds,
      automatic: data.isAutomatic === true,
    });
    begin();
    this.nextAdAt = null;
    this.polledAt = Number.NEGATIVE_INFINITY;
    const settings = await this.deps.settings();
    const isNews = this.now() - startedAt.getTime() < STALE_MS && endsAt.getTime() > this.now();
    if (settings.enabled && settings.startMessage && isNews) {
      await this.deps.say(fill(settings.startMessage, { duration: seconds }), ['twitch']);
    }
  }

  async tick(): Promise<void> {
    await this.endFinished();
    await this.warn();
  }

  private async endFinished(): Promise<void> {
    for (const ad of await this.deps.store.running()) {
      if (ad.endsAt.getTime() > this.now()) continue;
      if (!(await this.deps.store.end(ad.id, new Date(this.now())))) continue;
      const endedFor = this.now() - ad.endsAt.getTime();
      if (endedFor > END_STALE_MS) continue;
      await this.deps.publish({
        platform: 'twitch',
        type: 'ad.end',
        source,
        data: { durationSeconds: ad.durationSeconds },
      });
      const settings = await this.deps.settings();
      if (settings.enabled && settings.endMessage && endedFor <= STALE_MS) {
        await this.deps.say(fill(settings.endMessage, { duration: ad.durationSeconds }), [
          'twitch',
        ]);
      }
    }
  }

  private async warn(): Promise<void> {
    const settings = await this.deps.settings();
    // The event is always published for actions; only the chat line depends on the switch.
    if (settings.warnSeconds === 0 || !(await this.deps.canWarn())) {
      this.nextAdAt = null;
      return;
    }
    const lead = settings.warnSeconds * 1000;
    const sinceAsked = this.now() - this.polledAt;
    const close = this.nextAdAt !== null && this.nextAdAt - this.now() < lead + 40_000;
    // Asked again when close, so a snooze is noticed before chat is warned.
    if (sinceAsked >= (close ? SCHEDULE_FAST_POLL_MS : SCHEDULE_POLL_MS)) {
      this.polledAt = this.now();
      try {
        const schedule = await this.deps.twitch.adSchedule();
        this.nextAdAt = schedule.nextAdAt ? Date.parse(schedule.nextAdAt) : null;
        this.scheduleError = null;
      } catch (err) {
        this.scheduleError = err instanceof Error ? err.message : 'Twitch request failed';
        log.warn('could not read the ad schedule', { error: err });
        return;
      }
    }
    if (this.nextAdAt === null) return;
    const left = this.nextAdAt - this.now();
    if (left <= 0 || left > lead) return;
    const key = new Date(this.nextAdAt).toISOString();
    // Twitch moves the time by a few seconds between answers; that is the same ad.
    const warned = Date.parse((await this.deps.store.warnedFor()) ?? '');
    if (Math.abs(this.nextAdAt - warned) < SAME_AD_MS) return;
    await this.deps.store.setWarnedFor(key);
    const seconds = Math.round(left / 1000);
    await this.deps.publish({ platform: 'twitch', type: 'ad.warning', source, data: { seconds } });
    if (settings.enabled && settings.warnMessage) {
      await this.deps.say(fill(settings.warnMessage, { seconds }), ['twitch']);
    }
  }
}

export function pgAdStore(
  db: Database,
  blob: {
    read: () => Promise<Record<string, unknown>>;
    write: (v: Record<string, unknown>) => Promise<void>;
  },
): AdStore {
  const { adBreaks } = schema;
  return {
    async latest() {
      const [row] = await db.select().from(adBreaks).orderBy(desc(adBreaks.startedAt)).limit(1);
      return row ?? null;
    },
    running: () => db.select().from(adBreaks).where(isNull(adBreaks.endedAt)),
    async insert(row) {
      await db.insert(adBreaks).values(row);
    },
    async end(id, at) {
      const rows = await db
        .update(adBreaks)
        .set({ endedAt: at })
        .where(and(eq(adBreaks.id, id), isNull(adBreaks.endedAt)))
        .returning({ id: adBreaks.id });
      return rows.length > 0;
    },
    async warnedFor() {
      const value = (await blob.read()).warnedFor;
      return typeof value === 'string' ? value : null;
    },
    setWarnedFor: (at) => blob.write({ warnedFor: at }),
  };
}
