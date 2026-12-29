/**
 * The game effects engine: takes requests, runs them one operation at a time, undoes timed effects
 * and gives back what did not work. docs/features/game-effects.md explains the rules.
 *
 * All state is in Postgres (game_effect_requests); this class only holds timers. tick() looks at the
 * open rows and moves each one a step, so a restart just continues with the next tick.
 */
import { randomUUID } from 'node:crypto';
import type { Database } from '@streamtool/db';
import {
  claimGameOp,
  createLogger,
  type EffectDefinition,
  type EffectParam,
  type EffectValues,
  findGamePack,
  findTrippedRule,
  GAME_OP_COMMAND,
  type GameConnector,
  type GameOp,
  type GameOpPhase,
  type GameOpResult,
  matchEffect,
  normalizeEffectText,
  type Platform,
  pickValues,
  REDEMPTION_OP_COMMAND,
  readGameOpResult,
  resolveValues,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { USER_LEVEL_RANK } from '../conditions.js';
import { sendChatMessage } from '../plugins/builtin/shared.js';
import { publishCommand } from '../redis.js';
import { getEnabledAutomodRules } from '../repo/automod.js';
import { findLoyaltyAccountByUsername } from '../repo/loyalty.js';
import { getCurrencyLabel } from '../repo/settings.js';
import * as guests from './guests.js';
import { type BuildInput, buildOperations, captureCommands } from './operations.js';
import {
  cleanName,
  type Effect,
  effectForPayment,
  eventRef,
  isOld,
  type PayMethod,
  type Payment,
  paymentOf,
  pointsInstead,
  priceProblem,
  type Settings,
} from './rules.js';
import type { EffectRequest, Game, Guest } from './store.js';
import * as store from './store.js';

const log = createLogger('core').child({ module: 'game-effects' });

const OVERLAY = 'game-effects';
export const SNAPSHOT_KEY = 'streamtool:game-effects:snapshot';
const LEVEL_KEY = 'streamtool:game-effects:level:';
const LEVEL_TTL_SECONDS = 12 * 60 * 60;
/** Chat platforms, where a loyalty account belongs to a viewer who can use it. */
const CHAT_PLATFORMS = ['twitch', 'youtube', 'tiktok', 'kick'];
const RECENT_MS = 15_000;
/** Events that failed on the database, to try again with the next ticks: sooner and for longer than the
 * stream reader would. Only when this list cannot be written either, the reader delivers it again. */
export const RETRY_KEY = 'streamtool:game-effects:retry';
const MAX_RETRIES = 1000;
// Answers in a guest's chat. The bot is a visitor there.
const GUEST_VIEWER_PAUSE_MS = 15_000;
const GUEST_CHAT_WINDOW_SECONDS = 30;
const GUEST_CHAT_MAX = 6;
const ANSWERED_KEEP_SECONDS = 24 * 60 * 60;

export interface EngineTimings {
  tickMs: number;
  /** A connector that has not picked an operation up by then is not there. */
  pickUpMs: number;
  /** An operation that was picked up but never reported is lost. */
  reportMs: number;
  undoRetryMs: number;
  refundRetryMs: number;
  /** The Twitch service needs a moment to stop reading a guest who left. */
  guestLeaveMs: number;
}

const DEFAULT_TIMINGS: EngineTimings = {
  tickMs: 1000,
  pickUpMs: 8000,
  reportMs: 30_000,
  undoRetryMs: 5000,
  refundRetryMs: 60_000,
  guestLeaveMs: 12_000,
};

export interface Asker {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
  level: UserLevel;
  replyTo?: Record<string, unknown>;
  guest?: Guest | null;
}

export interface Answer {
  ok: boolean;
  message: string;
  requestId?: number;
  /** The same message came in again; it was answered the first time. */
  repeated?: boolean;
}

export class GameEffects {
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private again = false;
  private lastSnapshot = '';
  private enabled = false;
  private idleTicks = 0;
  private readonly t: EngineTimings;

  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    timings: Partial<EngineTimings> = {},
  ) {
    this.t = { ...DEFAULT_TIMINGS, ...timings };
  }

  start(): void {
    this.timer = setInterval(() => void this.kick(), this.t.tickMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.ticking;
  }

  /** Runs a tick now, or right after the one that is running. */
  async kick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.again = false;
        try {
          await this.tick();
        } catch (err) {
          log.error('tick failed, trying again with the next one', { error: err });
        }
      } while (this.again);
    })();
    await this.ticking;
    this.ticking = null;
  }

  // --- Asking for an effect ---

  /** The game that is played now, with its effects. */
  async activeGame(settings: Settings): Promise<{ game: Game; effects: Effect[] } | null> {
    if (settings.activeGameId === null) return null;
    const game = await store.getGame(this.db, settings.activeGameId);
    return game ? { game, effects: await store.listEffects(this.db, game.id) } : null;
  }

  /** `!effect <name> [values]` in chat, or the same from the viewer menu. Paid with points. */
  async ask(asker: Asker, words: string[], ref: string): Promise<Answer> {
    const settings = await store.getSettings(this.db);
    if (!settings.enabled) return { ok: false, message: 'Game effects are off right now.' };
    const active = await this.activeGame(settings);
    if (!active) return { ok: false, message: 'No game is set up for effects right now.' };
    const open = active.effects.filter((e) => e.enabled && (!asker.guest || e.guestAllowed));
    if (words.length === 0) return { ok: true, message: await this.menuLine(settings, open) };
    const match = matchEffect(words, open);
    if (!match) {
      return { ok: false, message: 'There is no effect with that name.' };
    }
    const { effect } = match;
    if (effect.pricePoints === null) {
      return { ok: false, message: `${effect.name} cannot be paid with points.` };
    }
    let params: EffectValues;
    try {
      params = this.values(effect, active.game, match.rest);
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
    const label = await getCurrencyLabel(this.db);
    const result = await store.addRequest(
      this.db,
      {
        ...(await this.identity(asker)),
        effect,
        method: effect.pricePoints === 0 ? 'free' : 'points',
        paymentRef: ref,
        paidAmount: effect.pricePoints,
        params,
        groupKey: this.groupOf(effect, active.game),
      },
      label,
    );
    if (result.kind === 'refused') return { ok: false, message: `Sorry, ${result.reason}.` };
    if (result.kind !== 'queued') {
      return { ok: false, message: 'That was already asked for.', repeated: true };
    }
    void this.kick();
    const paid = effect.pricePoints > 0 ? ` (${effect.pricePoints} ${label})` : '';
    return {
      ok: true,
      message: `${effect.name} is on its way${paid}.`,
      requestId: result.request.id,
    };
  }

  /** The try-out button in the dashboard: free, also offline. */
  async test(effectId: number): Promise<Answer> {
    const effect = await store.getEffect(this.db, effectId);
    const game = effect && (await store.getGame(this.db, effect.gameId));
    if (!effect || !game) return { ok: false, message: 'That effect does not exist.' };
    const result = await store.addRequest(
      this.db,
      {
        effect,
        method: 'test',
        paymentRef: `test:${randomUUID()}`,
        paidAmount: 0,
        platform: 'internal',
        userId: 'dashboard',
        username: 'dashboard',
        shownName: 'Test',
        level: 'broadcaster',
        params: this.values(effect, game, []),
        groupKey: this.groupOf(effect, game),
      },
      '',
    );
    if (result.kind === 'refused') return { ok: false, message: `Not started: ${result.reason}.` };
    void this.kick();
    return {
      ok: true,
      message: `${effect.name} is in the queue.`,
      requestId: result.kind === 'queued' ? result.request.id : undefined,
    };
  }

  private values(effect: Effect, game: Game, words: string[]): EffectValues {
    const params: EffectParam[] = store.definitionOf(effect, game)?.params ?? [];
    const pattern = playerPattern(game);
    return resolveValues(params, pickValues(params, words, pattern), effect.values, pattern);
  }

  private groupOf(effect: Effect, game: Game): string {
    return store.definitionOf(effect, game)?.group ?? effect.key;
  }

  private async identity(asker: Asker) {
    return {
      platform: asker.platform,
      userId: asker.userId,
      username: asker.username,
      shownName: await this.shownName(asker.displayName || asker.username),
      level: asker.level,
      replyTo: asker.replyTo,
      guestId: asker.guest?.id ?? null,
    };
  }

  /** The Auto-Moderation word rules also count for names on screen and in the bot's messages. */
  async shownName(name: string): Promise<string> {
    const clean = cleanName(name);
    const rules = (await getEnabledAutomodRules(this.db)).filter((r) => r.ruleType === 'word');
    const squeezed = normalizeEffectText(clean);
    const bad =
      findTrippedRule(clean, rules, 'everyone') ||
      rules.some((r) => {
        const word = normalizeEffectText(r.pattern ?? '');
        return word.length > 2 && squeezed.includes(word);
      });
    return bad ? 'A viewer' : clean;
  }

  private async menuLine(settings: Settings, effects: Effect[]): Promise<string> {
    if (settings.paused) return 'Game effects are paused.';
    const label = await getCurrencyLabel(this.db);
    const link = settings.publicUrl ? ` Everything: ${settings.publicUrl}/effects/menu` : '';
    let line = `Type !effect and a name (prices in ${label}):`;
    for (const e of effects.filter((x) => x.pricePoints !== null)) {
      const next = ` ${e.name} ${e.pricePoints},`;
      if (line.length + next.length + link.length > 400) {
        line += ' ...';
        break;
      }
      line += next;
    }
    return line.replace(/,$/, '.') + link;
  }

  // --- Events ---

  /** onEvent for the stream readers: when the database fails, the event is kept and tried again with
   * the next ticks. Every payment has a unique reference, so trying twice cannot pay twice. */
  async receive(event: StreamEvent): Promise<void> {
    try {
      await this.onEvent(event);
    } catch (err) {
      log.error('event failed, it will be tried again', { eventId: event.id, error: err });
      const entry = JSON.stringify({ tries: 0, event: { ...event, raw: undefined } });
      await this.redis.rpush(RETRY_KEY, entry);
    }
  }

  private async retryEvents(): Promise<void> {
    for (const entry of await this.redis.lrange(RETRY_KEY, 0, 19)) {
      const { tries, event } = JSON.parse(entry) as { tries: number; event: StreamEvent };
      try {
        await this.onEvent(event);
      } catch (err) {
        log.error('event failed again', { eventId: event.id, error: err });
        // To the back, so one bad event does not hold up the others.
        if (tries < MAX_RETRIES) {
          await this.redis.rpush(RETRY_KEY, JSON.stringify({ tries: tries + 1, event }));
        }
      }
      await this.redis.lrem(RETRY_KEY, 1, entry);
    }
  }

  /** Every event of our own channels and, from their own stream, of guests' channels. */
  async onEvent(event: StreamEvent): Promise<void> {
    const guest = event.channel ? await guests.activeGuest(this.db, event.channel.guestId) : null;
    if (event.channel && !guest) return; // the session ended while this was under way
    // Shared Chat: it counts in the channel it was written in, not in the ones it is copied to.
    if (event.data.copiedFromRoom) return;
    if (!guest && event.type === 'unban') {
      await store.unblockViewer(this.db, event.platform, event.source.userId);
      return;
    }
    if (!guest && (event.type === 'ban' || event.type === 'timeout')) {
      await this.onBan(event);
      return;
    }
    const isChat = event.type === 'chat.message' || event.type === 'chat.command';
    if (!guest && isChat && this.enabled) await this.rememberLevel(event);

    if (guest && event.type === 'chat.command' && !(Number(event.data.bits) > 0)) {
      await this.onGuestCommand(event, guest);
      return;
    }
    const payment = paymentOf(event, await this.tipRates(event));
    if (!payment) return;
    const settings = await store.getSettings(this.db);
    if (settings.enabled) await this.onPayment(event, payment, settings, guest);
  }

  private async tipRates(event: StreamEvent): Promise<Record<string, number>> {
    const needed = ['donation', 'kofi.donation', 'superchat'].includes(event.type);
    return needed ? store.getTipRates(this.db) : {};
  }

  /** Guests' chat does not go through the action engine, so `!effect` is read here. */
  private async onGuestCommand(event: StreamEvent, guest: Guest): Promise<void> {
    const command = String(event.data.command ?? '').toLowerCase();
    if ((command !== 'effect' && command !== 'effects') || isOld(event)) return;
    if (!(await store.getSettings(this.db)).enabled) return; // silent in somebody else's chat
    const words = Array.isArray(event.data.args) ? event.data.args.map(String) : [];
    const answer = await this.ask(
      { ...askerOf(event), guest },
      words.filter(Boolean),
      eventRef(event),
    );
    if (answer.repeated) return;
    // The event may be delivered again after a crash; the payment above is safe then, an answer is not.
    const once = `streamtool:game-effects:answered-event:${event.id}`;
    if ((await this.redis.set(once, '1', 'EX', ANSWERED_KEEP_SECONDS, 'NX')) === null) return;
    const viewer = `streamtool:game-effects:answered:${guest.id}:${event.source.userId}`;
    const first = await this.redis.set(viewer, '1', 'PX', GUEST_VIEWER_PAUSE_MS, 'NX');
    if (first === null) return;
    const name = await this.shownName(event.source.displayName || event.source.username);
    await this.say(
      { platform: 'twitch', guestId: guest.id, replyTo: {} },
      `@${name} ${answer.message}`,
    );
  }

  private async onPayment(
    event: StreamEvent,
    payment: Payment,
    settings: Settings,
    guest: Guest | null,
  ): Promise<void> {
    const active = await this.activeGame(settings);
    if (!active) return;
    const { game, effects } = active;
    const byWords =
      payment.method === 'bits' || payment.method === 'tip'
        ? matchEffect(payment.words, effects)
        : null;
    const effect = byWords?.effect ?? effectForPayment(payment, effects);
    if (!effect) return; // an ordinary cheer, tip or redemption
    const price = priceProblem(effect, payment);
    if (price && !payment.explicit) return; // they were just talking

    const asker = askerOf(event);
    const words = byWords ? byWords.rest : payment.words;
    let params: EffectValues;
    try {
      params = this.values(effect, game, words);
    } catch {
      // It is paid, and we may not be able to give it back: rather the standard choice than nothing.
      params = this.values(effect, game, []);
    }
    const redemption =
      payment.method === 'channel_points'
        ? {
            rewardId: String(event.data.rewardId ?? ''),
            redemptionId: String(event.data.redemptionId ?? ''),
          }
        : undefined;
    const level = guest ? asker.level : await this.knownLevel(asker);
    const result = await store.addRequest(
      this.db,
      {
        ...(await this.identity({ ...asker, level, guest })),
        effect,
        method: payment.method,
        paymentRef: payment.ref,
        paidAmount: payment.amount,
        params,
        groupKey: this.groupOf(effect, game),
        redemption,
        problem: price ?? (isOld(event) ? 'it came in too late' : null),
      },
      '',
    );
    if (result.kind === 'queued') {
      await this.reply(result.request, settings, `${effect.name} is on its way.`);
    }
    void this.kick();
  }

  private async onBan(event: StreamEvent): Promise<void> {
    const { userId, username } = event.source;
    if (!userId) return;
    const seconds = Number(event.data.durationSeconds ?? event.data.banDurationSeconds ?? 0);
    const endsAt = typeof event.data.endsAt === 'string' ? new Date(event.data.endsAt) : null;
    const until = endsAt ?? (seconds > 0 ? new Date(Date.now() + seconds * 1000) : null);
    if (event.type === 'timeout' && !until) return;
    await store.blockViewer(this.db, event.platform, userId, username, until);
    for (const row of await store.listOpen(this.db)) {
      if (row.platform !== event.platform || row.userId !== userId) continue;
      if (row.status === 'queued' && !row.phase) {
        await this.fail(row, 'the viewer was removed from chat', { undo: false });
      }
    }
    void this.kick();
  }

  // Channel point and web requests do not say who is a sub or a mod, so the last chat message is
  // remembered. Always the newest one: somebody can lose a role too.
  private async rememberLevel(event: StreamEvent): Promise<void> {
    const level = event.data.userLevel;
    if (typeof level !== 'string' || !event.source.userId) return;
    const key = `${LEVEL_KEY}${event.platform}:${event.source.userId}`;
    if (level === 'everyone') await this.redis.del(key);
    else await this.redis.set(key, level, 'EX', LEVEL_TTL_SECONDS);
  }

  async knownLevel(asker: Pick<Asker, 'platform' | 'userId' | 'level'>): Promise<UserLevel> {
    if (asker.level !== 'everyone') return asker.level;
    const known = await this.redis.get(`${LEVEL_KEY}${asker.platform}:${asker.userId}`);
    return (known as UserLevel | null) ?? 'everyone';
  }

  // --- Pause ---

  /** Pausing also ends what is running; those are given back because they were cut short. */
  async setPaused(paused: boolean): Promise<void> {
    await store.updateSettings(this.db, { paused });
    if (paused) {
      // A tick that started before still thinks it is not paused: let it end first, or it would fill
      // the places that become free here.
      await this.ticking;
      const now = new Date();
      for (const row of await store.listOpen(this.db)) {
        const isOn = row.status === 'running' && row.endsAt !== null && row.endsAt > now;
        if (isOn) await this.fail(row, 'it was cut short', { undo: true });
      }
    }
    void this.kick();
  }

  /** Takes a waiting or running effect out and gives it back. */
  async cancel(id: number): Promise<boolean> {
    const row = (await store.listOpen(this.db)).find((r) => r.id === id);
    if (!row || (row.status === 'queued' && row.phase)) return false;
    if (row.status !== 'running' && row.undoState === 'due') {
      // Stops trying to undo it, e.g. because that game server is gone for good.
      return (
        (await store.patchRequest(this.db, id, { undoState: 'done' }, { opId: null })) !== null
      );
    }
    if (row.status !== 'queued' && row.status !== 'running') return false;
    const undo = row.status === 'running';
    const done = await this.fail(row, 'the streamer took it back', { undo });
    void this.kick();
    return done;
  }

  // --- The loop ---

  async tick(): Promise<void> {
    const settings = await store.getSettings(this.db);
    const open = await store.listOpen(this.db);
    this.enabled = settings.enabled;
    await this.retryEvents();
    // Switched off and nothing left to do: look again only now and then.
    if (!settings.enabled && open.length === 0 && this.idleTicks++ % 10 !== 0) return;
    const isLive = await this.keepGuests();
    if (open.length > 0) {
      await this.eachRow(open, (row) => this.followOperation(row, settings));
      await this.eachRow(await store.listOpen(this.db), (row) => this.endOrUndo(row));
      await this.startWaiting(settings, isLive);
      await this.eachRow(await store.listOpen(this.db), (row) => this.refund(row, settings));
      await this.eachRow(await store.listOpen(this.db), (row) => this.endOrUndo(row));
    }
    await this.pushSnapshot(settings);
  }

  /** One row that cannot be handled must not stop the others. */
  private async eachRow(
    rows: EffectRequest[],
    handle: (row: EffectRequest) => Promise<void>,
  ): Promise<void> {
    for (const row of rows) {
      try {
        await handle(row);
      } catch (err) {
        log.error('request could not be moved on', { requestId: String(row.id), error: err });
      }
    }
  }

  private async send(
    row: EffectRequest,
    phase: Exclude<GameOpPhase, 'check'>,
    body: Omit<GameOp, 'opId' | 'phase'>,
    patch: Partial<EffectRequest> = {},
  ): Promise<void> {
    // Nothing may start for a request that was cancelled a moment ago.
    const expect = phase === 'undo' ? { opId: null } : { opId: null, status: 'queued' };
    const opId = randomUUID();
    // Stored first: if we stop here, the next start finds an operation nobody picked up.
    const saved = await store.patchRequest(
      this.db,
      row.id,
      { ...patch, phase, opId, opSentAt: new Date() },
      expect,
    );
    if (saved) await this.publishOp({ ...body, opId, phase });
  }

  private async publishOp(op: GameOp): Promise<void> {
    const target = op.connector === 'mod' || op.connector === 'keys' ? 'overlays' : 'integrations';
    await publishCommand(this.redis, {
      target,
      type: GAME_OP_COMMAND,
      payload: op as unknown as Record<string, unknown>,
    });
  }

  /** The result of an operation, or a verdict once waiting makes no sense any more. */
  private async outcome(opId: string, sentAt: Date): Promise<GameOpResult | null> {
    const result = await readGameOpResult(this.redis, opId);
    if (result) return result;
    const age = Date.now() - sentAt.getTime();
    if (age < this.t.pickUpMs) return null;
    if (await claimGameOp(this.redis, opId, 'core-gave-up')) {
      return { opId, ok: false, touched: false, error: 'the game is not connected' };
    }
    if (age < this.t.reportMs) return null;
    // It was picked up. One more look, the result may have landed since the first one.
    const late = await readGameOpResult(this.redis, opId);
    return late ?? { opId, ok: false, touched: true, error: 'the game did not confirm it' };
  }

  private async followOperation(row: EffectRequest, settings: Settings): Promise<void> {
    if (!row.opId || !row.opSentAt || !row.phase) return;
    const result = await this.outcome(row.opId, row.opSentAt);
    if (!result) return;
    const cleared = { phase: null, opId: null, opSentAt: null };

    if (row.phase === 'undo') {
      const retry = Math.min(this.t.undoRetryMs * 2 ** Math.min(row.undoTries, 4), 60_000);
      await store.patchRequest(
        this.db,
        row.id,
        result.ok
          ? { ...cleared, undoState: 'done' }
          : {
              ...cleared,
              undoState: 'due',
              undo: withoutConfirmed(row.undo, result.confirmed),
              undoTries: row.undoTries + 1,
              undoAfter: new Date(Date.now() + retry),
              error: `still on in the game: ${result.error ?? 'no answer'}`.slice(0, 300),
            },
        { opId: row.opId },
      );
      return;
    }
    if (!result.ok) {
      const freed = await store.patchRequest(this.db, row.id, cleared, { opId: row.opId });
      if (freed) {
        const why = result.error || 'the game did not confirm it';
        await this.fail(freed, why, { undo: result.touched === true });
      }
      return;
    }
    if (row.phase === 'capture') {
      const freed = await store.patchRequest(this.db, row.id, cleared, { opId: row.opId });
      if (freed) await this.apply(freed, result.values ?? []);
      return;
    }
    // Applied and confirmed: from here it counts as running.
    const now = new Date();
    const timed = row.undoState === 'stored';
    const started = await store.patchRequest(
      this.db,
      row.id,
      {
        ...cleared,
        startedAt: now,
        ...(timed
          ? { status: 'running', endsAt: new Date(now.getTime() + row.durationSeconds * 1000) }
          : { status: 'done', finishedAt: now }),
      },
      { opId: row.opId },
    );
    if (!started) return;
    // Paused while it was starting.
    if (timed && settings.paused) await this.fail(started, 'it was cut short', { undo: true });
    // A timed one is only fulfilled when it is over: Twitch can cancel UNFULFILLED redemptions only.
    if (!timed) await this.fulfilRedemption(started);
  }

  /** Time is up, or an undo is waiting to be (re)tried. An effect whose time is up is done for the
   * viewer; undoing it can take longer, e.g. until the player is back. */
  private async endOrUndo(row: EffectRequest): Promise<void> {
    const now = new Date();
    if (row.status === 'running' && row.endsAt !== null && row.endsAt <= now) {
      const ended = await store.patchRequest(
        this.db,
        row.id,
        { status: 'done', finishedAt: now, undoState: row.undo ? 'due' : 'done' },
        { status: 'running' },
      );
      if (!ended) return;
      await this.fulfilRedemption(ended);
      return this.endOrUndo(ended);
    }
    if (row.opId || row.undoState !== 'due' || !row.undo) return;
    if (row.undoAfter && row.undoAfter > now) return;
    await this.send(row, 'undo', row.undo as unknown as Omit<GameOp, 'opId' | 'phase'>);
  }

  private async startWaiting(settings: Settings, isLive: boolean): Promise<void> {
    const open = await store.listOpen(this.db);
    const now = new Date();
    const busy = open.filter(
      (r) => r.status === 'running' || r.phase || r.undoState === 'due' || r.undoState === 'stored',
    );
    const groups = new Set(busy.map((r) => `${r.gameId}:${r.groupKey}`));
    // An undo that is waiting or keeps failing blocks its own group, not the queue.
    let running = busy.filter((r) => r.undoState !== 'due').length;
    for (const row of open) {
      if (row.status !== 'queued' || row.phase) continue;
      const waited = now.getTime() - (row.queuedAt ?? row.createdAt).getTime();
      if (waited > settings.maxWaitSeconds * 1000) {
        await this.fail(row, 'it waited too long', { undo: false });
        continue;
      }
      const isTest = row.method === 'test';
      if (settings.paused || (!settings.enabled && !isTest)) continue;
      if (!isLive && !settings.allowOffline && !isTest) continue;
      if (running >= settings.maxParallel) break;
      const group = `${row.gameId}:${row.groupKey}`;
      if (groups.has(group)) continue;
      if ((await store.getSettings(this.db)).paused) return; // pressed while we were busy
      if (!isTest && (await this.cooldownLeft(row, now)) > 0) continue;
      // The stream may have ended while we were busy.
      const needsLive = !isTest && !settings.allowOffline;
      if (needsLive && (await store.liveSince(this.db)) === null) continue;
      groups.add(group);
      running += 1;
      try {
        await this.launch(row, settings, groups);
      } catch (err) {
        await this.fail(row, (err as Error).message, { undo: false });
      }
    }
  }

  private async cooldownLeft(row: EffectRequest, now: Date): Promise<number> {
    const effect = await store.getEffect(this.db, row.effectId);
    const since = await store.lastStart(this.db, row.effectId);
    return store.secondsLeft(since, effect?.cooldownSeconds ?? 0, now);
  }

  /** Decides what exactly happens and to whom, stores that, and sends the first operation. */
  private async launch(row: EffectRequest, settings: Settings, busy: Set<string>): Promise<void> {
    const game = await store.getGame(this.db, row.gameId);
    let effect = await store.getEffect(this.db, row.effectId);
    if (!game || !effect) throw new Error('the effect was removed');
    let definition = store.definitionOf(effect, game);
    let patch: Partial<EffectRequest> = {};
    let params = row.params;

    if (definition?.random) {
      const pool: Effect[] = [];
      for (const e of await store.listEffects(this.db, game.id)) {
        if (
          e.enabled &&
          definition.random.includes(e.key) &&
          !store.definitionOf(e, game)?.random &&
          !busy.has(`${game.id}:${this.groupOf(e, game)}`) &&
          (row.method === 'test' || (await this.mayGet(row, e)))
        ) {
          pool.push(e);
        }
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (!pick) throw new Error('there is no surprise left to pick');
      const groupKey = this.groupOf(pick, game);
      busy.add(`${game.id}:${groupKey}`);
      patch = {
        effectName: `${effect.name}: ${pick.name}`.slice(0, 60),
        durationSeconds: pick.durationSeconds,
        groupKey,
      };
      effect = pick;
      definition = store.definitionOf(pick, game);
      params = this.values(pick, game, []);
    }
    if (!definition) throw new Error('this version of Croft does not know the effect');
    const players = await this.players(row, game, settings);
    const saved = await store.patchRequest(
      this.db,
      row.id,
      { ...patch, params, plan: { effectId: effect.id, players } },
      { status: 'queued', opId: null },
    );
    if (!saved) return;
    const input = this.buildInput(saved, game, definition, players);
    const captures = captureCommands(input);
    if (captures.length > 0) await this.send(saved, 'capture', { ...input.target, captures });
    else await this.apply(saved, []);
  }

  /** A surprise is no way around the limits of what it picks. */
  private async mayGet(row: EffectRequest, effect: Effect): Promise<boolean> {
    if (row.guestId !== null && !effect.guestAllowed) return false;
    const level = (row.plan as { level?: UserLevel } | null)?.level ?? 'everyone';
    if (USER_LEVEL_RANK[level] < USER_LEVEL_RANK[effect.minLevel as UserLevel]) return false;
    if (effect.viewerLimit === null) return true;
    return (await store.viewerUses(this.db, effect.id, row)) < effect.viewerLimit;
  }

  /** Stores how to undo it, then starts it. */
  private async apply(row: EffectRequest, captured: Array<Record<string, string>>): Promise<void> {
    try {
      const plan = row.plan as { effectId: number; players: string[] } | null;
      const game = await store.getGame(this.db, row.gameId);
      const effect = plan && (await store.getEffect(this.db, plan.effectId));
      const definition = game && effect && store.definitionOf(effect, game);
      if (!plan || !game || !definition) throw new Error('the effect was removed');
      const { apply, undo } = buildOperations(
        this.buildInput(row, game, definition, plan.players),
        captured,
      );
      await this.send(row, 'apply', apply, {
        undo: undo as Record<string, unknown> | null,
        undoState: undo ? 'stored' : 'none',
      });
    } catch (err) {
      await this.fail(row, (err as Error).message, { undo: false });
    }
  }

  private buildInput(
    row: EffectRequest,
    game: Game,
    definition: EffectDefinition,
    players: string[],
  ): BuildInput {
    return {
      definition,
      players,
      playerPattern: playerPattern(game),
      values: row.params,
      seconds: row.durationSeconds,
      requestId: row.id,
      target: {
        connector: game.connector as GameConnector,
        gameId: game.id,
        ...(game.connectorRef ? { ref: game.connectorRef } : {}),
      },
    };
  }

  /** Me, the guest, or both. Without a guest it is always me. */
  private async players(row: EffectRequest, game: Game, settings: Settings): Promise<string[]> {
    const active = await guests.activeGuests(this.db);
    const own = active.filter((g) => row.guestId === null || g.id === row.guestId);
    const theirs = own.map((g) => g.playerName).filter((n): n is string => !!n);
    const mine = game.playerName ? [game.playerName] : [];
    const wanted =
      settings.target === 'both'
        ? [...mine, ...theirs]
        : settings.target === 'guest' && theirs.length > 0
          ? theirs
          : mine;
    if (wanted.length === 0 && findGamePack(game.packId)?.needsPlayer) {
      throw new Error('no player name is set for this game');
    }
    return [...new Set(wanted)];
  }

  // --- Failing and giving back ---

  private async fail(
    row: EffectRequest,
    reason: string,
    { undo }: { undo: boolean },
  ): Promise<boolean> {
    const paid = !['free', 'test'].includes(row.method);
    const mustUndo = undo && (row.undoState === 'stored' || row.undoState === 'due');
    const done = await store.patchRequest(
      this.db,
      row.id,
      {
        status: 'failed',
        error: reason.slice(0, 300),
        finishedAt: new Date(),
        undoState: mustUndo ? 'due' : row.undoState === 'none' ? 'none' : 'done',
        refundState: paid ? 'pending' : 'none',
      },
      { status: row.status, opId: row.opId },
    );
    if (done) log.info('effect failed', { requestId: String(row.id), reason });
    return done !== null;
  }

  private async refund(row: EffectRequest, settings: Settings): Promise<void> {
    if (row.status !== 'failed') return;
    if (row.refundState === 'sent') return this.followRefund(row, settings);
    if (row.refundState !== 'pending' || (row.refundAt && row.refundAt > new Date())) return;

    if (row.method === 'points') {
      const label = await getCurrencyLabel(this.db);
      const done = await store.giveBackPoints(this.db, row, 'points', row.paidAmount, row);
      if (done) await this.reply(row, settings, this.sorry(row, `you got your ${label} back`));
      return;
    }
    const ids = row.replyTo as { rewardId?: string; redemptionId?: string };
    // Channel points of our own channel go back through Twitch. A guest only lets us read theirs.
    if (row.method === 'channel_points' && ids.rewardId && ids.redemptionId && !row.guestId) {
      const refundOpId = randomUUID();
      const saved = await store.patchRequest(
        this.db,
        row.id,
        { refundState: 'sent', refundOpId, refundAt: new Date() },
        { refundState: 'pending' },
      );
      if (saved) await this.sendRedemption(ids, 'CANCELED', refundOpId);
      return;
    }
    await this.refundInstead(row, settings);
  }

  private async followRefund(row: EffectRequest, settings: Settings): Promise<void> {
    if (!row.refundOpId || !row.refundAt) return;
    const result = await this.outcome(row.refundOpId, row.refundAt);
    if (!result) return;
    if (result.ok) {
      const done = await store.giveBackPoints(this.db, row, 'channel_points', 0, row);
      if (done)
        await this.reply(row, settings, this.sorry(row, 'you got your channel points back'));
    } else if (result.error === 'no permission') {
      const why = `${row.error}; Croft has no Twitch permission to give channel points back`;
      const error = why.slice(0, 300);
      await store.patchRequest(this.db, row.id, { error });
      await this.refundInstead({ ...row, error }, settings);
    } else if (result.error === 'refused') {
      await this.refundInstead(row, settings);
    } else {
      // Twitch or our Twitch service is away. Cancelling twice does no harm, so try again later;
      // giving points now could pay back double.
      await store.patchRequest(
        this.db,
        row.id,
        {
          refundState: 'pending',
          refundOpId: null,
          refundAt: new Date(Date.now() + this.t.refundRetryMs),
        },
        { refundState: 'sent' },
      );
    }
  }

  /** Bits, tips, gifts and subs are not ours to give back: loyalty points instead, and say so. */
  private async refundInstead(row: EffectRequest, settings: Settings): Promise<void> {
    const effect = await store.getEffect(this.db, row.effectId);
    const method = row.method as PayMethod;
    const points = pointsInstead(method, row.paidAmount, effect?.pricePoints ?? null, settings);
    const account = await this.accountFor(row);
    const done = await store.giveBackPoints(this.db, row, 'points_instead', points, account);
    if (!done || points === 0) return;
    const label = await getCurrencyLabel(this.db);
    const what =
      method === 'channel_points' && row.guestId
        ? "the guest channel's points"
        : (PAID_WITH[method] ?? 'that');
    const text = `we cannot give ${what} back, so you got ${points} ${label} instead`;
    await this.reply(row, settings, this.sorry(row, text));
  }

  /** Tips come from Ko-fi and the like. When exactly one viewer has that name in chat, the points go
   * there; otherwise they are kept under the tip's own name, which the dashboard shows. */
  private async accountFor(row: EffectRequest) {
    if (CHAT_PLATFORMS.includes(row.platform)) return row;
    const found = [];
    for (const platform of CHAT_PLATFORMS) {
      const account = await findLoyaltyAccountByUsername(
        this.db,
        platform,
        row.username.replace(/[\\%_]/g, '\\$&'),
      );
      if (account) found.push(account);
    }
    return found.length === 1 ? found[0] : row;
  }

  private sorry(row: EffectRequest, rest: string): string {
    return `${row.effectName} did not work (${row.error ?? 'no reason given'}), ${rest}.`;
  }

  private async fulfilRedemption(row: EffectRequest): Promise<void> {
    const ids = row.replyTo as { rewardId?: string; redemptionId?: string };
    if (row.method !== 'channel_points' || row.guestId || !ids.redemptionId) return;
    await this.sendRedemption(ids, 'FULFILLED', randomUUID());
  }

  private async sendRedemption(
    ids: { rewardId?: string; redemptionId?: string },
    status: 'FULFILLED' | 'CANCELED',
    opId: string,
  ): Promise<void> {
    await publishCommand(this.redis, {
      target: 'twitch',
      type: REDEMPTION_OP_COMMAND,
      payload: { opId, status, rewardId: ids.rewardId, redemptionId: ids.redemptionId },
    });
  }

  // --- Chat ---

  private async reply(row: EffectRequest, settings: Settings, text: string): Promise<void> {
    if (settings.chatReplies && row.method !== 'test')
      await this.say(row, `@${row.shownName} ${text}`);
  }

  private async say(
    to: Pick<EffectRequest, 'platform' | 'guestId' | 'replyTo'>,
    message: string,
  ): Promise<void> {
    try {
      if (to.guestId) {
        if (!(await this.mayTalkToGuest(to.guestId))) return;
        await publishCommand(this.redis, {
          target: 'twitch',
          type: 'guest.chat.send',
          payload: { guestId: to.guestId, message },
        });
        return;
      }
      const inChat = CHAT_PLATFORMS.includes(to.platform);
      await sendChatMessage(
        this.redis,
        inChat ? (to.platform as Platform) : 'all',
        { platform: to.platform, data: to.replyTo } as unknown as StreamEvent,
        message,
      );
    } catch (err) {
      log.error('chat reply failed', { error: err });
    }
  }

  private async mayTalkToGuest(guestId: number): Promise<boolean> {
    if (!(await store.getSettings(this.db)).enabled) return false;
    const key = `streamtool:game-effects:answers:${guestId}`;
    const [[, count]] = (await this.redis
      .multi()
      .incr(key)
      .expire(key, GUEST_CHAT_WINDOW_SECONDS, 'NX')
      .exec()) as Array<[Error | null, number]>;
    return count <= GUEST_CHAT_MAX;
  }

  // --- Guests ---

  /** Ends guest sessions with the stream and removes what is left of them. Returns "are we live". */
  private async keepGuests(): Promise<boolean> {
    const live = (await store.liveSince(this.db)) !== null;
    await guests.keepSessions(this.db, this.redis, live, this.t.guestLeaveMs);
    return live;
  }

  /** Stops a guest: nothing of them may run on, then their data goes. */
  async endGuest(id: number, forget: boolean): Promise<void> {
    await guests.endSession(this.db, id, forget);
    for (const row of await store.listOpen(this.db)) {
      if (row.guestId !== id) continue;
      if (row.status === 'running') await this.fail(row, 'the session ended', { undo: true });
      else if (row.status === 'queued' && !row.phase) {
        await this.fail(row, 'the session ended', { undo: false });
      }
    }
    void this.kick();
  }

  // --- Checking a connection ---

  /** Asks the game something harmless and waits for the answer. */
  async check(gameId: number): Promise<{ ok: boolean; message: string }> {
    const game = await store.getGame(this.db, gameId);
    if (!game) return { ok: false, message: 'That game does not exist.' };
    const opId = randomUUID();
    const sentAt = new Date();
    const command = CHECK_COMMANDS[game.packId];
    await this.publishOp({
      opId,
      phase: 'check',
      connector: game.connector as GameConnector,
      gameId,
      ...(game.connectorRef ? { ref: game.connectorRef } : {}),
      commands: command ? [command] : [],
    });
    for (;;) {
      const result = await this.outcome(opId, sentAt);
      if (result) {
        return result.ok
          ? { ok: true, message: 'Connected.' }
          : { ok: false, message: result.error ?? 'No answer.' };
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (Date.now() - sentAt.getTime() > 7000) return { ok: false, message: 'No answer in time.' };
    }
  }

  // --- Overlay ---

  private async pushSnapshot(settings: Settings): Promise<void> {
    const snapshot = await this.snapshot(settings);
    const { now: _now, ...comparable } = snapshot;
    const text = JSON.stringify(comparable);
    if (text === this.lastSnapshot) return;
    this.lastSnapshot = text;
    await this.redis.set(SNAPSHOT_KEY, JSON.stringify(snapshot));
    await publishCommand(this.redis, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: OVERLAY, type: 'game-effects.update', data: snapshot },
    });
  }

  /** What the overlay shows. Only checked names; times are server time, `now` lets it correct. */
  async snapshot(settings: Settings) {
    const now = new Date();
    const names = new Map((await guests.listGuests(this.db)).map((g) => [g.id, guestName(g)]));
    const card = (r: EffectRequest) => ({
      id: r.id,
      name: r.effectName,
      kind: r.kind,
      by: r.shownName,
      chat: r.guestId ? (names.get(r.guestId) ?? 'guest') : null,
    });
    const open = await store.listOpen(this.db);
    const recent = await store.listStartedSince(this.db, new Date(now.getTime() - RECENT_MS));
    const since = (await store.liveSince(this.db)) ?? new Date(now.getTime() - 12 * 3600_000);
    const totals = settings.enabled ? await store.chatTotals(this.db, since) : [];
    return {
      now: now.getTime(),
      enabled: settings.enabled,
      paused: settings.paused,
      running: open
        .filter((r) => r.status === 'running' && r.endsAt)
        .map((r) => ({ ...card(r), endsAt: r.endsAt?.getTime(), seconds: r.durationSeconds })),
      next: open
        .filter((r) => r.status === 'queued')
        .slice(0, 5)
        .map(card),
      waiting: open.filter((r) => r.status === 'queued').length,
      recent: recent.filter((r) => r.status === 'done').map(card),
      totals: totals.map((t) => ({
        ...t,
        guestId: undefined,
        chat: t.guestId ? (names.get(t.guestId) ?? 'guest') : null,
      })),
    };
  }

  /** What viewers see on the public menu. No commands, tokens or settings. */
  async menu() {
    const settings = await store.getSettings(this.db);
    const live = (await store.liveSince(this.db)) !== null;
    const active = settings.enabled ? await this.activeGame(settings) : null;
    const now = new Date();
    const effects = [];
    for (const e of active?.effects ?? []) {
      if (!e.enabled) continue;
      const params = active ? (store.definitionOf(e, active.game)?.params ?? []) : [];
      const pick = params.find((p) => p.by === 'viewer' && p.type === 'choice');
      effects.push({
        id: e.id,
        name: e.name,
        description: e.description,
        kind: e.kind,
        points: e.pricePoints,
        bits: e.priceBits,
        tip: e.priceTip,
        reward: e.rewardTitle,
        gift: e.giftName,
        onSub: e.onSub,
        onGiftSubs: e.onGiftSubs,
        seconds: e.durationSeconds,
        cooldown: e.cooldownSeconds,
        limit: e.viewerLimit,
        level: e.minLevel,
        readyIn: store.secondsLeft(await store.lastUse(this.db, e.id), e.cooldownSeconds, now),
        choices: pick?.type === 'choice' ? pick.options : [],
      });
    }
    return {
      open:
        settings.enabled && !settings.paused && active !== null && (live || settings.allowOffline),
      enabled: settings.enabled,
      paused: settings.paused,
      live,
      game: active?.game.name ?? null,
      currency: await getCurrencyLabel(this.db),
      effects,
    };
  }
}

