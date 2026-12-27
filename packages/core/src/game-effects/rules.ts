/**
 * The decisions of game effects, without database or network: may this request be made, what did an
 * event pay, and how many points does somebody get when we cannot give money back.
 */
import type { gameEffectSettings, gameEffects } from '@streamtool/db';
import { normalizeEffectText, type StreamEvent, type UserLevel } from '@streamtool/shared';
import { USER_LEVEL_RANK } from '../conditions.js';

export type Settings = typeof gameEffectSettings.$inferSelect;
export type Effect = typeof gameEffects.$inferSelect;

export type PayMethod =
  | 'points'
  | 'channel_points'
  | 'bits'
  | 'tip'
  | 'gift'
  | 'sub'
  | 'gift_sub'
  | 'free'
  | 'test';

export interface RequestFacts {
  settings: Settings;
  effect: Effect;
  method: PayMethod;
  live: boolean;
  level: UserLevel;
  blocked: boolean;
  fromGuest: boolean;
  /** Requests that wait or run right now. */
  open: number;
  /** Requests of this viewer for this effect in this stream that were not given back. */
  viewerCount: number;
  /** Seconds until the effect's cooldown is over; 0 = ready. */
  cooldownLeft: number;
}

/** Null = go ahead, else the reason in words for the viewer. */
export function requestProblem(f: RequestFacts): string | null {
  const { settings, effect } = f;
  if (!settings.enabled) return 'game effects are off';
  if (settings.paused) return 'game effects are paused';
  if (f.blocked) return 'you cannot request effects';
  if (!effect.enabled) return `${effect.name} is switched off`;
  if (f.method === 'test') return null;
  if (!f.live && !settings.allowOffline) return 'the stream is offline';
  if (f.fromGuest && !effect.guestAllowed) return `${effect.name} is not open to guest chats`;
  if (USER_LEVEL_RANK[f.level] < (USER_LEVEL_RANK[effect.minLevel as UserLevel] ?? 0)) {
    return `${effect.name} is for ${effect.minLevel}s and up`;
  }
  if (effect.viewerLimit !== null && f.viewerCount >= effect.viewerLimit) {
    return `you already had ${effect.name} ${effect.viewerLimit}x this stream`;
  }
  // Somebody who already paid money waits in the queue instead of being turned away.
  if (f.method === 'points' || f.method === 'free') {
    if (f.cooldownLeft > 0) return `${effect.name} is ready again in ${f.cooldownLeft}s`;
    if (f.open >= settings.maxQueue) return 'the queue is full';
  }
  return null;
}

export interface Payment {
  method: PayMethod;
  /** Bits, money in the tip currency, points of the reward, or number of subs. */
  amount: number;
  /** Unique per payment. */
  ref: string;
  /** The words the viewer wrote with it, to find the effect in. */
  words: string[];
  /** They wrote "!effect", so they want an answer even when it does not work out. */
  explicit: boolean;
  rewardTitle?: string;
  giftName?: string;
}

/** Units per 1 of the configured tip currency. Same defaults as the tip cup, and its own settings
 * (tip_cup_config.conversion_rates) win. */
const DEFAULT_CURRENCY_RATES: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 149,
  CAD: 1.36,
  AUD: 1.51,
};

