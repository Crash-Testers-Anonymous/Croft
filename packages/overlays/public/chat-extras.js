/**
 * chat-extras.js — shared by chat-box and chat-box-horizontal: themes, the streamer's own badges,
 * Twitch pronouns, and taking deleted or timed-out messages off screen at once.
 *
 * All viewer and streamer text is set with textContent; badge symbols are built as SVG elements.
 */
((global) => {
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var SYMBOLS = {
    star: 'M12 2l3 6.6 7 .8-5.2 4.8 1.4 7-6.2-3.6-6.2 3.6 1.4-7L2 9.4l7-.8z',
    crown: 'M3 19h18l1-12-5.5 4L12 4l-4.5 7L2 7z',
    heart: 'M12 21S3 15 3 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 9 2.8C21 15 12 21 12 21z',
    trophy: 'M7 3h10v2h4v3c0 3-2 5-5 5l-3 3v2h3v3H8v-3h3v-2l-3-3c-3 0-5-2-5-5V5h4z',
    flame: 'M13 2s1 4-2 7-5 4-5 8a6 6 0 0 0 12 1c1-4-2-6-2-6s0 2-2 2c1-5-1-12-1-12z',
    gem: 'M6 3h12l4 6-10 12L2 9z',
  };
  var container = document.getElementById('messages');
  var search = global.location.search;
  var params = new URLSearchParams(search);
  var settings = { pronouns: false, badges: true };
  var grants = new Map(); // "platform:username" -> [badge]

  function loadBadges() {
    fetch(`/overlays/chat/badges${search}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!body) return;
        const next = new Map();
        body.grants.forEach((g) => {
          const key = `${g.platform}:${g.username}`;
          next.set(key, (next.get(key) || []).concat(g));
        });
        grants = next;
      })
      .catch(() => {});
  }

  function badgeNode(badge) {
    var el = document.createElement('span');
    el.className = 'own-badge';
    el.title = badge.name;
    if (badge.image) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = `/overlays/assets/files/${encodeURIComponent(badge.image)}`;
      el.appendChild(img);
      return el;
    }
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', SYMBOLS[badge.symbol] || SYMBOLS.star);
    path.setAttribute(
      'fill',
      /^#[0-9a-fA-F]{6}$/.test(badge.colour) ? badge.colour : streamtool.theme.primary,
    );
    svg.appendChild(path);
    el.appendChild(svg);
    return el;
  }

  /** Call while building a message, before it is added to the page. */
  function decorate(el, nameEl, event) {
    var source = event.source || {};
    el.dataset.platform = event.platform;
    el.dataset.userId = source.userId || '';
    el.dataset.messageId = event.data?.messageId || '';
    var username = String(source.username || '').toLowerCase();

    if (settings.badges) {
      (grants.get(`${event.platform}:${username}`) || []).forEach((badge) => {
        nameEl.parentNode.insertBefore(badgeNode(badge), nameEl);
      });
    }

    if (settings.pronouns && event.platform === 'twitch' && username) {
      const url = `/overlays/pronouns/${encodeURIComponent(username)}${search}`;
      fetch(url)
        .then((res) => (res.ok ? res.json() : null))
        .then((body) => {
          if (!body?.pronouns) return;
          const tag = document.createElement('span');
          tag.className = 'pronouns';
          tag.textContent = body.pronouns;
          nameEl.parentNode.insertBefore(tag, nameEl);
        })
        .catch(() => {});
    }
  }

  function remove(event) {
    var data = event.data || {};
    var messageId = data.messageId || data.deletedMessageId;
    Array.from(container.children).forEach((el) => {
      if (el.dataset.platform !== event.platform) return;
      var gone =
        event.type === 'chat.clear' ||
        (event.type === 'message.delete'
          ? !!messageId && el.dataset.messageId === messageId
          : !!event.source?.userId && el.dataset.userId === event.source.userId);
      if (gone) el.remove();
    });
  }

  ['message.delete', 'ban', 'timeout', 'chat.clear'].forEach((type) => {
    streamtool.on(type, remove);
  });
  streamtool.on('badges.update', loadBadges);
  // Settings arrive on every (re)connect, which is also when badges may have changed.
  streamtool.settings((s) => {
    settings = s;
    document.body.dataset.theme = s.theme || 'classic';
    loadBadges();
  });
  // Lets a preview or a second Browser Source pick its look with ?theme= before settings load.
  document.body.dataset.theme = params.get('theme') || 'classic';

  global.chatExtras = { decorate: decorate };
})(window);
