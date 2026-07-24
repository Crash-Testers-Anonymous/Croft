/**
 * End-credits overlay (Tier 3 D6) — SogeBot-parity scrolling roll: an all-time points leaderboard
 * PLUS a per-session recap (top chatters this stream, recent subs/gifts/cheers/donations/follows
 * this stream). Modeled directly on sogeBot's own credits overlay
 * (github.com/sogebot/sogeBot/blob/master/src/overlays/credits.ts) per the design decision this
 * was built from — same three-section shape (streamer/game/title header implied by the dashboard
 * context rather than duplicated here, points leaderboard, session event feed), adapted to this
 * repo's existing data model (loyalty_points/chat_messages/events) instead of sogeBot's EventList
 * entity.
 *
 * Pure pull, no WS — fetches one snapshot from /overlays/credits/snapshot on load and renders the
 * whole roll client-side; there's no live-update requirement for a credits roll (it's meant to
 * play once at stream end, not update mid-broadcast).
 *
 * Customizable without editing this file — append to the Browser Source URL:
 *   ?speed=60         scroll speed in pixels/second (default: server-configured scrollSpeedPxPerSec,
 *                     itself defaulting to 40 — see credits.ts/creditsConfig; a URL override lets a
 *                     streamer tweak per-scene speed without touching the dashboard-wide setting)
 */
(() => {
  var params = new URLSearchParams(location.search);
  var speedOverride = Number(params.get('speed'));

  var rollEl = document.getElementById('roll');

  function fmtEventLine(ev) {
    var data = ev.data || {};
    switch (ev.type) {
      case 'subscribe':
        return {
          name: ev.username,
          meta:
            'subscribed' +
            (data.tier
              ? ' (Tier ' +
                String(data.tier).replace('1000', '1').replace('2000', '2').replace('3000', '3') +
                ')'
              : ''),
        };
      case 'subscribe.gift':
        return {
          name: ev.username,
          meta: `gifted a sub${data.recipientUsername ? ` to ${data.recipientUsername}` : ''}`,
        };
      case 'subscribe.milestone':
        return {
          name: ev.username,
          meta: `${data.cumulativeMonths ? `${data.cumulativeMonths}-month ` : ''}resub`,
        };
      case 'cheer':
        return { name: ev.username, meta: data.bits ? `${data.bits} bits` : 'cheered' };
      case 'superchat':
        return {
          name: ev.username,
          meta: (data.amount ? `${data.amount} ${data.currency || ''}` : 'superchat').trim(),
        };
      case 'gift':
        return { name: ev.username, meta: 'sent a gift' };
      case 'donation':
        return {
          name: ev.username,
          meta: (data.amount ? `${data.amount} ${data.currency || ''}` : 'donated').trim(),
        };
      case 'raid':
        return {
          name: ev.username,
          meta: `raided with ${data.viewerCount || data.count || '?'} viewers`,
        };
      case 'follow':
        return { name: ev.username, meta: 'followed' };
      default:
        return { name: ev.username, meta: ev.type };
    }
  }

  function section(title, rows) {
    var el = document.createElement('div');
    var empty, value, meta;
    el.className = 'credits-section';
    var h = document.createElement('h2');
    h.textContent = title;
    el.appendChild(h);
    if (rows.length === 0) {
      empty = document.createElement('div');
      empty.className = 'credits-empty';
      empty.textContent = 'Nothing to show yet.';
      el.appendChild(empty);
      return el;
    }
    rows.forEach((row) => {
      var line = document.createElement('div');
      line.className = 'credits-row';
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = row.name;
      line.appendChild(name);
      if (row.value !== undefined) {
        value = document.createElement('span');
        value.className = 'value';
        value.textContent = row.value;
        line.appendChild(value);
      }
      if (row.meta) {
        meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = row.meta;
        line.appendChild(meta);
      }
      el.appendChild(line);
    });
    return el;
  }

  function render(snapshot) {
    rollEl.innerHTML = '';

    rollEl.appendChild(
      section(
        'All-Time Top Points',
        (snapshot.topPoints || []).map((p) => ({
          name: p.username,
          value: p.balance,
          meta: `(${p.platform})`,
        })),
      ),
    );

    rollEl.appendChild(
      section(
        'Top Chatters This Stream',
        (snapshot.topChatters || []).map((c) => ({
          name: c.username,
          value: `${c.messageCount} msgs`,
        })),
      ),
    );

    rollEl.appendChild(
      section(
        'Thanks For The Support',
        (snapshot.recentSupporters || []).map((ev) => {
          var line = fmtEventLine(ev);
          return { name: line.name, meta: line.meta };
        }),
      ),
    );

    startScroll(snapshot.config);
  }

  var rafId = null;

  function startScroll(config) {
    if (rafId) cancelAnimationFrame(rafId);
    var pxPerSec =
      Number.isFinite(speedOverride) && speedOverride > 0
        ? speedOverride
        : config?.scrollSpeedPxPerSec || 40;
    var startTime = null;
    var viewportHeight = window.innerHeight;

    function step(timestamp) {
      if (startTime === null) startTime = timestamp;
      var elapsedSec = (timestamp - startTime) / 1000;
      var offset = viewportHeight - elapsedSec * pxPerSec;
      rollEl.style.top = `${offset}px`;
      var contentHeight = rollEl.offsetHeight;
      // Once the roll has fully scrolled past the top of the viewport, loop back to the start
      // rather than stopping dead — a credits roll left running during an extended BRB/outro
      // should keep cycling, not freeze on a blank screen.
      if (offset + contentHeight < 0) {
        startTime = timestamp;
      }
      rafId = requestAnimationFrame(step);
    }
    rafId = requestAnimationFrame(step);
  }

  function loadSnapshot() {
    fetch('/overlays/credits/snapshot')
      .then((res) => (res.ok ? res.json() : null))
      .then((snapshot) => {
        if (snapshot) render(snapshot);
      })
      .catch(() => {});
  }

  streamtool.ready(loadSnapshot);
})();
