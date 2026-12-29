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
 * Sounds, pictures, texts and amount tiers are set on the dashboard's Alerts page. The URL may
 * override the overlay's own settings: ?duration=8 (seconds), ?volume=50, ?bg=1a1a2e, ?text=ffcc00
 */
(() => {
  var params = new URLSearchParams(location.search);
  var logic = window.alertLogic;
  var HEX_COLOR_RE = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/;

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

  var settings = {
    duration: logic.DEFAULT_SECONDS,
    volume: 80,
    variants: [],
  };
  var dismissTimer = null;
  var hideTimer = null;
  var stopSound = () => {};

  function setColour(key, value) {
    document.documentElement.style.setProperty(`--alert-${key}`, value);
  }

  function urlColour(key) {
    var value = params.get(key);
    return value && HEX_COLOR_RE.test(value) ? `#${value}` : null;
  }

  ['bg', 'text'].forEach((key) => {
    if (urlColour(key)) setColour(key, urlColour(key));
  });

  streamtool.settings((s) => {
    settings = s;
    setColour('text', urlColour('text') || s.text);
    var alpha = Math.round((s.bgOpacity / 100) * 255)
      .toString(16)
      .padStart(2, '0');
    setColour('bg', urlColour('bg') || `${s.bg}${alpha}`);
  });

  function playSound(variant) {
    var volume = logic.clampVolume((variant.volume / 100) * (settings.volume / 100));
    if (volume <= 0) return () => {};
    if (variant.soundFile) {
      const audio = new Audio(variant.soundFile);
      audio.volume = volume;
      audio.play().catch((err) => console.warn('[alert-box] could not play sound', err));
      return () => {
        audio.pause();
        audio.removeAttribute('src');
      };
    }
    return window.alertSounds.play(variant.sound, volume);
  }

  function setMedia(event, variant) {
    var icon = document.getElementById('alert-icon');
    var media = document.getElementById('alert-media');
    media.replaceChildren();
    var el = null;
    if (variant?.video) {
      el = document.createElement('video');
      el.src = variant.video;
      el.autoplay = true;
      el.loop = true;
      el.volume = logic.clampVolume((variant.volume / 100) * (settings.volume / 100));
    } else if (variant?.image) {
      el = document.createElement('img');
      el.src = variant.image;
      el.alt = '';
    }
    if (el) {
      media.appendChild(el);
      el.play?.().catch((err) => console.warn('[alert-box] could not play video', err));
    }
    icon.textContent = el ? '' : ICONS[event.type] || '🎉';
  }

  function dismissAfter(seconds) {
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(hideBox, seconds * 1000);
  }

  function draw(event, variant) {
    var values = logic.valuesFor(event);
    var box = document.getElementById('alert-box');
    box.dataset.style = variant?.style || 'classic';
    box.dataset.layout = variant?.layout || 'side';
    box.dataset.animation = variant?.animation || 'pop';
    box.style.setProperty('--alert-accent', variant?.colour || streamtool.theme.primary);
    setMedia(event, variant);
    document.getElementById('alert-title').textContent = variant?.title
      ? logic.render(variant.title, values)
      : logic.defaultTitle(event);
    document.getElementById('alert-message').textContent = variant
      ? logic.render(variant.message, values)
      : values.message;

    box.classList.remove('hidden');
    requestAnimationFrame(() => {
      box.classList.add('visible');
    });
    if (variant) stopSound = playSound(variant);
  }

  function show(event) {
    // The timer comes first: whatever fails below, the alert goes and the queue moves on.
    dismissAfter(logic.DEFAULT_SECONDS);
    stopSound = () => {};
    try {
      const variant = logic.pickVariant(settings.variants, event);
      dismissAfter(logic.secondsFor(params.get('duration'), variant, settings.duration));
      draw(event, variant);
    } catch (err) {
      console.error('[alert-box] could not show an alert', err);
    }
  }

  var queue = logic.createQueue({ show });

  function hideBox() {
    var box = document.getElementById('alert-box');
    box.classList.remove('visible');
    hideTimer = setTimeout(() => {
      box.classList.add('hidden');
      try {
        stopSound();
      } catch (err) {
        console.warn('[alert-box] could not stop the sound', err);
      }
      document.getElementById('alert-media').replaceChildren();
      queue.done();
    }, 300);
  }

  streamtool.on('*', (event) => {
    if (!event.type.startsWith('alert.')) queue.add(event);
  });
  streamtool.on('alert.pause', () => queue.pause());
  streamtool.on('alert.resume', () => queue.resume());
  function stop() {
    if (!queue.isShowing()) return;
    clearTimeout(dismissTimer);
    clearTimeout(hideTimer);
    hideBox();
  }
  streamtool.on('alert.stop', stop);
  streamtool.on('alert.clear', () => queue.clear());
  streamtool.on('alert.block_user', (event) => {
    if (!event.data?.userId) return;
    queue.block(event.data.userId);
    if (event.data.current && queue.isShowingOf(event.data.userId)) stop();
  });
  streamtool.on('alert.unblock_user', (event) => {
    if (event.data?.userId) queue.unblock(event.data.userId);
  });
  streamtool.on('alert.remove', (event) => {
    if (event.data?.id) queue.remove(event.data.id);
  });
})();
