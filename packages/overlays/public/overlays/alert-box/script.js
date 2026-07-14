/**
 * Mod/streamer controls (pause/resume/stop/clear/block/remove) are driven
 * over the overlay.trigger command channel — e.g. a chat command mapped to
 * an action step that calls `overlay.trigger` with
 * { overlay: 'alert-box', type: 'alert.pause' }. This overlay only reacts
 * to them; deciding who's allowed to fire one is the action/trigger's
 * cooldown+user-level gate (packages/core), not this file's job.
 *
 * Recognized control event types:
 *   alert.pause / alert.resume   — hold the queue without dropping it
 *   alert.stop                   — dismiss whatever's showing right now
 *   alert.clear                  — drop the entire queue
 *   alert.block_user / alert.unblock_user — data: { userId } — silently
 *     drop (past-queued and future) alerts from that user
 *   alert.remove                 — data: { id } — drop one queued alert by StreamEvent id
 *
 * Customizable without editing this file — append to the Browser Source URL:
 *   ?duration=8       how long an alert stays up, in seconds (default 5)
 *   ?bg=1a1a2e        card background color, hex without '#' (default a dark translucent card)
 *   ?text=ffcc00      text color, hex without '#' (default white)
 * Combine with '&', e.g. /overlays/alert-box?duration=8&bg=1a1a2e&text=ffcc00
 */
(() => {
  var params = new URLSearchParams(location.search);

  var VISIBLE_MS =
    Number(params.get('duration')) > 0 ? Number(params.get('duration')) * 1000 : 5000;
  var MAX_QUEUE = 20; // a 1000-sub gift bomb shouldn't queue up 80+ minutes of alerts
  var GIFT_COALESCE_MS = 3000; // bursty gift-sub trains from one gifter collapse into one alert

  // Applies ?bg=/?text= as CSS custom properties — see style.css's --alert-bg/--alert-text,
  // which everything else in this stylesheet reads from rather than a hardcoded color. A bad/
  // missing hex just leaves the stylesheet's own default in place (setProperty is skipped).
  var HEX_COLOR_RE = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/;
  ['bg', 'text'].forEach((key) => {
    var value = params.get(key);
    if (value && HEX_COLOR_RE.test(value)) {
      document.documentElement.style.setProperty(`--alert-${key}`, `#${value}`);
    }
  });

  var queue = [];
  var showing = false;
  var paused = false;
  var blockedUserIds = new Set();
  var pendingGiftsByGifter = new Map(); // userId -> { event, timer }
  var dismissTimer = null;
  var hideTimer = null;

  var ICONS = {
    follow: '💜',
    subscribe: '⭐',
    'subscribe.gift': '🎁',
    'subscribe.milestone': '🏆',
    cheer: '💎',
    superchat: '💰',
    gift: '🎁',
    donation: '💸',
    raid: '⚔️',
    host: '📺',
  };

  function titleFor(event) {
    var name = event.source?.displayName ? event.source.displayName : 'Someone';
    switch (event.type) {
      case 'follow':
        return `${name} followed!`;
      case 'subscribe':
        return `${name} subscribed!`;
      case 'subscribe.gift':
        return `${name} gifted ${event.data.total || 1} sub(s)!`;
      case 'subscribe.milestone':
        return `${name} subscribed for ${event.data.cumulativeMonths || '?'} months!`;
      case 'cheer':
        return `${name} cheered ${event.data.bits || 0} bits!`;
      case 'superchat':
        return `${name} sent a Super Chat!`;
      case 'gift':
        return `${name} sent a gift!`;
      case 'donation':
        return `${name} donated!`;
      case 'raid':
        return `${name} raided with ${event.data.viewers || 0} viewers!`;
      case 'host':
        return `${name} is hosting!`;
      default:
        return name;
    }
  }

  function messageFor(event) {
    return event.data.message || event.data.comment || event.data.text || '';
  }

  function sourceUserId(event) {
    return (event.source && (event.source.userId || event.source.username)) || null;
  }

  function enqueue(event) {
    var userId = sourceUserId(event);
    if (userId && blockedUserIds.has(userId)) return; // blocked — drop silently
    if (queue.length >= MAX_QUEUE) {
      console.warn('[alert-box] queue full, dropping alert:', event.type);
      return;
    }
    queue.push(event);
    showNext();
  }

  function flushGiftCoalesce(gifterId) {
    var pending = pendingGiftsByGifter.get(gifterId);
    if (!pending) return;
    pendingGiftsByGifter.delete(gifterId);
    enqueue(pending.event);
  }

  /** Merges rapid-fire subscribe.gift events from the same gifter into one alert instead of
   * queueing a separate alert per sub in a gift-sub train. */
  function handleGiftEvent(event) {
    var gifterId = sourceUserId(event);
    if (!gifterId) {
      enqueue(event);
      return;
    }
    var pending = pendingGiftsByGifter.get(gifterId);
    if (pending) {
      clearTimeout(pending.timer);
      pending.event.data = {
        ...pending.event.data,
        total: Number(pending.event.data.total || 1) + Number(event.data.total || 1),
      };
    } else {
      pending = { event: { ...event, data: { ...event.data } }, timer: null };
      pendingGiftsByGifter.set(gifterId, pending);
    }
    pending.timer = setTimeout(() => flushGiftCoalesce(gifterId), GIFT_COALESCE_MS);
  }

  function hideBox() {
    var box = document.getElementById('alert-box');
    box.classList.remove('visible');
    hideTimer = setTimeout(() => {
      box.classList.add('hidden');
      showing = false;
      showNext();
    }, 300);
  }

  function showNext() {
    if (showing || paused || queue.length === 0) return;
    showing = true;
    var event = queue.shift();

    var box = document.getElementById('alert-box');
    document.getElementById('alert-icon').textContent = ICONS[event.type] || '🎉';
    document.getElementById('alert-title').textContent = titleFor(event);
    document.getElementById('alert-message').textContent = messageFor(event);

    box.classList.remove('hidden');
    requestAnimationFrame(() => {
      box.classList.add('visible');
    });

    dismissTimer = setTimeout(hideBox, VISIBLE_MS);
  }

  streamtool.on('*', (event) => {
    if (event.type === 'subscribe.gift') {
      handleGiftEvent(event);
    } else if (!event.type.startsWith('alert.')) {
      enqueue(event);
    }
  });

  streamtool.on('alert.pause', () => {
    paused = true;
  });

  streamtool.on('alert.resume', () => {
    paused = false;
    showNext();
  });

  streamtool.on('alert.stop', () => {
    if (!showing) return;
    clearTimeout(dismissTimer);
    clearTimeout(hideTimer);
    hideBox();
  });

  streamtool.on('alert.clear', () => {
    queue = [];
    pendingGiftsByGifter.forEach((pending) => {
      clearTimeout(pending.timer);
    });
    pendingGiftsByGifter.clear();
  });

  streamtool.on('alert.block_user', (event) => {
    var userId = event.data?.userId;
    if (!userId) return;
    blockedUserIds.add(userId);
    queue = queue.filter((queued) => sourceUserId(queued) !== userId);
  });

  streamtool.on('alert.unblock_user', (event) => {
    var userId = event.data?.userId;
    if (userId) blockedUserIds.delete(userId);
  });

  streamtool.on('alert.remove', (event) => {
    var id = event.data?.id;
    if (id) queue = queue.filter((queued) => queued.id !== id);
  });
})();
