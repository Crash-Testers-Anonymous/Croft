/**
 * The alert box's rules without the page: amounts, which variant to show, text templates and the
 * queue (limit, gift merging, pause, clear, blocked users). Loaded before script.js; unit tested.
 */
((global) => {
  function number(value) {
    var n = Number(value);
    return Number.isFinite(n) ? n : 0;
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
        return number(d.total) || 1;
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
      (v) => v.enabled && v.eventType === event.type && amount >= v.minAmount,
    );
    if (fits.length === 0) return null;
    var tier = Math.max(...fits.map((v) => v.minAmount));
    var best = fits.filter((v) => v.minAmount === tier);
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
      total: String(d.total || d.giftCount || 1),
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
   */
  function createQueue({ show, maxQueue = 20, coalesceMs = 3000 }) {
    var queue = [];
    var showing = false;
    var paused = false;
    var blocked = new Set();
    var pendingGifts = new Map(); // userId -> { event, timer }

    function next() {
      if (showing || paused || queue.length === 0) return;
      showing = true;
      show(queue.shift());
    }

    function enqueue(event) {
      var userId = userIdOf(event);
      if (userId && blocked.has(userId)) return;
      if (queue.length >= maxQueue) {
        console.warn('[alert-box] queue full, dropping alert:', event.type);
        return;
      }
      queue.push(event);
      next();
    }

    function gift(event) {
      var gifterId = userIdOf(event);
      if (!gifterId || event.data?.test) {
        enqueue(event);
        return;
      }
      var pending = pendingGifts.get(gifterId);
      if (pending) {
        clearTimeout(pending.timer);
        pending.event.data = {
          ...pending.event.data,
          total: Number(pending.event.data.total || 1) + Number(event.data.total || 1),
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
        if (event.type === 'subscribe.gift') gift(event);
        else enqueue(event);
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
      },
      block(userId) {
        blocked.add(userId);
        queue = queue.filter((q) => userIdOf(q) !== userId);
      },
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
  };
})(globalThis);
