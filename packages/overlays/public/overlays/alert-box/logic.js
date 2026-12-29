/**
 * The alert box's rules without the page: amounts, which variant to show, text templates and the
 * queue (limit, gift merging, pause, clear, blocked users). Loaded before script.js; unit tested.
 */
((global) => {
  function number(value) {
    var n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  var DEFAULT_SECONDS = 5;

  /** Subs in a gift event: Twitch says total, Kick count, YouTube giftCount. */
  function giftsOf(data) {
    var d = data || {};
    return number(d.total || d.count || d.giftCount) || 1;
  }

  /** What a `gift` alert's amount counts; other types have only one unit. */
  function unitOf(event) {
    var d = event.data || {};
    if (event.type !== 'gift') return null;
    if (d.diamondCount !== undefined) return 'coins';
    if (d.giftCount !== undefined) return 'memberships';
    return 'money';
  }

  /** Rough value in dollars, only to decide which alert a full queue gives up. */
  function worthOf(event) {
    var d = event.data || {};
    var amount = amountOf(event);
    switch (event.type) {
      case 'subscribe':
        return 5 * (amount >= 3 ? 5 : amount);
      case 'subscribe.milestone':
        return 5;
      case 'subscribe.gift':
        return 5 * amount;
      case 'cheer':
        return amount / 100;
      case 'superchat':
      case 'donation':
        return amount;
      case 'gift':
        if (unitOf(event) === 'coins') return amount * 0.013;
        if (d.giftCount !== undefined) return 5 * amount;
        return amount;
      case 'raid':
        return 5 + amount / 10;
      default:
        return 0;
    }
  }

  /** Volume for an audio or video element, which throws outside 0..1. */
  function clampVolume(value) {
    return Math.min(1, Math.max(0, number(value)));
  }

  /** ?duration wins when above 0, then the variant, then the dashboard's setting. */
  function secondsFor(urlDuration, variant, setting) {
    if (number(urlDuration) > 0) return number(urlDuration);
    if (number(variant?.seconds) > 0) return number(variant.seconds);
    return number(setting) > 0 ? number(setting) : DEFAULT_SECONDS;
  }

  /** What amount tiers compare against. See ALERT_TYPES in alert-variants.ts. */
  function amountOf(event) {
    var d = event.data || {};
    switch (event.type) {
      case 'cheer':
        return number(d.bits);
      case 'subscribe':
        return number(d.tier) >= 1000 ? number(d.tier) / 1000 : 1;
      case 'subscribe.gift':
        return giftsOf(d);
      case 'subscribe.milestone':
        return number(d.cumulativeMonths || d.memberMonths || d.months);
      case 'superchat':
        return number(d.amountMicros) / 1e6;
      case 'gift':
        if (d.diamondCount !== undefined)
          return number(d.diamondCount) * (number(d.repeatCount) || 1);
        return number(d.giftCount || d.amount);
      case 'donation':
        return number(d.amount);
      case 'raid':
        return number(d.viewers);
      default:
        return 0;
    }
  }

  /** Among enabled variants of the type, the highest tier reached; random within that tier. */
  function pickVariant(variants, event, random = Math.random) {
    var forced = event.data?.variantId;
    if (forced) return (variants || []).find((v) => v.id === forced) || null;
    var amount = amountOf(event);
    var fits = (variants || []).filter(
      (v) =>
        v.enabled &&
        v.eventType === event.type &&
        (!v.unit || v.unit === 'any' || v.unit === unitOf(event)) &&
        amount >= v.minAmount,
    );
    if (fits.length === 0) return null;
    var tier = Math.max(...fits.map((v) => v.minAmount));
    var best = fits.filter((v) => v.minAmount === tier);
    var exact = best.filter((v) => v.unit && v.unit !== 'any');
    if (exact.length > 0) best = exact;
    return best[Math.floor(random() * best.length)];
  }

  function nameOf(event) {
    return String(event.data?.testName || event.source?.displayName || 'Someone').slice(0, 40);
  }

  function messageOf(event) {
    var d = event.data || {};
    return String(d.message || d.comment || d.text || '').slice(0, 300);
  }

  function valuesFor(event) {
    var d = event.data || {};
    var amount = amountOf(event);
    var money =
      d.amountDisplay ||
      (d.currency && d.amount !== undefined ? `${d.amount} ${d.currency}` : '') ||
      (amount ? String(amount) : '');
    return {
      name: nameOf(event),
      amount: String(money).slice(0, 40),
      months: String(d.cumulativeMonths || d.memberMonths || d.months || ''),
      total: String(giftsOf(d)),
      viewers: String(d.viewers || 0),
      message: messageOf(event),
      platform: event.platform === 'internal' ? '' : String(event.platform || ''),
    };
  }

  /** One pass, so a viewer's text containing {name} stays as typed. Unknown names stay too. */
  function render(template, values) {
    return String(template).replace(/\{(\w+)\}/g, (all, key) =>
      Object.hasOwn(values, key) ? values[key] : all,
    );
  }

  function defaultTitle(event) {
    var v = valuesFor(event);
    var d = event.data || {};
    switch (event.type) {
      case 'follow':
        return `${v.name} followed!`;
      case 'subscribe':
        return `${v.name} subscribed!`;
      case 'subscribe.gift':
        return `${v.name} gifted ${v.total} sub(s)!`;
      case 'subscribe.milestone':
        return `${v.name} subscribed for ${v.months || '?'} months!`;
      case 'cheer':
        return `${v.name} cheered ${d.bits || 0} bits!`;
      case 'superchat':
        return `${v.name} sent a Super Chat!`;
      case 'gift':
        return `${v.name} sent a gift!`;
      case 'donation':
        return `${v.name} donated!`;
      case 'raid':
        return `${v.name} raided with ${v.viewers} viewers!`;
      case 'host':
        return `${v.name} is hosting!`;
      default:
        return v.name;
    }
  }

  function userIdOf(event) {
    return event.source?.userId || event.source?.username || null;
  }

  /**
   * `show(event)` puts one alert on screen; the page calls done() when it has gone.
   * A 1000-sub gift bomb must not queue 80 minutes of alerts, hence maxQueue; gift trains from
   * one gifter collapse into one alert.
   *
   * A gift also arrives as one event per recipient (Twitch: subscribe with isGift; YouTube:
   * subscribe.gift with gifterChannelId), before or after the gift itself. Those are held for
   * holdMs and left out when the gift accounts for them.
   */
  function createQueue({ show, maxQueue = 20, coalesceMs = 3000, holdMs = 5000 }) {
    var queue = [];
    var showing = false;
    var current = null;
    var paused = false;
    var blocked = new Set();
    var pendingGifts = new Map(); // userId -> { event, timer }
    var covered = new Map(); // gift key -> { left, until }: recipients still to come
    var held = []; // { key, event, timer }

    function next() {
      if (showing || paused || queue.length === 0) return;
      showing = true;
      current = queue.shift();
      show(current);
    }

    function enqueue(event) {
      var userId = userIdOf(event);
      if (userId && blocked.has(userId)) return;
      if (queue.length >= maxQueue) {
        // make room only for something worth more than the least valuable one waiting
        const lowest = queue.reduce(
          (low, q, i) => (worthOf(q) <= worthOf(queue[low]) ? i : low),
          0,
        );
        if (worthOf(event) <= worthOf(queue[lowest])) {
          console.warn('[alert-box] queue full, dropping alert:', event.type);
          return;
        }
        console.warn('[alert-box] queue full, dropping alert:', queue[lowest].type);
        queue.splice(lowest, 1);
      }
      queue.push(event);
      next();
    }

    /** The gift this event is a recipient of, or the one it announces. */
    function giftKey(event) {
      var d = event.data || {};
      if (event.platform === 'twitch') return `twitch:${d.tier}`;
      if (event.platform !== 'youtube') return null;
      return `youtube:${event.type === 'gift' ? userIdOf(event) : d.gifterChannelId}`;
    }

    function isRecipient(event) {
      var d = event.data || {};
      if (event.type === 'subscribe') return d.isGift === true;
      return event.type === 'subscribe.gift' && Boolean(d.gifterChannelId);
    }

    function cover(event, count) {
      var key = giftKey(event);
      if (!key || event.data?.test) return;
      held = held.filter((h) => {
        if (h.key !== key || count <= 0) return true;
        count--;
        clearTimeout(h.timer);
        return false;
      });
      var old = covered.get(key);
      var left = count + (old && old.until > Date.now() ? old.left : 0);
      covered.set(key, { left, until: Date.now() + 60_000 });
    }

    function recipient(event) {
      var key = giftKey(event);
      var gift = covered.get(key);
      if (gift && gift.left > 0 && gift.until > Date.now()) {
        gift.left--;
        return;
      }
      var entry = { key, event, timer: null };
      entry.timer = setTimeout(() => {
        held = held.filter((h) => h !== entry);
        enqueue(event);
      }, holdMs);
      held.push(entry);
    }

    function gift(event) {
      var gifterId = userIdOf(event);
      cover(event, giftsOf(event.data));
      if (!gifterId || event.data?.test) {
        enqueue(event);
        return;
      }
      var pending = pendingGifts.get(gifterId);
      if (pending) {
        clearTimeout(pending.timer);
        pending.event.data = {
          ...pending.event.data,
          total: giftsOf(pending.event.data) + giftsOf(event.data),
        };
      } else {
        pending = { event: { ...event, data: { ...event.data } }, timer: null };
        pendingGifts.set(gifterId, pending);
      }
      pending.timer = setTimeout(() => {
        pendingGifts.delete(gifterId);
        enqueue(pending.event);
      }, coalesceMs);
    }

    return {
      add(event) {
        if (isRecipient(event)) recipient(event);
        else if (event.type === 'subscribe.gift') gift(event);
        else {
          if (event.type === 'gift' && event.data?.giftCount !== undefined) {
            cover(event, number(event.data.giftCount));
          }
          enqueue(event);
        }
      },
      done() {
        showing = false;
        next();
      },
      pause() {
        paused = true;
      },
      resume() {
        paused = false;
        next();
      },
      clear() {
        queue = [];
        pendingGifts.forEach((p) => {
          clearTimeout(p.timer);
        });
        pendingGifts.clear();
        held.forEach((h) => {
          clearTimeout(h.timer);
        });
        held = [];
      },
      block(userId) {
        blocked.add(userId);
        queue = queue.filter((q) => userIdOf(q) !== userId);
        held = held.filter((h) => userIdOf(h.event) !== userId);
        clearTimeout(pendingGifts.get(userId)?.timer);
        pendingGifts.delete(userId);
      },
      isShowingOf: (userId) => showing && userIdOf(current) === userId,
      unblock(userId) {
        blocked.delete(userId);
      },
      remove(id) {
        queue = queue.filter((q) => q.id !== id);
      },
      isShowing: () => showing,
      size: () => queue.length,
    };
  }

  global.alertLogic = {
    amountOf,
    pickVariant,
    render,
    valuesFor,
    defaultTitle,
    messageOf,
    createQueue,
    unitOf,
    clampVolume,
    secondsFor,
    DEFAULT_SECONDS,
  };
})(globalThis);