/** Null when the currency is unknown: better to say so than to count 100 yen as 100 dollars. */
export function toTipUnits(
  amount: number,
  currency: unknown,
  rates: Record<string, number>,
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (typeof currency !== 'string' || !currency) return amount;
  const code = currency.toUpperCase();
  const rate = rates[`donation.currency.${code}`] ?? DEFAULT_CURRENCY_RATES[code];
  return rate && rate > 0 ? amount / rate : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Where the effect's name may stand in a paid message: right at the start, or right after
 * "!effect". Anywhere else it is just conversation ("that speed though"). */
export function effectWords(message: string, cheer = false): Pick<Payment, 'words' | 'explicit'> {
  let words = message.slice(0, 300).split(/\s+/).filter(Boolean);
  if (cheer) words = words.filter((w) => !/^[a-z]+\d+$/i.test(w)); // "Cheer100"
  const at = words.findIndex((w) => /^!effects?$/i.test(w));
  return at === -1 ? { words, explicit: false } : { words: words.slice(at + 1), explicit: true };
}

/** What makes a payment or command unique: the platform's own id, which is the same when the event is
 * delivered or read again. Same fields as supportKey() in the overlays service. Only events without
 * one fall back to the id we gave them ourselves. */
export function eventRef(event: Pick<StreamEvent, 'id' | 'platform' | 'data'>): string {
  const { messageId, eventId, txnId, donationId } = event.data ?? {};
  const id = messageId ?? eventId ?? txnId ?? donationId;
  const known = (typeof id === 'string' && id !== '') || typeof id === 'number';
  return known ? `${event.platform}:${id}`.slice(0, 190) : `event:${event.id}`;
}

/** After a reconnect or an outage old events come in again or late. Nobody expects an effect for
 * those any more. */
const OLD_MS = 5 * 60_000;

export function isOld(event: StreamEvent, now = Date.now()): boolean {
  const { sentAt, redeemedAt } = event.data ?? {};
  // Our own timestamp is the moment of publishing: it shows how long core was away.
  return [event.timestamp, sentAt, redeemedAt].some(
    (t) => typeof t === 'string' && now - Date.parse(t) > OLD_MS,
  );
}

const NO_WORDS = { words: [], explicit: false };

/** What an event paid, or null when it is not a payment that effects know. */
export function paymentOf(event: StreamEvent, rates: Record<string, number>): Payment | null {
  const d = event.data ?? {};
  const ref = eventRef(event);
  switch (event.type) {
    // Bits are read from the chat message they come with, on every channel. The separate 'cheer'
    // event is the same money again, so it is not counted.
    case 'chat.message':
    case 'chat.command': {
      const bits = Number(d.bits ?? 0);
      if (event.platform !== 'twitch' || !(bits > 0)) return null;
      return { method: 'bits', amount: bits, ref, ...effectWords(text(d.text ?? d.rawText), true) };
    }
    case 'redeem':
      if (!text(d.redemptionId)) return null;
      return {
        method: 'channel_points',
        amount: Number(d.cost ?? 0),
        ref: `redemption:${d.redemptionId}`,
        ...effectWords(text(d.userInput)),
        rewardTitle: text(d.rewardTitle),
      };
    case 'superchat': {
      const amount = toTipUnits(Number(d.amountMicros ?? 0) / 1_000_000, d.currency, rates);
      if (amount === null) return null;
      return { method: 'tip', amount, ref, ...effectWords(text(d.comment)) };
    }
    case 'donation':
    case 'kofi.donation': {
      const amount = toTipUnits(Number(d.amount ?? d.amountUsd ?? 0), d.currency, rates);
      if (amount === null) return null;
      return { method: 'tip', amount, ref, ...effectWords(text(d.message)) };
    }
    case 'gift':
      if (event.platform === 'youtube') {
        return { method: 'gift_sub', amount: Number(d.giftCount ?? 1), ref, ...NO_WORDS };
      }
      if (event.platform !== 'tiktok') return null;
      return {
        method: 'gift',
        amount: Number(d.diamondCount ?? 0) * Number(d.repeatCount ?? 1),
        ref,
        ...NO_WORDS,
        giftName: text(d.giftName),
      };
    case 'subscribe':
      // A gifted sub is counted once, with the giver's 'subscribe.gift'.
      if (d.isGift === true || event.platform === 'kofi') return null;
      // Patreon also reports changed pledges; only a new one is a new sub.
      if (event.platform === 'patreon' && !text(d.event).startsWith('members:pledge:create')) {
        return null;
      }
      return { method: 'sub', amount: 1, ref, ...NO_WORDS };
    case 'subscribe.gift': {
      // On YouTube this is one receiver of a gift; the giver's event is 'gift' above.
      if (event.platform === 'youtube') return null;
      const amount = Number(d.total ?? d.count ?? 1);
      return { method: 'gift_sub', amount, ref, ...NO_WORDS };
    }
    default:
      return null;
  }
}

/** The effect a payment without words is for. */
export function effectForPayment(payment: Payment, effects: Effect[]): Effect | null {
  const same = (a: string | null, b: string | undefined) =>
    !!a &&
    !!b &&
    normalizeEffectText(a) !== '' &&
    normalizeEffectText(a) === normalizeEffectText(b);
  switch (payment.method) {
    case 'channel_points':
      return effects.find((e) => same(e.rewardTitle, payment.rewardTitle)) ?? null;
    case 'gift':
      return effects.find((e) => same(e.giftName, payment.giftName)) ?? null;
    case 'sub':
      return effects.find((e) => e.onSub) ?? null;
    case 'gift_sub':
      // The biggest step that was reached.
      return (
        effects
          .filter((e) => e.onGiftSubs !== null && e.onGiftSubs <= payment.amount)
          .sort((a, b) => (b.onGiftSubs ?? 0) - (a.onGiftSubs ?? 0))[0] ?? null
      );
    default:
      return null;
  }
}

/** Not enough, or not for sale with this. Null = paid. */
export function priceProblem(effect: Effect, payment: Payment): string | null {
  if (payment.method === 'bits') {
    if (effect.priceBits === null) return `${effect.name} cannot be paid with bits`;
    if (payment.amount < effect.priceBits) return `${effect.name} costs ${effect.priceBits} bits`;
  }
  if (payment.method === 'tip') {
    if (effect.priceTip === null) return `${effect.name} cannot be paid with a tip`;
    // Half a cent of slack: converted amounts are not round.
    if (payment.amount + 0.005 < effect.priceTip) {
      return `${effect.name} costs a tip of ${effect.priceTip}`;
    }
  }
  return null;
}

/** Points for a payment we cannot return ourselves. */
export function pointsInstead(
  method: PayMethod,
  amount: number,
  effectPoints: number | null,
  settings: Pick<Settings, 'pointsPerBit' | 'pointsPerTip' | 'pointsPerSub'>,
): number {
  const raw: Partial<Record<PayMethod, number>> = {
    bits: amount * settings.pointsPerBit,
    tip: amount * settings.pointsPerTip,
    // A TikTok diamond is worth about half a cent to us, a bit one cent.
    gift: (amount * settings.pointsPerBit) / 2,
    sub: amount * settings.pointsPerSub,
    gift_sub: amount * settings.pointsPerSub,
    channel_points: effectPoints ?? amount,
  };
  return Math.max(0, Math.round(raw[method] ?? 0));
}

/** A name for the overlay and for chat: one line, not too long, no command prefix. */
export function cleanName(name: string): string {
  const oneLine = [...name]
    .filter((c) => (c.codePointAt(0) ?? 0) >= 32)
    .join('')
    .replace(/^[\s/.!]+/, '')
    .trim();
  return [...oneLine].slice(0, 25).join('') || 'A viewer';
}
