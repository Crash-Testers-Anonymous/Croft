(() => {
  var MAX_VISIBLE = 40;
  var DEFAULT_FADE_AFTER_MS = 25000;
  var container = document.getElementById('messages');
  var params = new URLSearchParams(window.location.search);

  // ?channel=<twitchLogin> and/or ?twitchUserId=<id> feed emotes.js's third-party emote lookup
  // (7TV + BTTV keyed by numeric id, FFZ keyed by login) — see emotes.js's own doc comment for
  // why this overlay fetches these directly client-side rather than through a server-side proxy.
  // Both are optional and independent: a streamer only running YouTube/TikTok can simply omit
  // both and this overlay behaves exactly as it did before D8 (native Twitch emotes still work
  // via renderTwitchText below, since those ride along on the StreamEvent itself, not a fetch).
  var thirdPartyEmotesPromise = window.streamtoolEmotes
    ? window.streamtoolEmotes.load({
        channelLogin: params.get('channel'),
        twitchUserId: params.get('twitchUserId'),
      })
    : Promise.resolve({});
  var thirdPartyEmoteMap = {};
  thirdPartyEmotesPromise.then((map) => {
    thirdPartyEmoteMap = map || {};
  });

  // Small colored-dot + letter badge per platform — deliberately plain (matches this overlay's
  // existing "functional, not heavily designed" look) rather than pulling in real brand SVGs,
  // which would need per-platform licensing/attribution consideration this overlay doesn't
  // otherwise carry. Falls back to a generic gray "?" badge for any platform not in this map
  // instead of silently omitting the badge, so an unrecognized/future platform value still gets
  // *a* visible marker rather than looking like the badge broke.
  var PLATFORM_BADGES = {
    twitch: { letter: 'T', className: 'badge-twitch' },
    youtube: { letter: 'Y', className: 'badge-youtube' },
    tiktok: { letter: 'K', className: 'badge-tiktok' },
  };

  function platformBadge(platform) {
    var info = PLATFORM_BADGES[platform] || { letter: '?', className: 'badge-unknown' };
    var badge = document.createElement('span');
    badge.className = `platform-badge ${info.className}`;
    badge.textContent = info.letter;
    badge.title = platform || 'unknown';
    return badge;
  }

  // ?platforms=twitch,youtube filters which platform(s) this particular Browser Source shows —
  // absent/empty means "all" (the historical default). Lets one overlay cover every case (an
  // all-chat view, one Browser Source per platform, or any custom combo) instead of needing
  // separate overlay definitions per platform: add multiple Browser Sources in OBS, each
  // pointed at /overlays/chat-box with a different ?platforms= value.
  var platformFilter = (() => {
    var raw = params.get('platforms');
    if (!raw) return null;
    var list = raw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    return list.length > 0 ? list : null;
  })();

  // ?fade=<seconds> overrides how long a message stays before it fades out — same "one
  // configurable overlay, multiple Browser Sources" idea as ?platforms= above. 0 (or any
  // non-positive/non-numeric value) disables fading entirely: messages then stay until pushed
  // out by MAX_VISIBLE instead of timing out on their own.
  var FADE_AFTER_MS = (() => {
    var raw = params.get('fade');
    if (raw === null) return DEFAULT_FADE_AFTER_MS;
    var seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  })();

  function isSafeImageUrl(url) {
    try {
      const parsed = new URL(url, window.location.href);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_err) {
      return false;
    }
  }

  /** Twitch chat carries { [emoteId]: ["start-end", ...] } offsets into the raw text.
   * Returns an array of DOM nodes (text + <img>) — never a string — so an emoteId or
   * avatarUrl containing markup can't reach innerHTML. */
  function renderTwitchText(text, emoteOffsets) {
    var ranges = [];
    Object.keys(emoteOffsets || {}).forEach((emoteId) => {
      (emoteOffsets[emoteId] || []).forEach((range) => {
        var parts = String(range).split('-');
        var start = Number(parts[0]);
        var end = Number(parts[1]);
        if (!Number.isNaN(start) && !Number.isNaN(end) && /^[a-zA-Z0-9_-]+$/.test(emoteId)) {
          ranges.push({ start: start, end: end, emoteId: emoteId });
        }
      });
    });
    if (ranges.length === 0) return [document.createTextNode(text)];

    ranges.sort((a, b) => a.start - b.start);

    var nodes = [];
    var cursor = 0;
    ranges.forEach((r) => {
      if (r.start < cursor) return; // overlapping/out-of-order, skip defensively
      nodes.push(document.createTextNode(text.slice(cursor, r.start)));
      var img = document.createElement('img');
      img.className = 'emote';
      img.alt = '';
      img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${r.emoteId}/default/dark/3.0`;
      nodes.push(img);
      cursor = r.end + 1;
    });
    nodes.push(document.createTextNode(text.slice(cursor)));
    return nodes;
  }

  /** Expands any plain-text DOM nodes in `nodes` for 7TV/BTTV/FFZ emote codes, leaving
   * non-text nodes (Twitch's own native emote <img>s from renderTwitchText) untouched. Kept as a
   * separate pass over renderTwitchText's output — rather than teaching renderTwitchText itself
   * about third-party emotes — so Twitch's own emote-offset ranges (which are byte offsets into
   * the ORIGINAL text) never have to account for a third-party <img> having already been spliced
   * in partway through the string. */
  function applyThirdPartyEmotes(nodes) {
    if (!window.streamtoolEmotes || Object.keys(thirdPartyEmoteMap).length === 0) return nodes;
    var out = [];
    nodes.forEach((node) => {
      if (node.nodeType !== Node.TEXT_NODE) {
        out.push(node);
        return;
      }
      window.streamtoolEmotes.render(node.textContent, thirdPartyEmoteMap).forEach((n) => {
        out.push(n);
      });
    });
    return out;
  }

  /** Always returns an array of DOM nodes. */
  function messageNodes(event) {
    if (event.type === 'chat.command') {
      const commandText = `!${event.data.command || ''} ${(event.data.args || []).join(' ')}`;
      return applyThirdPartyEmotes([document.createTextNode(commandText)]);
    }
    var text = event.data.text || event.data.message || '';
    if (event.platform === 'twitch' && event.data.emoteOffsets) {
      return applyThirdPartyEmotes(renderTwitchText(text, event.data.emoteOffsets));
    }
    return applyThirdPartyEmotes([document.createTextNode(text)]);
  }

  function addMessage(event) {
    if (platformFilter && platformFilter.indexOf(event.platform) === -1) return;

    var name = event.source?.displayName || 'unknown';
    var el = document.createElement('div');
    el.className = 'message';

    el.appendChild(platformBadge(event.platform));

    if (event.source?.avatarUrl && isSafeImageUrl(event.source.avatarUrl)) {
      const avatar = document.createElement('img');
      avatar.className = 'avatar';
      avatar.alt = '';
      avatar.src = event.source.avatarUrl; // assigning .src (not building markup) can't break out of the attribute
      el.appendChild(avatar);
    }

    var body = document.createElement('span');
    var nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = `${name}:`;
    body.appendChild(nameEl);
    messageNodes(event).forEach((node) => {
      body.appendChild(node);
    });
    el.appendChild(body);

    container.appendChild(el);

    while (container.children.length > MAX_VISIBLE) {
      container.removeChild(container.firstChild);
    }

    if (FADE_AFTER_MS > 0) {
      setTimeout(() => {
        el.classList.add('fading');
        setTimeout(() => {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 1000);
      }, FADE_AFTER_MS);
    }
  }

  streamtool.on('chat.message', addMessage);
  streamtool.on('chat.command', addMessage);
})();
