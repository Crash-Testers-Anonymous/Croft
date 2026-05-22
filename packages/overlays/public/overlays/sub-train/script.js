/**
 * Twitch drives this from real EventSub hype train events (hypetrain.begin/
 * progress/end/cooldown). Every other platform has no native hype-train
 * concept, so subscribe/subscribe.gift events there feed a locally-tracked
 * meter that decays over time instead — same visual, different data source.
 */
(() => {
  var el = document.getElementById('sub-train');
  var barFill = document.getElementById('bar-fill');
  var label = document.getElementById('label');
  var levelEl = document.getElementById('level');
  var contributorsEl = document.getElementById('contributors');

  var hideTimer = null;
  function show() {
    clearTimeout(hideTimer);
    el.classList.remove('hidden');
    requestAnimationFrame(() => {
      el.classList.add('visible');
    });
  }
  function scheduleHide(ms) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      el.classList.remove('visible');
    }, ms);
  }

  function renderTwitch(percent, levelText, contributorsText) {
    barFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    label.textContent = 'Hype Train';
    levelEl.textContent = levelText || '';
    contributorsEl.textContent = contributorsText || '';
  }

  streamtool.on('hypetrain.begin', (event) => {
    show();
    var d = event.data;
    renderTwitch(
      ((d.progress || 0) / (d.goal || 1)) * 100,
      `Level ${d.level}`,
      topContributorsText(d),
    );
  });

  streamtool.on('hypetrain.progress', (event) => {
    show();
    var d = event.data;
    renderTwitch(
      ((d.progress || 0) / (d.goal || 1)) * 100,
      `Level ${d.level}`,
      topContributorsText(d),
    );
  });

  streamtool.on('hypetrain.end', (event) => {
    var d = event.data;
    renderTwitch(100, `Level ${d.level} complete!`, topContributorsText(d));
    scheduleHide(8000);
  });

  streamtool.on('hypetrain.cooldown', () => {
    scheduleHide(0);
  });

  function topContributorsText(d) {
    var top = d.topContributors || [];
    if (!top.length) return '';
    return (
      'Top: ' +
      top
        .slice(0, 3)
        .map((c) => `${c.userName || c.userDisplayName || '?'} (${c.total || 0})`)
        .join(', ')
    );
  }

  // --- Non-twitch fallback: locally-tracked decaying meter ---

  var GOAL = 10; // "sub units" to fill the bar once
  var HOLD_MS = 10000; // stay at peak this long after the last contribution
  var DECAY_MS = 60000; // then linearly decay to 0 over this long
  var meter = { value: 0, lastUpdateAt: 0 };
  var decayHandle = null;

  function bumpMeter(amount) {
    meter.value = Math.min(GOAL * 2, meter.value + amount);
    meter.lastUpdateAt = Date.now();
    show();
    label.textContent = 'Hype!';
    levelEl.textContent = '';
    contributorsEl.textContent = '';
    renderMeter();
    if (!decayHandle) decayHandle = setInterval(tickDecay, 250);
  }

  function renderMeter() {
    barFill.style.width = `${Math.max(0, Math.min(100, (meter.value / GOAL) * 100))}%`;
  }

  function tickDecay() {
    var elapsed = Date.now() - meter.lastUpdateAt;
    if (elapsed > HOLD_MS) {
      const decayElapsed = elapsed - HOLD_MS;
      const decayFraction = Math.min(1, decayElapsed / DECAY_MS);
      meter.value = Math.max(0, meter.value - meter.value * (0.25 * decayFraction));
      renderMeter();
      if (meter.value <= 0.01) {
        meter.value = 0;
        scheduleHide(500);
        clearInterval(decayHandle);
        decayHandle = null;
      }
    }
  }

  streamtool.on('subscribe', (event) => {
    if (event.platform === 'twitch') return;
    bumpMeter(1);
  });

  streamtool.on('subscribe.gift', (event) => {
    if (event.platform === 'twitch') return;
    bumpMeter(Number(event.data.total || event.data.giftCount || 1));
  });
})();
