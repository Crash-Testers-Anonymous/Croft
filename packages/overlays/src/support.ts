/** Turns a StreamEvent from any platform into one follow or support record, once per real gift or
 * sub. Returns null for everything else. */
import type { StreamEvent } from '@streamtool/shared';
import { extractUnits, unratedCurrency } from './tip-cup.js';

export type SupportKind =
  | 'follow'
  | 'sub'
  | 'gift_sub'
  | 'bits'
  | 'superchat'
  | 'tip'
  | 'coins'
  | 'raid';

export interface Support {
  unratedCurrency?: string;
  kind: SupportKind;
  /** Subs, bits, coins or raid viewers. */
  quantity: number;
  tier: string | null;
  /** In the tip cup's unit; tips and superchats only. */
  money: number;
}

const count = (value: unknown, fallback = 0) => {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1_000_000_000) : 0;
};

export function toSupport(event: StreamEvent, rates: Record<string, number>): Support | null {
  const { platform, type, data } = event;
  const tier = typeof data.tier === 'string' ? data.tier : null;
  const make = (kind: SupportKind, quantity = 1, money = 0): Support | null =>
    quantity > 0 || money > 0 ? { kind, quantity, tier, money } : null;
  const money = (kind: 'tip' | 'superchat', asType: 'donation' | 'superchat') => {
    const units = extractUnits({ type: asType, platform, data }, rates);
    if (units !== null && Number.isFinite(units) && units > 0) return make(kind, 1, units);
    // no rate for the currency: still listed, but worth nothing until a rate is set
    const unrated = unratedCurrency(data.currency, rates);
    const amount = Number(data.amountMicros ?? data.amount ?? 0);
    return unrated && amount > 0 ? { ...make(kind)!, unratedCurrency: unrated } : null;
  };

  switch (type) {
    case 'follow':
      return make('follow');
    case 'subscribe':
      // Twitch also sends one of these to every recipient of a gift; the gift itself counts.
      if (data.isGift === true) return null;
      // Patreon reports both new pledges and changes to them; only a new one is a new sub.
      if (platform === 'patreon' && !String(data.event ?? '').startsWith('members:pledge:create')) {
        return null;
      }
      return make('sub');
    case 'subscribe.milestone':
      return make('sub');
    case 'subscribe.gift':
      // YouTube sends one per recipient after the 'gift' that already carries the total.
      if (platform === 'youtube') return null;
      return make('gift_sub', count(data.total ?? data.count, 1));
    case 'cheer':
      return make('bits', count(data.bits));
    case 'superchat':
      return money('superchat', 'superchat');
    case 'donation':
      return money('tip', 'donation');
    case 'gift':
      if (platform === 'youtube') return make('gift_sub', count(data.giftCount));
      if (platform === 'tiktok') {
        return make('coins', count(data.diamondCount) * Math.max(1, count(data.repeatCount, 1)));
      }
      // Throne and the like: a bought item with a price.
      return money('tip', 'donation');
    case 'raid':
      return make('raid', count(data.viewers, 0));
    default:
      return null;
  }
}

export interface SecondsPer {
  secondsSub: number;
  secondsSubTier2: number;
  secondsSubTier3: number;
  secondsGiftSub: number;
  secondsPer100Bits: number;
  secondsPerTip: number;
  secondsPerSuperchat: number;
  secondsPer100Coins: number;
}

/** The platform's own id for the event where it has one: the same superchat read again after a
 * restart, or a webhook sent twice, gets the same key. Otherwise the id it was published with. */
export function supportKey(event: StreamEvent): string {
  const { messageId, eventId, txnId, donationId } = event.data;
  const id = messageId ?? eventId ?? txnId ?? donationId;
  return (typeof id === 'string' && id) || typeof id === 'number'
    ? `${event.platform}:${id}`.slice(0, 255)
    : event.id;
}

/** How long a support adds to the subathon clock. Follows and raids add nothing. */
export function subathonSeconds(support: Support, rules: SecondsPer): number {
  const { kind, quantity, tier, money } = support;
  const tierSeconds =
    tier === '2000' ? rules.secondsSubTier2 : tier === '3000' ? rules.secondsSubTier3 : null;
  const seconds = {
    follow: 0,
    raid: 0,
    sub: quantity * (tierSeconds ?? rules.secondsSub),
    gift_sub: quantity * (tierSeconds ?? rules.secondsGiftSub),
    bits: (quantity / 100) * rules.secondsPer100Bits,
    coins: (quantity / 100) * rules.secondsPer100Coins,
    tip: money * rules.secondsPerTip,
    superchat: money * rules.secondsPerSuperchat,
  }[kind];
  return seconds; // fractions are kept: the clock adds whole seconds as they are reached
}
