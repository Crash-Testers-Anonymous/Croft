/**
 * Fires a "hi" banner with the chatter's display name the first time someone chats this stream
 * session, across every connected platform (Twitch/YouTube/TikTok all feed the same overlay) —
 * see packages/core/src/first-time-chatters.ts for how `event.data.isFirstTimeChatter` is
 * computed and reset. This overlay listens to chat.message/chat.command (see registry.ts's
 * BUILTIN_EVENT_TYPES['first-time-chatter']) and only reacts when that flag is true; every other
 * chat event on the wire is silently ignored.
 *
 * Customizable without editing this file — append to the Browser Source URL:
 *   ?duration=8       how long the banner stays up, in seconds (default 5)
 *   ?bg=1a1a2e        card background color, hex without '#' (default a dark translucent card)
 *   ?text=ffcc00      text color, hex without '#' (default white)
 * Combine with '&', e.g. /overlays/first-time-chatter?duration=8&bg=1a1a2e&text=ffcc00
 */
(() => {
  var params = new URLSearchParams(location.search);

  var VISIBLE_MS =
    Number(params.get('duration')) > 0 ? Number(params.get('duration')) * 1000 : 5000;
  var MAX_QUEUE = 20; // a sudden wave of new chatters (raid landing) shouldn't queue up forever

  // Applies ?bg=/?text= as CSS custom properties — see style.css's --ftc-bg/--ftc-text, which
  // everything else in this stylesheet reads from rather than a hardcoded color. Same pattern as
  // alert-box's own applyQueryCustomization. A bad/missing hex just leaves the stylesheet's own
  // default in place (setProperty is skipped).
  var HEX_COLOR_RE = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/;
  ['bg', 'text'].forEach((key) => {
    var value = params.get(key);
    if (value && HEX_COLOR_RE.test(value)) {
      document.documentElement.style.setProperty(`--ftc-${key}`, `#${value}`);
    }
  });

  var queue = [];
  var showing = false;

  function nameFor(event) {
    return event.source?.displayName || 'Someone';
  }

  function enqueue(event) {
    if (queue.length >= MAX_QUEUE) {
      console.warn('[first-time-chatter] queue full, dropping banner for', nameFor(event));
      return;
    }
    queue.push(event);
    showNext();
  }

  function hideBox() {
    var box = document.getElementById('ftc-box');
    box.classList.remove('visible');
    setTimeout(() => {
      box.classList.add('hidden');
      showing = false;
      showNext();
    }, 300);
  }

  function showNext() {
    if (showing || queue.length === 0) return;
    showing = true;
    var event = queue.shift();

    var box = document.getElementById('ftc-box');
    document.getElementById('ftc-title').textContent = nameFor(event);

    box.classList.remove('hidden');
    requestAnimationFrame(() => {
      box.classList.add('visible');
    });

    setTimeout(hideBox, VISIBLE_MS);
  }

  streamtool.on('chat.message', (event) => {
    if (event.data?.isFirstTimeChatter) enqueue(event);
  });
  streamtool.on('chat.command', (event) => {
    if (event.data?.isFirstTimeChatter) enqueue(event);
  });
})();