const PAID_WITH: Partial<Record<PayMethod, string>> = {
  bits: 'bits',
  tip: 'a tip',
  gift: 'a gift',
  sub: 'a sub',
  gift_sub: 'gift subs',
  channel_points: 'channel points',
};

/** Harmless commands to see if a server answers, per pack. Other games: connecting is the test. */
const CHECK_COMMANDS: Record<string, { run: string; ok: string }> = {
  minecraft: { run: 'list', ok: 'players online' },
  factorio: { run: '/version', ok: '\\d+\\.\\d+' },
};

/** An undo that partly worked only repeats the rest; what is gone cannot be confirmed twice. */
function withoutConfirmed(
  undo: EffectRequest['undo'],
  confirmed: string[] | undefined,
): EffectRequest['undo'] {
  const commands = undo?.commands;
  if (!confirmed?.length || !Array.isArray(commands)) return undo;
  return { ...undo, commands: commands.filter((c) => !confirmed.includes(c.run)) };
}

function playerPattern(game: Game): string {
  return findGamePack(game.packId)?.playerPattern ?? '[A-Za-z0-9_]{1,32}';
}

export function guestName(guest: Guest): string {
  return guest.displayName ?? guest.login;
}

export function askerOf(event: StreamEvent): Asker {
  const { userId, username, displayName } = event.source;
  // PayPal's user id is an email address; that has no business in our tables.
  const safeId = userId.includes('@') ? `name:${normalizeEffectText(username)}` : userId;
  const { liveChatId, broadcastId } = event.data as Record<string, unknown>;
  return {
    platform: event.platform,
    userId: safeId || `name:${normalizeEffectText(username)}`,
    username,
    displayName,
    level: (event.data.userLevel as UserLevel | undefined) ?? 'everyone',
    replyTo: { ...(liveChatId ? { liveChatId } : {}), ...(broadcastId ? { broadcastId } : {}) },
  };
}
